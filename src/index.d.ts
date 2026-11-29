export interface SitemapEntry {
	url: string;
	lastmod: string | null;
}

export interface LoadSitemapOptions {
	maxDepth?: number;
	cwd?: string;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	userAgent?: string;
}

export interface PingIndexNowOptions {
	key: string;
	urls: Array<string | { url: string }>;
	host?: string;
	keyLocation?: string;
	endpoint?: string;
	dryRun?: boolean;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	userAgent?: string;
}

export interface IndexNowBatchResult {
	batch: number;
	count: number;
	ok: boolean;
	status: number | null;
	dryRun?: boolean;
	payload?: {
		host: string;
		key: string;
		keyLocation: string;
		urlList: string[];
	};
	error?: string;
	responseText?: string;
}

export interface PingIndexNowResult {
	ok: boolean;
	dryRun: boolean;
	host: string;
	keyLocation: string;
	endpoint: string;
	totalUrls: number;
	batches: IndexNowBatchResult[];
}

export interface SnapshotWaybackOptions {
	urls?: Array<string | { url: string; lastmod?: string | null }>;
	entries?: SitemapEntry[];
	explicit?: boolean;
	match?: RegExp | string;
	limit?: number;
	endpoint?: string;
	accessKey?: string;
	secretKey?: string;
	delayMs?: number;
	dryRun?: boolean;
	strict?: boolean;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	userAgent?: string;
}

export interface WaybackItemResult {
	url: string;
	lastmod: string | null;
	outcome: 'saved' | 'skipped' | 'rate-limited' | 'error' | 'dry-run';
	ok: boolean;
	status: number | null;
	requestUrl: string;
	archiveUrl: string | null;
	reason?: string;
	error?: string;
}

export interface SnapshotWaybackResult {
	ok: boolean;
	dryRun: boolean;
	rateLimited: boolean;
	endpoint: string;
	selectedCount: number;
	savedCount: number;
	skippedCount: number;
	failedCount: number;
	results: WaybackItemResult[];
}

export interface RunPostDeployPingOptions {
	sitemap?: string;
	urls?: string[];
	host?: string;
	indexnow?: boolean;
	indexnowKey?: string;
	keyLocation?: string;
	indexnowEndpoint?: string;
	wayback?: boolean;
	waybackLimit?: number;
	waybackMatch?: RegExp | string;
	waybackEndpoint?: string;
	waybackAccessKey?: string;
	waybackSecretKey?: string;
	delayMs?: number;
	userAgent?: string;
	dryRun?: boolean;
	strict?: boolean;
	cwd?: string;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
}

export interface PostDeployPingReport {
	ok: boolean;
	dryRun: boolean;
	strict: boolean;
	totalUrls: number;
	explicitUrls: string[];
	sitemapUrlsCount: number;
	indexnow: PingIndexNowResult | null;
	wayback: SnapshotWaybackResult | null;
	warnings: string[];
}

export function loadSitemapUrls(source: string, options?: LoadSitemapOptions): Promise<SitemapEntry[]>;

export function pingIndexNow(options: PingIndexNowOptions): Promise<PingIndexNowResult>;

export function snapshotWayback(options: SnapshotWaybackOptions): Promise<SnapshotWaybackResult>;

export function runPostDeployPing(options?: RunPostDeployPingOptions): Promise<PostDeployPingReport>;

export function formatReport(report: PostDeployPingReport): string;
