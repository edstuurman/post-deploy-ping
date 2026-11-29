#!/usr/bin/env node
import fs from 'node:fs';
import { runPostDeployPing, formatReport } from '../src/index.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function printHelp() {
	console.log(`post-deploy-ping v${pkg.version}
${pkg.description}

Usage:
  post-deploy-ping [options]

Options:
  --sitemap <path|url>         Local XML file or HTTP(S) sitemap / sitemap-index URL
  --url <url>                  Explicit URL to submit (repeatable)
  --host <host>                Override IndexNow host (defaults to first URL hostname)
  --indexnow                   Enable IndexNow submission (auto-enabled if key provided)
  --indexnow-key <key>         IndexNow verification key (env: INDEXNOW_KEY)
  --key-location <url>         Custom IndexNow key file URL (default: https://<host>/<key>.txt)
  --indexnow-endpoint <url>    IndexNow API endpoint (default: https://api.indexnow.org/indexnow)
  --wayback                    Enable Internet Archive Wayback Machine snapshots
  --wayback-limit <n>          Max URLs to snapshot from sitemap (default: 5)
  --wayback-match <regex>      Regex filter applied to sitemap URLs before Wayback limit
  --wayback-endpoint <url>     Wayback Save endpoint (default: https://web.archive.org/save/)
  --delay-ms <ms>              Delay between Wayback requests in ms (default: 1500)
  --user-agent <ua>            Custom User-Agent header
  --dry-run                    Resolve URLs and print plan without making network writes
  --strict                     Exit with code 1 on any IndexNow or Wayback error/429
  --json                       Print machine-readable JSON output to stdout
  --quiet                      Suppress informational stdout (ignored when --json is set)
  -h, --help                   Show this help message and exit
  -v, --version                Print version number and exit

Environment Variables:
  INDEXNOW_KEY                 IndexNow API key if --indexnow-key is omitted
  WAYBACK_ACCESS_KEY           Optional Internet Archive SPN2 S3 access key
  WAYBACK_SECRET_KEY           Optional Internet Archive SPN2 S3 secret key

Examples:
  post-deploy-ping --sitemap ./dist/sitemap-index.xml --indexnow-key "$INDEXNOW_KEY"
  post-deploy-ping --sitemap https://example.com/sitemap.xml --wayback --wayback-match "/blog/" --wayback-limit 3
  post-deploy-ping --url https://example.com/ --url https://example.com/about/ --indexnow --wayback --dry-run --json`);
}

/**
 * Read the value of a CLI flag, throwing cleanly if missing.
 * @param {string[]} args
 * @param {number} index
 * @param {string} flagName
 * @returns {string}
 */
function readValue(args, index, flagName) {
	const next = args[index + 1];
	if (next === undefined || next.startsWith('-')) {
		throw new Error(`Option ${flagName} requires a value.`);
	}
	return next;
}

/**
 * Parse a non-negative integer flag value.
 * @param {string} raw
 * @param {string} flagName
 * @returns {number}
 */
function parseNonNegativeInt(raw, flagName) {
	if (!/^\d+$/.test(raw.trim())) {
		throw new Error(`Option ${flagName} expects a non-negative integer, received "${raw}".`);
	}
	return Number.parseInt(raw.trim(), 10);
}

/**
 * Parse CLI flags supporting `--flag value` and `--flag=value`.
 * @param {string[]} argv
 */
function parseArgs(argv) {
	const opts = {
		sitemap: undefined,
		urls: [],
		host: undefined,
		indexnow: undefined,
		indexnowKey: process.env.INDEXNOW_KEY || undefined,
		keyLocation: undefined,
		indexnowEndpoint: undefined,
		wayback: false,
		waybackLimit: undefined,
		waybackMatch: undefined,
		waybackEndpoint: undefined,
		waybackAccessKey: process.env.WAYBACK_ACCESS_KEY || undefined,
		waybackSecretKey: process.env.WAYBACK_SECRET_KEY || undefined,
		delayMs: undefined,
		userAgent: undefined,
		dryRun: false,
		strict: false,
		json: false,
		quiet: false,
		help: false,
		version: false,
	};

	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i];
		if (token === '-h' || token === '--help') {
			opts.help = true;
			continue;
		}
		if (token === '-v' || token === '--version') {
			opts.version = true;
			continue;
		}
		if (token === '--indexnow') {
			opts.indexnow = true;
			continue;
		}
		if (token === '--wayback') {
			opts.wayback = true;
			continue;
		}
		if (token === '--dry-run') {
			opts.dryRun = true;
			continue;
		}
		if (token === '--strict') {
			opts.strict = true;
			continue;
		}
		if (token === '--json') {
			opts.json = true;
			continue;
		}
		if (token === '--quiet') {
			opts.quiet = true;
			continue;
		}

		const eqIndex = token.indexOf('=');
		const flag = eqIndex !== -1 ? token.slice(0, eqIndex) : token;
		const inlineValue = eqIndex !== -1 ? token.slice(eqIndex + 1) : null;

		const consumeValue = () => {
			if (inlineValue !== null) {
				if (!inlineValue) {
					throw new Error(`Option ${flag} requires a non-empty value.`);
				}
				return inlineValue;
			}
			const val = readValue(argv, i, flag);
			i += 1;
			return val;
		};

		switch (flag) {
			case '--sitemap':
				opts.sitemap = consumeValue();
				break;
			case '--url':
				opts.urls.push(consumeValue());
				break;
			case '--host':
				opts.host = consumeValue();
				break;
			case '--indexnow-key':
				opts.indexnowKey = consumeValue();
				break;
			case '--key-location':
				opts.keyLocation = consumeValue();
				break;
			case '--indexnow-endpoint':
				opts.indexnowEndpoint = consumeValue();
				break;
			case '--wayback-limit':
				opts.waybackLimit = parseNonNegativeInt(consumeValue(), flag);
				break;
			case '--wayback-match':
				opts.waybackMatch = consumeValue();
				break;
			case '--wayback-endpoint':
				opts.waybackEndpoint = consumeValue();
				break;
			case '--delay-ms':
				opts.delayMs = parseNonNegativeInt(consumeValue(), flag);
				break;
			case '--user-agent':
				opts.userAgent = consumeValue();
				break;
			default:
				throw new Error(`Unknown option: ${token}. Run with --help for usage.`);
		}
	}

	return opts;
}

async function main() {
	let opts;
	try {
		opts = parseArgs(process.argv.slice(2));
	} catch (err) {
		console.error(`Error: ${err.message}`);
		process.exit(1);
	}

	if (opts.help) {
		printHelp();
		return;
	}

	if (opts.version) {
		console.log(pkg.version);
		return;
	}

	try {
		const report = await runPostDeployPing(opts);

		if (opts.json) {
			console.log(JSON.stringify(report, null, 2));
		} else if (!opts.quiet) {
			console.log(formatReport(report));
		}

		if (!report.ok) {
			process.exit(1);
		}
	} catch (err) {
		if (opts.json) {
			console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
		} else {
			console.error(`Error: ${err.message}`);
		}
		process.exit(1);
	}
}

await main();
