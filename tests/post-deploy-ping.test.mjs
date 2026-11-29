import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import {
	loadSitemapUrls,
	pingIndexNow,
	snapshotWayback,
	runPostDeployPing,
	formatReport,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '../bin/post-deploy-ping.mjs');

/**
 * Start a local HTTP server capturing IndexNow, Wayback, and Sitemap requests.
 */
function createTestServer() {
	const state = {
		indexnowRequests: [],
		waybackRequests: [],
		indexnowStatus: 202,
		waybackStatuses: new Map(),
		defaultWaybackStatus: 302,
	};

	const server = http.createServer((req, res) => {
		const reqUrl = req.url || '/';

		if (req.method === 'GET' && reqUrl === '/sitemap-index.xml') {
			res.writeHead(200, { 'Content-Type': 'application/xml' });
			res.end(`<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>http://${req.headers.host}/sitemap-posts.xml</loc></sitemap>
  <sitemap><loc>http://${req.headers.host}/sitemap-pages.xml</loc></sitemap>
</sitemapindex>`);
			return;
		}

		if (req.method === 'GET' && reqUrl === '/sitemap-posts.xml') {
			res.writeHead(200, { 'Content-Type': 'application/xml' });
			res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/blog/older/</loc><lastmod>2026-01-10</lastmod></url>
  <url><loc>https://example.com/blog/newest/?a=1&amp;b=2</loc><lastmod>2026-11-28</lastmod></url>
  <url><loc>https://example.com/blog/middle/</loc><lastmod>2026-06-15</lastmod></url>
</urlset>`);
			return;
		}

		if (req.method === 'GET' && reqUrl === '/sitemap-pages.xml') {
			res.writeHead(200, { 'Content-Type': 'application/xml' });
			res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/</loc></url>
  <url><loc>https://example.com/about/</loc><lastmod>2026-02-01</lastmod></url>
</urlset>`);
			return;
		}

		if (req.method === 'POST' && reqUrl === '/indexnow') {
			const chunks = [];
			req.on('data', (chunk) => chunks.push(chunk));
			req.on('end', () => {
				const raw = Buffer.concat(chunks).toString('utf8');
				const body = JSON.parse(raw);
				state.indexnowRequests.push({
					headers: req.headers,
					body,
				});
				res.writeHead(state.indexnowStatus, { 'Content-Type': 'text/plain' });
				res.end(state.indexnowStatus >= 400 ? 'Bad request' : '');
			});
			return;
		}

		if (req.method === 'GET' && reqUrl.startsWith('/save/')) {
			const targetUrl = reqUrl.slice('/save/'.length);
			state.waybackRequests.push({
				targetUrl,
				headers: req.headers,
			});

			const status = state.waybackStatuses.get(targetUrl) ?? state.defaultWaybackStatus;
			if (status === 302) {
				res.writeHead(302, {
					Location: `/web/20261128000000/${targetUrl}`,
				});
				res.end();
				return;
			}
			if (status === 200) {
				res.writeHead(200, {
					'Content-Location': `/web/20261128000001/${targetUrl}`,
				});
				res.end('Saved');
				return;
			}
			res.writeHead(status, { 'Content-Type': 'text/plain' });
			res.end(`Status ${status}`);
			return;
		}

		res.writeHead(404);
		res.end('Not Found');
	});

	return { server, state };
}

