# post-deploy-ping

Zero-dependency Node.js (>= 18) CLI, library, GitHub Composite Action, and GitLab CI/CD Component for post-deploy **IndexNow** search engine pings and **Internet Archive Wayback Machine** snapshots.

## Features

- **Zero Runtime Dependencies**: Pure Node.js ESM (`node:fs`, `node:path`, `node:url`, `globalThis.fetch`).
- **Local & Remote Sitemap Resolution**: Recursively parses `<urlset>` and `<sitemapindex>` documents from either local build output (`./dist/sitemap-index.xml`) or live HTTP(S) URLs, with XML entity unescaping (`&amp;`, `&#39;`, CDATA).
- **IndexNow Batch Dispatcher**: Auto-derives `host` and `keyLocation`, deduplicates URLs, chunks batches at the 10,000-URL protocol limit, and accepts HTTP `200`, `202`, and `204`.
- **Wayback Machine Snapshotter**: Filters sitemap URLs with optional `--wayback-match` regex, prioritizes newest entries by `<lastmod>`, caps volume (`--wayback-limit`), supports optional SPN2 `Authorization: LOW <access>:<secret>` headers, and stops gracefully on HTTP `429` rate limits.
- **CI/CD Native**: Ships as an npm CLI (`npx post-deploy-ping`), a GitHub Composite Action (`action.yml`), and a GitLab CI/CD Component (`templates/ping.yml`).

## Installation

```bash
npm install --save-dev post-deploy-ping
```

Or invoke directly without installing:

```bash
npx post-deploy-ping --sitemap ./dist/sitemap-index.xml --indexnow-key "$INDEXNOW_KEY"
```

## CLI Usage

```text
post-deploy-ping [options]
```

### Options

| Flag | Description | Default / Env |
| --- | --- | --- |
| `--sitemap <path\|url>` | Local XML file or HTTP(S) sitemap / sitemap-index URL | — |
| `--url <url>` | Explicit URL to submit (repeatable) | — |
| `--host <host>` | Override IndexNow `host` field | First URL hostname |
| `--indexnow` | Enable IndexNow submission | Auto-enabled when key is set |
| `--indexnow-key <key>` | IndexNow verification key | `INDEXNOW_KEY` |
| `--key-location <url>` | Custom IndexNow key file URL | `https://<host>/<key>.txt` |
| `--indexnow-endpoint <url>` | IndexNow API endpoint | `https://api.indexnow.org/indexnow` |
| `--wayback` | Enable Internet Archive Wayback Machine snapshots | `false` |
| `--wayback-limit <n>` | Max sitemap URLs to snapshot on Wayback Machine | `5` |
| `--wayback-match <regex>` | Regex filter applied to sitemap URLs before `--wayback-limit` | — |
| `--wayback-endpoint <url>` | Wayback Machine Save endpoint | `https://web.archive.org/save/` |
| `--delay-ms <ms>` | Delay between Wayback requests in ms | `1500` |
| `--user-agent <ua>` | Custom `User-Agent` header | `post-deploy-ping/1.0` |
| `--dry-run` | Resolve URLs and print plan without making network writes | `false` |
| `--strict` | Exit with code `1` on any IndexNow or Wayback error / `429` | `false` |
| `--json` | Print machine-readable JSON output | `false` |
| `--quiet` | Suppress informational stdout (ignored when `--json` is set) | `false` |
| `-h, --help` | Print help and exit | — |
| `-v, --version` | Print version and exit | — |

Environment variables:

- `INDEXNOW_KEY`: Fallback for `--indexnow-key`.
- `WAYBACK_ACCESS_KEY` and `WAYBACK_SECRET_KEY`: Optional Internet Archive SPN2 S3 keys sent as `Authorization: LOW <access>:<secret>`.

### CLI Examples

```bash
# Ping IndexNow using a built local sitemap
post-deploy-ping --sitemap ./dist/sitemap-index.xml --indexnow-key "$INDEXNOW_KEY"

# Archive the 3 newest blog posts on Wayback Machine + ping IndexNow
post-deploy-ping \
  --sitemap https://www.example.com/sitemap-index.xml \
  --indexnow \
  --wayback \
  --wayback-match "/blog/" \
  --wayback-limit 3

# Dry-run specific URLs with JSON output
post-deploy-ping \
  --url https://www.example.com/ \
  --url https://www.example.com/about/ \
  --indexnow-key 0123456789abcdef0123456789abcdef \
  --wayback \
  --dry-run \
  --json
```

## Programmatic API

```js
import {
  loadSitemapUrls,
  pingIndexNow,
  snapshotWayback,
  runPostDeployPing,
  formatReport,
} from 'post-deploy-ping';

const report = await runPostDeployPing({
  sitemap: './dist/sitemap-index.xml',
  indexnowKey: process.env.INDEXNOW_KEY,
  wayback: true,
  waybackMatch: /\/blog\//,
  waybackLimit: 3,
});

console.log(formatReport(report));
```

## GitHub Composite Action

```yaml
- name: Post-deploy search & archive ping
  uses: edstuurman/post-deploy-ping@v1
  with:
    sitemap: ./dist/sitemap-index.xml
    indexnow: 'true'
    indexnow-key: ${{ secrets.INDEXNOW_KEY }}
    wayback: 'true'
    wayback-match: '/blog/'
    wayback-limit: '3'
  env:
    WAYBACK_ACCESS_KEY: ${{ secrets.WAYBACK_ACCESS_KEY }}
    WAYBACK_SECRET_KEY: ${{ secrets.WAYBACK_SECRET_KEY }}
```

## GitLab CI/CD Component

```yaml
include:
  - component: gitlab.com/edstuurman/post-deploy-ping/ping@1.0.0
    inputs:
      stage: deploy
      sitemap: ./dist/sitemap-index.xml
      indexnow: true
      indexnow_key: $INDEXNOW_KEY
      wayback: true
      wayback_match: '/blog/'
      wayback_limit: '3'
```

## IndexNow Verification Prerequisite

IndexNow requires hosting a UTF-8 text file containing your key at `https://<host>/<key>.txt` (or the custom URL passed via `--key-location`). Ensure that file is published in your static `public/` directory before running `post-deploy-ping`.

## License

MIT © [Edouard Stuurman](https://www.stuurman.com)
