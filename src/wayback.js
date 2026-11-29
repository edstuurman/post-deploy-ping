const DEFAULT_WAYBACK_ENDPOINT = 'https://web.archive.org/save/';
const DEFAULT_LIMIT = 5;
const DEFAULT_DELAY_MS = 1500;
const ACCEPTED_SAVE_STATUSES = new Set([200, 301, 302, 303, 307, 308]);

/**
 * Compile an optional regex filter from a RegExp or string.
 * @param {RegExp | string | undefined | null} match
 * @returns {RegExp | null}
 */
function compileMatchRegex(match) {
	if (!match) return null;
	if (match instanceof RegExp) return match;
	if (typeof match === 'string' && match.trim()) {
		try {
			return new RegExp(match.trim());
		} catch (err) {
			throw new Error(`Invalid wayback match regex "${match}": ${err.message}`);
		}
	}
	return null;
}

/**
 * Normalize raw URL or `{ url, lastmod }` entries and deduplicate by URL.
 * @param {Array<string | { url: string, lastmod?: string | null }>} items
 * @returns {Array<{ url: string, lastmod: string | null }>}
 */
function normalizeEntries(items) {
	const seen = new Map();
	for (const item of items) {
		const rawUrl = typeof item === 'string' ? item : item?.url;
		if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
			throw new Error('Every Wayback target must be a non-empty URL string.');
		}
		const trimmed = rawUrl.trim();
		let parsed;
		try {
			parsed = new URL(trimmed);
		} catch {
			throw new Error(`Invalid URL for Wayback snapshot: "${trimmed}"`);
		}
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			throw new Error(`Wayback URL must use http or https protocol: "${trimmed}"`);
		}
		const normalizedUrl = parsed.toString();
		const lastmod = typeof item === 'object' && item !== null && typeof item.lastmod === 'string' && item.lastmod.trim()
			? item.lastmod.trim()
			: null;

		const existing = seen.get(normalizedUrl);
		if (!existing) {
			seen.set(normalizedUrl, { url: normalizedUrl, lastmod });
		} else if (!existing.lastmod && lastmod) {
			existing.lastmod = lastmod;
		}
	}
	return Array.from(seen.values());
}

/**
 * Parse a date string into epoch milliseconds, or null if missing/unparseable.
 * @param {string | null} value
 * @returns {number | null}
 */
function parseTimestamp(value) {
	if (!value) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : null;
}

/**
 * Select candidate URLs for Wayback Machine archiving.
 * If explicit URLs are provided, they are used directly (deduplicated).
 * Otherwise, applies optional `match` regex, sorts newest-first by `lastmod` if present,
 * and caps by `limit` (default 5).
 *
 * @param {{
 *   urls?: Array<string | { url: string, lastmod?: string | null }>,
 *   entries?: Array<{ url: string, lastmod?: string | null }>,
 *   explicit?: boolean,
 *   match?: RegExp | string,
 *   limit?: number,
 * }} options
 * @returns {Array<{ url: string, lastmod: string | null }>}
 */
function selectTargetUrls(options) {
	const hasExplicitList = Array.isArray(options.urls) && options.urls.length > 0;
	const hasEntriesList = Array.isArray(options.entries) && options.entries.length > 0;

	if (options.explicit === true || (hasExplicitList && hasEntriesList)) {
		return normalizeEntries(options.urls);
	}

	const rawList = hasExplicitList ? options.urls : (hasEntriesList ? options.entries : []);
	if (rawList.length === 0) {
		throw new Error('snapshotWayback requires at least one URL in "urls" or "entries".');
	}

	let candidates = normalizeEntries(rawList);
	const regex = compileMatchRegex(options.match);
	if (regex) {
		candidates = candidates.filter((entry) => regex.test(entry.url));
	}

	const hasAnyLastmod = candidates.some((entry) => parseTimestamp(entry.lastmod) !== null);
	if (hasAnyLastmod) {
		candidates = candidates
			.map((entry, index) => ({ entry, index, ts: parseTimestamp(entry.lastmod) }))
			.sort((a, b) => {
				if (a.ts !== null && b.ts !== null) {
					if (b.ts !== a.ts) return b.ts - a.ts;
					return a.index - b.index;
				}
				if (a.ts !== null) return -1;
				if (b.ts !== null) return 1;
				return a.index - b.index;
			})
			.map((item) => item.entry);
	}

	const limit = options.limit === undefined ? DEFAULT_LIMIT : Number(options.limit);
	if (Number.isFinite(limit) && limit >= 0) {
		return candidates.slice(0, Math.floor(limit));
	}
	return candidates;
}

/**
 * Resolve a Wayback Location / Content-Location header into a full archive URL.
 * @param {string | null} location
 * @param {string} endpoint
 * @returns {string | null}
 */
function resolveArchiveUrl(location, endpoint) {
	if (!location || !location.trim()) return null;
	const trimmed = location.trim();
	if (/^https?:\/\//i.test(trimmed)) {
		return trimmed;
	}
	const origin = new URL(endpoint).origin;
	return new URL(trimmed.startsWith('/') ? trimmed : `/${trimmed}`, origin).toString();
}

