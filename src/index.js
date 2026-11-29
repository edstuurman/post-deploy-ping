import { loadSitemapUrls } from './sitemap.js';
import { pingIndexNow } from './indexnow.js';
import { snapshotWayback } from './wayback.js';

export { loadSitemapUrls, pingIndexNow, snapshotWayback };

/**
 * Deduplicate strings preserving order.
 * @param {string[]} values
 * @returns {string[]}
 */
function uniqueStrings(values) {
	const seen = new Set();
	const out = [];
	for (const val of values) {
		if (typeof val !== 'string') continue;
		const trimmed = val.trim();
		if (trimmed && !seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

/**
 * Format a `runPostDeployPing` report into a concise, human-readable summary.
 * @param {Awaited<ReturnType<typeof runPostDeployPing>>} report
 * @returns {string}
 */
export function formatReport(report) {
	const lines = [];
	const modeLabel = report.dryRun ? ' [DRY-RUN]' : '';
	lines.push(`Post-Deploy Ping${modeLabel}`);
	lines.push(`  Resolved URLs: ${report.totalUrls} (explicit: ${report.explicitUrls.length}, sitemap: ${report.sitemapUrlsCount})`);

	if (report.indexnow) {
		const ix = report.indexnow;
		const statusLabel = ix.dryRun
			? 'DRY-RUN'
			: (ix.ok ? 'OK' : 'FAILED');
		lines.push(`  IndexNow (${statusLabel}): host=${ix.host}, urls=${ix.totalUrls}, batches=${ix.batches.length}, endpoint=${ix.endpoint}`);
		lines.push(`    Key location: ${ix.keyLocation}`);
		for (const batch of ix.batches) {
			if (batch.dryRun) {
				lines.push(`    - Batch ${batch.batch}: ${batch.count} URL(s) ready`);
			} else if (batch.ok) {
				lines.push(`    - Batch ${batch.batch}: HTTP ${batch.status} (${batch.count} URL(s))`);
			} else {
				lines.push(`    - Batch ${batch.batch}: ERROR (${batch.error || `HTTP ${batch.status}`})`);
			}
		}
	}

	if (report.wayback) {
		const wb = report.wayback;
		const statusLabel = wb.dryRun
			? 'DRY-RUN'
			: (wb.rateLimited ? 'RATE-LIMITED' : (wb.ok ? 'OK' : 'FAILED'));
		lines.push(`  Wayback (${statusLabel}): selected=${wb.selectedCount}, saved=${wb.savedCount}, skipped=${wb.skippedCount}, failed=${wb.failedCount}`);
		for (const item of wb.results) {
			if (item.outcome === 'dry-run') {
				lines.push(`    - [DRY-RUN] ${item.url}`);
			} else if (item.outcome === 'saved') {
				const suffix = item.archiveUrl ? ` -> ${item.archiveUrl}` : '';
				lines.push(`    - [${item.status}] ${item.url}${suffix}`);
			} else if (item.outcome === 'skipped') {
				lines.push(`    - [SKIPPED] ${item.url} (${item.reason || 'skipped'})`);
			} else {
				lines.push(`    - [${item.status ?? 'ERR'}] ${item.url} (${item.error || item.outcome})`);
			}
		}
	}

	if (report.warnings.length > 0) {
		for (const warning of report.warnings) {
			lines.push(`  Warning: ${warning}`);
		}
	}

	return lines.join('\n');
}

/**
 * Orchestrate sitemap/URL resolution, IndexNow pinging, and Wayback Machine snapshotting.
 *
 * @param {{
 *   sitemap?: string,
 *   urls?: string[],
 *   host?: string,
 *   indexnow?: boolean,
 *   indexnowKey?: string,
 *   keyLocation?: string,
 *   indexnowEndpoint?: string,
 *   wayback?: boolean,
 *   waybackLimit?: number,
 *   waybackMatch?: RegExp | string,
 *   waybackEndpoint?: string,
 *   waybackAccessKey?: string,
 *   waybackSecretKey?: string,
 *   delayMs?: number,
 *   userAgent?: string,
 *   dryRun?: boolean,
 *   strict?: boolean,
 *   cwd?: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} options
 */
export async function runPostDeployPing(options = {}) {
	if (!options || typeof options !== 'object') {
		throw new Error('runPostDeployPing requires an options object.');
	}

	const explicitUrls = uniqueStrings(Array.isArray(options.urls) ? options.urls : []);
	const sitemap = typeof options.sitemap === 'string' && options.sitemap.trim() ? options.sitemap.trim() : null;

	if (!sitemap && explicitUrls.length === 0) {
		throw new Error('Provide a sitemap path/URL (--sitemap) or at least one explicit URL (--url).');
	}

	const indexnowKey = typeof options.indexnowKey === 'string' ? options.indexnowKey.trim() : '';
	const runIndexNow = options.indexnow !== undefined ? Boolean(options.indexnow) : Boolean(indexnowKey);
	const runWayback = Boolean(options.wayback);

	if (!runIndexNow && !runWayback) {
		throw new Error(
			'Nothing to execute: provide --indexnow-key (or INDEXNOW_KEY env) for IndexNow, and/or pass --wayback for Wayback Machine snapshots.',
		);
	}

	if (runIndexNow && !indexnowKey) {
		throw new Error('IndexNow requires an API key (--indexnow-key or INDEXNOW_KEY environment variable).');
	}

	const dryRun = Boolean(options.dryRun);
	const strict = Boolean(options.strict);
	const cwd = options.cwd ?? process.cwd();
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const timeoutMs = options.timeoutMs;
	const userAgent = options.userAgent;

	/** @type {Array<{ url: string, lastmod: string | null }>} */
	let sitemapEntries = [];
	if (sitemap) {
		sitemapEntries = await loadSitemapUrls(sitemap, {
			cwd,
			fetchImpl,
			timeoutMs,
			userAgent,
		});
	}

	const allUrls = uniqueStrings([
		...explicitUrls,
		...sitemapEntries.map((entry) => entry.url),
	]);

	if (allUrls.length === 0) {
		throw new Error(
			sitemap
				? `No HTTP(S) URLs found in sitemap "${sitemap}".`
				: 'No valid HTTP(S) URLs provided.',
		);
	}

	let indexnowResult = null;
	let waybackResult = null;
	const warnings = [];

	if (runIndexNow) {
		indexnowResult = await pingIndexNow({
			key: indexnowKey,
			urls: allUrls,
			host: options.host,
			keyLocation: options.keyLocation,
			endpoint: options.indexnowEndpoint,
			dryRun,
			fetchImpl,
			timeoutMs,
			userAgent,
		});

		if (!indexnowResult.ok) {
			const failedBatch = indexnowResult.batches.find((b) => !b.ok);
			warnings.push(failedBatch?.error || 'IndexNow submission failed.');
		}
	}

	if (runWayback) {
		waybackResult = await snapshotWayback({
			...(explicitUrls.length > 0
				? { urls: explicitUrls, explicit: true }
				: { entries: sitemapEntries }),
			match: options.waybackMatch,
			limit: options.waybackLimit,
			endpoint: options.waybackEndpoint,
			accessKey: options.waybackAccessKey,
			secretKey: options.waybackSecretKey,
			delayMs: options.delayMs,
			dryRun,
			strict,
			fetchImpl,
			timeoutMs,
			userAgent,
		});

		if (waybackResult.rateLimited) {
			warnings.push('Wayback Machine rate-limited (HTTP 429); remaining URLs skipped.');
		} else if (waybackResult.failedCount > 0) {
			warnings.push(`Wayback Machine reported ${waybackResult.failedCount} failed snapshot(s).`);
		}
	}

	const indexnowOk = indexnowResult ? indexnowResult.ok : true;
	const waybackOk = waybackResult ? waybackResult.ok : true;
	const ok = strict ? (indexnowOk && waybackOk) : true;

	return {
		ok,
		dryRun,
		strict,
		totalUrls: allUrls.length,
		explicitUrls,
		sitemapUrlsCount: sitemapEntries.length,
		indexnow: indexnowResult,
		wayback: waybackResult,
		warnings,
	};
}