describe('post-deploy-ping', () => {
	let server;
	let state;
	let baseUrl;
	let tmpDir;

	before(async () => {
		const created = createTestServer();
		server = created.server;
		state = created.state;
		await new Promise((resolve) => {
			server.listen(0, '127.0.0.1', resolve);
		});
		const addr = server.address();
		baseUrl = `http://127.0.0.1:${addr.port}`;
		tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'post-deploy-ping-test-'));
	});

	after(async () => {
		await new Promise((resolve) => server.close(resolve));
		await fs.rm(tmpDir, { recursive: true, force: true });
	});

	it('loads local <sitemapindex> and <urlset> with XML entity unescaping', async () => {
		const childPath = path.join(tmpDir, 'sitemap-child.xml');
		const indexPath = path.join(tmpDir, 'sitemap-index.xml');

		await fs.writeFile(
			childPath,
			`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/search?q=foo&amp;tag=bar&#39;s</loc><lastmod>2026-11-20</lastmod></url>
  <url><loc>https://example.com/search?q=foo&amp;tag=bar&#39;s</loc></url>
  <url><loc><![CDATA[https://example.com/cdata/]]></loc></url>
</urlset>`,
			'utf8',
		);

		await fs.writeFile(
			indexPath,
			`<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>./sitemap-child.xml</loc></sitemap>
</sitemapindex>`,
			'utf8',
		);

		const entries = await loadSitemapUrls(indexPath);
		assert.equal(entries.length, 2);
		assert.deepEqual(entries[0], {
			url: "https://example.com/search?q=foo&tag=bar's",
			lastmod: '2026-11-20',
		});
		assert.deepEqual(entries[1], {
			url: 'https://example.com/cdata/',
			lastmod: null,
		});
	});

	it('loads remote HTTP <sitemapindex> recursively and respects maxDepth', async () => {
		const entries = await loadSitemapUrls(`${baseUrl}/sitemap-index.xml`);
		assert.equal(entries.length, 5);
		assert.equal(entries[1].url, 'https://example.com/blog/newest/?a=1&b=2');
		assert.equal(entries[1].lastmod, '2026-11-28');

		const shallow = await loadSitemapUrls(`${baseUrl}/sitemap-index.xml`, { maxDepth: 0 });
		assert.equal(shallow.length, 0);
	});

	it('pings IndexNow with auto-derived host/keyLocation, deduplication, and batch chunking', async () => {
		state.indexnowRequests.length = 0;
		state.indexnowStatus = 202;

		const urls = [];
		for (let i = 0; i < 10005; i += 1) {
			urls.push(`https://www.example.com/post-${i}/`);
		}
		urls.push('https://www.example.com/post-0/');

		const res = await pingIndexNow({
			key: 'abc123key',
			urls,
			endpoint: `${baseUrl}/indexnow`,
		});

		assert.equal(res.ok, true);
		assert.equal(res.host, 'www.example.com');
		assert.equal(res.keyLocation, 'https://www.example.com/abc123key.txt');
		assert.equal(res.totalUrls, 10005);
		assert.equal(res.batches.length, 2);
		assert.equal(res.batches[0].count, 10000);
		assert.equal(res.batches[0].status, 202);
		assert.equal(res.batches[1].count, 5);
		assert.equal(state.indexnowRequests.length, 2);
		assert.equal(state.indexnowRequests[0].body.host, 'www.example.com');
		assert.equal(state.indexnowRequests[0].body.urlList.length, 10000);
		assert.equal(state.indexnowRequests[1].body.urlList.length, 5);
	});

	it('handles IndexNow dryRun and non-2xx HTTP status', async () => {
		state.indexnowRequests.length = 0;
		const dry = await pingIndexNow({
			key: 'abc123key',
			urls: ['https://example.com/', 'https://example.com/'],
			endpoint: `${baseUrl}/indexnow`,
			dryRun: true,
		});
		assert.equal(dry.ok, true);
		assert.equal(dry.dryRun, true);
		assert.equal(dry.totalUrls, 1);
		assert.equal(state.indexnowRequests.length, 0);
		assert.deepEqual(dry.batches[0].payload.urlList, ['https://example.com/']);

		state.indexnowStatus = 500;
		const errRes = await pingIndexNow({
			key: 'abc123key',
			urls: ['https://example.com/'],
			endpoint: `${baseUrl}/indexnow`,
		});
		assert.equal(errRes.ok, false);
		assert.equal(errRes.batches[0].status, 500);
		state.indexnowStatus = 202;
	});

	it('snapshots Wayback URLs sorted newest-first with match/limit and SPN2 auth header', async () => {
		state.waybackRequests.length = 0;
		state.waybackStatuses.clear();
		state.defaultWaybackStatus = 302;

		const entries = await loadSitemapUrls(`${baseUrl}/sitemap-index.xml`);
		const wb = await snapshotWayback({
			entries,
			match: '/blog/',
			limit: 2,
			endpoint: `${baseUrl}/save/`,
			accessKey: 'my-access',
			secretKey: 'my-secret',
			delayMs: 0,
		});

		assert.equal(wb.ok, true);
		assert.equal(wb.selectedCount, 2);
		assert.equal(wb.savedCount, 2);
		assert.equal(state.waybackRequests.length, 2);
		assert.equal(state.waybackRequests[0].targetUrl, 'https://example.com/blog/newest/?a=1&b=2');
		assert.equal(state.waybackRequests[1].targetUrl, 'https://example.com/blog/middle/');
		assert.equal(state.waybackRequests[0].headers.authorization, 'LOW my-access:my-secret');
		assert.equal(
			wb.results[0].archiveUrl,
			`${baseUrl}/web/20261128000000/https://example.com/blog/newest/?a=1&b=2`,
		);
	});

	it('stops gracefully on Wayback 429 and marks remaining URLs skipped', async () => {
		state.waybackRequests.length = 0;
		state.waybackStatuses.clear();
		state.waybackStatuses.set('https://example.com/a/', 200);
		state.waybackStatuses.set('https://example.com/b/', 429);

		const resNonStrict = await snapshotWayback({
			urls: ['https://example.com/a/', 'https://example.com/b/', 'https://example.com/c/'],
			explicit: true,
			endpoint: `${baseUrl}/save/`,
			delayMs: 0,
			strict: false,
		});

		assert.equal(resNonStrict.ok, true);
		assert.equal(resNonStrict.rateLimited, true);
		assert.equal(resNonStrict.savedCount, 1);
		assert.equal(resNonStrict.skippedCount, 1);
		assert.equal(resNonStrict.results[0].outcome, 'saved');
		assert.equal(resNonStrict.results[1].outcome, 'rate-limited');
		assert.equal(resNonStrict.results[2].outcome, 'skipped');
		assert.equal(state.waybackRequests.length, 2);

		const resStrict = await snapshotWayback({
			urls: ['https://example.com/a/', 'https://example.com/b/', 'https://example.com/c/'],
			explicit: true,
			endpoint: `${baseUrl}/save/`,
			delayMs: 0,
			strict: true,
		});
		assert.equal(resStrict.ok, false);
		assert.equal(resStrict.rateLimited, true);
	});

	it('orchestrates IndexNow + Wayback via runPostDeployPing and formatReport', async () => {
		state.indexnowRequests.length = 0;
		state.waybackRequests.length = 0;
		state.waybackStatuses.clear();
		state.defaultWaybackStatus = 302;
		state.indexnowStatus = 200;

		const report = await runPostDeployPing({
			sitemap: `${baseUrl}/sitemap-index.xml`,
			indexnowKey: 'testkey999',
			indexnowEndpoint: `${baseUrl}/indexnow`,
			wayback: true,
			waybackLimit: 2,
			waybackEndpoint: `${baseUrl}/save/`,
			delayMs: 0,
		});

		assert.equal(report.ok, true);
		assert.equal(report.totalUrls, 5);
		assert.equal(report.indexnow?.totalUrls, 5);
		assert.equal(report.wayback?.selectedCount, 2);

		const formatted = formatReport(report);
		assert.match(formatted, /Post-Deploy Ping/);
		assert.match(formatted, /IndexNow \(OK\)/);
		assert.match(formatted, /Wayback \(OK\)/);
	});

	it('runs CLI binary end-to-end with env vars, --json, and --strict exit code', async () => {
		const { stdout: versionOut } = await execFileAsync(process.execPath, [BIN_PATH, '--version']);
		assert.equal(versionOut.trim(), '1.0.0');

		state.indexnowRequests.length = 0;
		state.waybackRequests.length = 0;
		state.waybackStatuses.clear();
		state.defaultWaybackStatus = 302;
		state.indexnowStatus = 202;

		const { stdout: jsonOut } = await execFileAsync(
			process.execPath,
			[
				BIN_PATH,
				'--sitemap',
				`${baseUrl}/sitemap-index.xml`,
				'--url',
				'https://example.com/extra/',
				'--indexnow-endpoint',
				`${baseUrl}/indexnow`,
				'--wayback',
				'--wayback-endpoint',
				`${baseUrl}/save/`,
				'--delay-ms',
				'0',
				'--json',
			],
			{
				env: {
					...process.env,
					INDEXNOW_KEY: 'envkey123',
					WAYBACK_ACCESS_KEY: 'spn-access',
					WAYBACK_SECRET_KEY: 'spn-secret',
				},
			},
		);

		const parsed = JSON.parse(jsonOut);
		assert.equal(parsed.ok, true);
		assert.equal(parsed.totalUrls, 6);
		assert.equal(parsed.indexnow.batches[0].status, 202);
		assert.equal(parsed.wayback.savedCount, 1);
		assert.equal(state.waybackRequests[0].headers.authorization, 'LOW spn-access:spn-secret');

		state.indexnowStatus = 500;
		await assert.rejects(
			() => execFileAsync(
				process.execPath,
				[
					BIN_PATH,
					'--url',
					'https://example.com/',
					'--indexnow-key',
					'envkey123',
					'--indexnow-endpoint',
					`${baseUrl}/indexnow`,
					'--strict',
					'--json',
				],
			),
			(err) => err.code === 1,
		);
		state.indexnowStatus = 202;
	});
});
