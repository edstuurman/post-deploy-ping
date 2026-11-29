import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAMED_ENTITIES = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
};

/**
 * Check whether a string is an HTTP or HTTPS URL.
 * @param {string} value
 * @returns {boolean}
 */
export function isHttpUrl(value) {
	return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

/**
 * Strip optional CDATA wrapper and unescape common XML character entities.
 * @param {string} input
 * @returns {string}
 */
export function unescapeXmlEntities(input) {
	if (typeof input !== 'string') return '';
	let text = input.trim();
	if (text.startsWith('<![CDATA[') && text.endsWith(']]>')) {
		text = text.slice(9, -3).trim();
	}
	return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
		if (entity in NAMED_ENTITIES) {
			return NAMED_ENTITIES[entity];
		}
		if (entity.startsWith('#x') || entity.startsWith('#X')) {
			const codePoint = Number.parseInt(entity.slice(2), 16);
			return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
		}
		if (entity.startsWith('#')) {
			const codePoint = Number.parseInt(entity.slice(1), 10);
			return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
		}
		return match;
	});
}

/**
 * Extract the inner text of the first matching XML tag within an element block.
 * @param {string} block
 * @param {string} tagName
 * @returns {string | null}
 */
function extractTagValue(block, tagName) {
	const regex = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'i');
	const match = regex.exec(block);
	if (!match) return null;
	const value = unescapeXmlEntities(match[1]);
	return value || null;
}

/**
 * Parse a `<urlset>` or `<sitemapindex>` XML document.
 * @param {string} xmlString
 * @returns {{ childSitemaps: string[], entries: Array<{ url: string, lastmod: string | null }> }}
 */
export function parseSitemapXml(xmlString) {
	if (typeof xmlString !== 'string') {
		return { childSitemaps: [], entries: [] };
	}

	const childSitemaps = [];
	const entries = [];

	const sitemapBlockRegex = /<(?:[a-zA-Z0-9_-]+:)?sitemap(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?sitemap>/gi;
	for (const match of xmlString.matchAll(sitemapBlockRegex)) {
		const loc = extractTagValue(match[1], 'loc');
		if (loc) {
			childSitemaps.push(loc);
		}
	}

	const urlBlockRegex = /<(?:[a-zA-Z0-9_-]+:)?url(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?url>/gi;
	for (const match of xmlString.matchAll(urlBlockRegex)) {
		const loc = extractTagValue(match[1], 'loc');
		if (!loc) continue;
		const lastmod = extractTagValue(match[1], 'lastmod');
		entries.push({ url: loc, lastmod });
	}

	return { childSitemaps, entries };
}

/**
 * Resolve a child sitemap reference against its parent source.
 * @param {string} childRef
 * @param {string} parentSource
 * @param {boolean} parentIsRemote
 * @returns {string}
 */
function resolveChildSource(childRef, parentSource, parentIsRemote) {
	if (isHttpUrl(childRef)) {
		return childRef;
	}
	if (childRef.startsWith('file://')) {
		return fileURLToPath(childRef);
	}
	if (parentIsRemote) {
		return new URL(childRef, parentSource).toString();
	}
	return path.resolve(path.dirname(parentSource), childRef);
}

/**
 * Load raw XML content from a local file path or HTTP(S) URL.
 * @param {string} source
 * @param {{ cwd: string, fetchImpl: typeof fetch, timeoutMs: number, userAgent: string }} ctx
 * @returns {Promise<{ xml: string, normalizedSource: string, isRemote: boolean }>}
 */
async function readSitemapSource(source, ctx) {
	if (isHttpUrl(source)) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
		try {
			const res = await ctx.fetchImpl(source, {
				method: 'GET',
				headers: {
					Accept: 'application/xml, text/xml, */*;q=0.8',
					'User-Agent': ctx.userAgent,
				},
				signal: controller.signal,
			});
			if (!res.ok) {
				throw new Error(`Failed to fetch sitemap ${source}: HTTP ${res.status} ${res.statusText || ''}`.trim());
			}
			const xml = await res.text();
			return { xml, normalizedSource: source, isRemote: true };
		} finally {
			clearTimeout(timer);
		}
	}

	const filePath = source.startsWith('file://')
		? fileURLToPath(source)
		: path.resolve(ctx.cwd, source);

	let xml;
	try {
		xml = await fs.readFile(filePath, 'utf8');
	} catch (err) {
		throw new Error(`Failed to read local sitemap at ${filePath}: ${err.message}`);
	}
	return { xml, normalizedSource: filePath, isRemote: false };
}

/**
 * Load `{ url, lastmod }` entries from a local filesystem sitemap or remote HTTP(S) sitemap,
 * recursively following `<sitemapindex>` documents up to `maxDepth`.
 *
 * @param {string} source
 * @param {{
 *   maxDepth?: number,
 *   cwd?: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   userAgent?: string,
 * }} [options]
 * @returns {Promise<Array<{ url: string, lastmod: string | null }>>}
 */
export async function loadSitemapUrls(source, options = {}) {
	if (!source || typeof source !== 'string') {
		throw new Error('loadSitemapUrls requires a non-empty file path or HTTP(S) URL.');
	}

	const {
		maxDepth = 3,
		cwd = process.cwd(),
		fetchImpl = globalThis.fetch,
		timeoutMs = 15000,
		userAgent = 'post-deploy-ping/1.0',
	} = options;

	if (typeof fetchImpl !== 'function' && isHttpUrl(source)) {
		throw new Error('No fetch implementation available to load remote sitemap.');
	}

	const visited = new Set();
	/** @type {Map<string, { url: string, lastmod: string | null }>} */
	const collected = new Map();

	/**
	 * @param {string} target
	 * @param {number} depth
	 */
	async function visit(target, depth) {
		const { xml, normalizedSource, isRemote } = await readSitemapSource(target, {
			cwd,
			fetchImpl,
			timeoutMs,
			userAgent,
		});

		if (visited.has(normalizedSource)) {
			return;
		}
		visited.add(normalizedSource);

		const { childSitemaps, entries } = parseSitemapXml(xml);

		for (const entry of entries) {
			if (!isHttpUrl(entry.url)) continue;
			const existing = collected.get(entry.url);
			if (!existing) {
				collected.set(entry.url, entry);
			} else if (!existing.lastmod && entry.lastmod) {
				existing.lastmod = entry.lastmod;
			}
		}

		if (childSitemaps.length > 0 && depth < maxDepth) {
			for (const childRef of childSitemaps) {
				const resolvedChild = resolveChildSource(childRef, normalizedSource, isRemote);
				await visit(resolvedChild, depth + 1);
			}
		}
	}

	await visit(source.trim(), 0);
	return Array.from(collected.values());
}
