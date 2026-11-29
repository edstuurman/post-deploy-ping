const DEFAULT_INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
const MAX_BATCH_SIZE = 10000;
const ACCEPTED_STATUSES = new Set([200, 202, 204]);

/**
 * Extract a bare hostname from a hostname or URL string.
 * @param {string} value
 * @returns {string}
 */
function normalizeHost(value) {
	const trimmed = value.trim();
	if (/^https?:\/\//i.test(trimmed)) {
		return new URL(trimmed).hostname;
	}
	return trimmed.replace(/\/+$/, '');
}

/**
 * Normalize and deduplicate URL inputs to valid HTTP(S) URL strings.
 * @param {Array<string | { url: string }>} urls
 * @returns {string[]}
 */
function normalizeUrls(urls) {
	if (!Array.isArray(urls) || urls.length === 0) {
		throw new Error('pingIndexNow requires a non-empty "urls" array.');
	}

	const seen = new Set();
	const result = [];

	for (const item of urls) {
		const raw = typeof item === 'string' ? item : item?.url;
		if (typeof raw !== 'string' || !raw.trim()) {
			throw new Error('Every IndexNow URL entry must be a non-empty URL string.');
		}
		const trimmed = raw.trim();
		let parsed;
		try {
			parsed = new URL(trimmed);
		} catch {
			throw new Error(`Invalid URL for IndexNow submission: "${trimmed}"`);
		}
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			throw new Error(`IndexNow URL must use http or https protocol: "${trimmed}"`);
		}
		const normalized = parsed.toString();
		if (!seen.has(normalized)) {
			seen.add(normalized);
			result.push(normalized);
		}
	}

	return result;
}

/**
 * Split an array into chunks of at most `size` elements.
 * @template T
 * @param {T[]} items
 * @param {number} size
 * @returns {T[][]}
 */
function chunkArray(items, size) {
	const chunks = [];
	for (let i = 0; i < items.length; i += size) {
		chunks.push(items.slice(i, i + size));
	}
	return chunks;
}

/**
 * Submit one or more URLs to an IndexNow endpoint in batches of up to 10,000 URLs.
 *
 * @param {{
 *   key: string,
 *   urls: Array<string | { url: string }>,
 *   host?: string,
 *   keyLocation?: string,
 *   endpoint?: string,
 *   dryRun?: boolean,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   userAgent?: string,
 * }} options
 * @returns {Promise<{
 *   ok: boolean,
 *   dryRun: boolean,
 *   host: string,
 *   keyLocation: string,
 *   endpoint: string,
 *   totalUrls: number,
 *   batches: Array<{
 *     batch: number,
 *     count: number,
 *     ok: boolean,
 *     status: number | null,
 *     dryRun?: boolean,
 *     payload?: { host: string, key: string, keyLocation: string, urlList: string[] },
 *     error?: string,
 *     responseText?: string,
 *   }>
 * }>}
 */
export async function pingIndexNow(options) {
	if (!options || typeof options !== 'object') {
		throw new Error('pingIndexNow requires an options object.');
	}

	const key = typeof options.key === 'string' ? options.key.trim() : '';
	if (!key) {
		throw new Error('pingIndexNow requires a non-empty "key".');
	}

	const uniqueUrls = normalizeUrls(options.urls);
	const host = options.host && typeof options.host === 'string' && options.host.trim()
		? normalizeHost(options.host)
		: new URL(uniqueUrls[0]).hostname;

	if (!host) {
		throw new Error('Unable to derive host for IndexNow submission.');
	}

	const keyLocation = options.keyLocation && typeof options.keyLocation === 'string' && options.keyLocation.trim()
		? options.keyLocation.trim()
		: `https://${host}/${key}.txt`;

	const endpoint = options.endpoint && typeof options.endpoint === 'string' && options.endpoint.trim()
		? options.endpoint.trim()
		: DEFAULT_INDEXNOW_ENDPOINT;

	const dryRun = Boolean(options.dryRun);
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000;
	const userAgent = options.userAgent && typeof options.userAgent === 'string' && options.userAgent.trim()
		? options.userAgent.trim()
		: 'post-deploy-ping/1.0';

	if (!dryRun && typeof fetchImpl !== 'function') {
		throw new Error('No fetch implementation available for IndexNow submission.');
	}

	const urlBatches = chunkArray(uniqueUrls, MAX_BATCH_SIZE);

	if (dryRun) {
		return {
			ok: true,
			dryRun: true,
			host,
			keyLocation,
			endpoint,
			totalUrls: uniqueUrls.length,
			batches: urlBatches.map((urlList, index) => ({
				batch: index + 1,
				count: urlList.length,
				ok: true,
				status: null,
				dryRun: true,
				payload: {
					host,
					key,
					keyLocation,
					urlList,
				},
			})),
		};
	}

	const batches = [];
	let allOk = true;

	for (let index = 0; index < urlBatches.length; index += 1) {
		const urlList = urlBatches[index];
		const payload = {
			host,
			key,
			keyLocation,
			urlList,
		};

		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);

		try {
			const response = await fetchImpl(endpoint, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json; charset=utf-8',
					'User-Agent': userAgent,
				},
				body: JSON.stringify(payload),
				signal: controller.signal,
			});

			const responseText = await response.text().catch(() => '');
			const ok = ACCEPTED_STATUSES.has(response.status);
			if (!ok) {
				allOk = false;
			}

			batches.push({
				batch: index + 1,
				count: urlList.length,
				ok,
				status: response.status,
				...(responseText ? { responseText } : {}),
				...(!ok ? { error: `IndexNow returned HTTP ${response.status}${responseText ? `: ${responseText}` : ''}` } : {}),
			});
		} catch (err) {
			allOk = false;
			batches.push({
				batch: index + 1,
				count: urlList.length,
				ok: false,
				status: null,
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			clearTimeout(timer);
		}
	}

	return {
		ok: allOk,
		dryRun: false,
		host,
		keyLocation,
		endpoint,
		totalUrls: uniqueUrls.length,
		batches,
	};
}