/**
 * Request Internet Archive Wayback Machine snapshots for selected URLs.
 *
 * @param {{
 *   urls?: Array<string | { url: string, lastmod?: string | null }>,
 *   entries?: Array<{ url: string, lastmod?: string | null }>,
 *   explicit?: boolean,
 *   match?: RegExp | string,
 *   limit?: number,
 *   endpoint?: string,
 *   accessKey?: string,
 *   secretKey?: string,
 *   delayMs?: number,
 *   dryRun?: boolean,
 *   strict?: boolean,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   userAgent?: string,
 * }} options
 */
export async function snapshotWayback(options) {
	if (!options || typeof options !== 'object') {
		throw new Error('snapshotWayback requires an options object.');
	}

	const selected = selectTargetUrls(options);
	const rawEndpoint = options.endpoint && typeof options.endpoint === 'string' && options.endpoint.trim()
		? options.endpoint.trim()
		: DEFAULT_WAYBACK_ENDPOINT;
	const endpoint = rawEndpoint.endsWith('/') ? rawEndpoint : `${rawEndpoint}/`;

	const accessKey = typeof options.accessKey === 'string' ? options.accessKey.trim() : '';
	const secretKey = typeof options.secretKey === 'string' ? options.secretKey.trim() : '';
	const delayMs = options.delayMs === undefined ? DEFAULT_DELAY_MS : Math.max(0, Number(options.delayMs) || 0);
	const dryRun = Boolean(options.dryRun);
	const strict = Boolean(options.strict);
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30000;
	const userAgent = options.userAgent && typeof options.userAgent === 'string' && options.userAgent.trim()
		? options.userAgent.trim()
		: 'post-deploy-ping/1.0';

	if (!dryRun && selected.length > 0 && typeof fetchImpl !== 'function') {
		throw new Error('No fetch implementation available for Wayback Machine requests.');
	}

	if (dryRun) {
		return {
			ok: true,
			dryRun: true,
			rateLimited: false,
			endpoint,
			selectedCount: selected.length,
			savedCount: 0,
			skippedCount: 0,
			failedCount: 0,
			results: selected.map((entry) => ({
				url: entry.url,
				lastmod: entry.lastmod,
				outcome: 'dry-run',
				ok: true,
				status: null,
				requestUrl: `${endpoint}${entry.url}`,
				archiveUrl: null,
			})),
		};
	}

	const headers = {
		'User-Agent': userAgent,
	};
	if (accessKey && secretKey) {
		headers.Authorization = `LOW ${accessKey}:${secretKey}`;
	}

	const results = [];
	let rateLimited = false;
	let savedCount = 0;
	let skippedCount = 0;
	let failedCount = 0;

	for (let i = 0; i < selected.length; i += 1) {
		const entry = selected[i];
		const requestUrl = `${endpoint}${entry.url}`;

		if (rateLimited) {
			skippedCount += 1;
			results.push({
				url: entry.url,
				lastmod: entry.lastmod,
				outcome: 'skipped',
				ok: !strict,
				status: null,
				requestUrl,
				archiveUrl: null,
				reason: 'rate-limited',
			});
			continue;
		}

		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);

		try {
			const res = await fetchImpl(requestUrl, {
				method: 'GET',
				headers,
				redirect: 'manual',
				signal: controller.signal,
			});

			const location = res.headers.get('location') || res.headers.get('content-location');
			const archiveUrl = resolveArchiveUrl(location, endpoint);

			if (ACCEPTED_SAVE_STATUSES.has(res.status)) {
				savedCount += 1;
				results.push({
					url: entry.url,
					lastmod: entry.lastmod,
					outcome: 'saved',
					ok: true,
					status: res.status,
					requestUrl,
					archiveUrl,
				});
			} else if (res.status === 429) {
				rateLimited = true;
				failedCount += 1;
				results.push({
					url: entry.url,
					lastmod: entry.lastmod,
					outcome: 'rate-limited',
					ok: !strict,
					status: 429,
					requestUrl,
					archiveUrl: null,
					error: 'Wayback Machine rate-limited (HTTP 429)',
				});
			} else {
				failedCount += 1;
				results.push({
					url: entry.url,
					lastmod: entry.lastmod,
					outcome: 'error',
					ok: false,
					status: res.status,
					requestUrl,
					archiveUrl,
					error: `Wayback Machine returned HTTP ${res.status}`,
				});
			}
		} catch (err) {
			failedCount += 1;
			results.push({
				url: entry.url,
				lastmod: entry.lastmod,
				outcome: 'error',
				ok: false,
				status: null,
				requestUrl,
				archiveUrl: null,
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			clearTimeout(timer);
		}

		if (!rateLimited && selected.length > 1 && i < selected.length - 1 && delayMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
	}

	const ok = strict ? (failedCount === 0 && !rateLimited) : true;

	return {
		ok,
		dryRun: false,
		rateLimited,
		endpoint,
		selectedCount: selected.length,
		savedCount,
		skippedCount,
		failedCount,
		results,
	};
}
