/**
 * Live Web Search Provider (Tavily AI Engine)
 *
 * Grounded provider principles:
 * - Uses Tavily API as initial live-search and content-extraction provider
 * - Checks process.env.TAVILY_API_KEY; gracefully reports unconfigured state without throwing
 * - Accounts for credit consumption: 2 credits for advanced search, 1 credit per 5 page extractions
 * - Integrated with instance-local cache (6-hour search TTL) to avoid redundant credit usage
 * - Handles rate limits (429), timeouts, and network outages with structured degradation
 */

import { normalizeOpportunityUrl } from './urlSecurity.ts';
import { localDiscoveryCache } from './cache.ts';

export interface LiveSearchResultItem {
  title: string;
  url: string;
  rawUrl: string;
  content: string;
  score: number;
  publishedDate?: string;
}

export interface LiveSearchResponse {
  success: boolean;
  provider: 'tavily' | 'cache' | 'none';
  query: string;
  results: LiveSearchResultItem[];
  creditsConsumed: number;
  fromCache: boolean;
  reason?: string;
  error?: string;
}

export interface LiveExtractionResponse {
  success: boolean;
  urlsRequested: number;
  urlsExtracted: number;
  creditsConsumed: number;
  extractions: Array<{
    url: string;
    rawContent?: string;
    error?: string;
  }>;
  reason?: string;
}

/**
 * Checks whether Tavily API credentials are configured in the environment
 */
export function isTavilyConfigured(): boolean {
  const key = process.env.TAVILY_API_KEY;
  return Boolean(key && key.trim().length > 5 && !key.includes('placeholder'));
}

/**
 * Executes a live web search for academic and career opportunities using Tavily
 */
export async function executeLiveOpportunitySearch(
  query: string,
  options?: {
    searchDepth?: 'basic' | 'advanced';
    maxResults?: number;
    includeDomains?: string[];
    excludeDomains?: string[];
    timeoutMs?: number;
    bypassCache?: boolean;
  }
): Promise<LiveSearchResponse> {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery) {
    return {
      success: false,
      provider: 'none',
      query: '',
      results: [],
      creditsConsumed: 0,
      fromCache: false,
      reason: 'EMPTY_QUERY',
    };
  }

  const searchDepth = options?.searchDepth ?? 'advanced';
  const maxResults = options?.maxResults ?? 5;
  const timeoutMs = options?.timeoutMs ?? 5000;
  const bypassCache = options?.bypassCache ?? false;

  // 1. Check Instance-Local Cache
  const cacheKey = `search:${searchDepth}:${cleanQuery.toLowerCase()}`;
  if (!bypassCache) {
    const cached = localDiscoveryCache.get<LiveSearchResultItem[]>(cacheKey);
    if (cached) {
      return {
        success: true,
        provider: 'cache',
        query: cleanQuery,
        results: cached,
        creditsConsumed: 0,
        fromCache: true,
      };
    }
  }

  // 2. Check Credential Availability
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey || apiKey.trim().length === 0 || apiKey.includes('placeholder')) {
    return {
      success: false,
      provider: 'none',
      query: cleanQuery,
      results: [],
      creditsConsumed: 0,
      fromCache: false,
      reason: 'TAVILY_API_KEY_NOT_CONFIGURED',
      error: 'Tavily search API key is not configured in environment variables.',
    };
  }

  // 3. Execute Outbound Request to Tavily API
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload = {
      api_key: apiKey,
      query: cleanQuery,
      search_depth: searchDepth,
      max_results: maxResults,
      include_domains: options?.includeDomains,
      exclude_domains: options?.excludeDomains,
    };

    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    // Handle Rate Limit / Quota Exhaustion
    if (res.status === 429) {
      return {
        success: false,
        provider: 'tavily',
        query: cleanQuery,
        results: [],
        creditsConsumed: 0,
        fromCache: false,
        reason: 'QUOTA_EXHAUSTED',
        error: 'Tavily rate limit exceeded or monthly credits exhausted (HTTP 429).',
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        success: false,
        provider: 'tavily',
        query: cleanQuery,
        results: [],
        creditsConsumed: 0,
        fromCache: false,
        reason: 'INVALID_CREDENTIALS',
        error: 'Tavily API key is unauthorized or rejected.',
      };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        success: false,
        provider: 'tavily',
        query: cleanQuery,
        results: [],
        creditsConsumed: 0,
        fromCache: false,
        reason: 'PROVIDER_ERROR',
        error: `Tavily returned HTTP ${res.status}: ${errText.slice(0, 150)}`,
      };
    }

    const data = await res.json();
    const rawResults = data.results || [];

    const formattedResults: LiveSearchResultItem[] = rawResults.map((item: any) => {
      const norm = normalizeOpportunityUrl(item.url || '');
      return {
        title: (item.title || '').trim(),
        url: norm.canonicalUrl,
        rawUrl: norm.rawUrl,
        content: (item.content || '').trim(),
        score: typeof item.score === 'number' ? item.score : 0,
        publishedDate: item.published_date,
      };
    });

    // Advanced search consumes 2 credits; basic consumes 1
    const creditsConsumed = searchDepth === 'advanced' ? 2 : 1;

    // Cache successful search results (6 hours)
    localDiscoveryCache.set(cacheKey, formattedResults, 'search_results');

    return {
      success: true,
      provider: 'tavily',
      query: cleanQuery,
      results: formattedResults,
      creditsConsumed,
      fromCache: false,
    };
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      return {
        success: false,
        provider: 'tavily',
        query: cleanQuery,
        results: [],
        creditsConsumed: 0,
        fromCache: false,
        reason: 'TIMEOUT',
        error: `Tavily search request timed out after ${timeoutMs}ms`,
      };
    }
    return {
      success: false,
      provider: 'tavily',
      query: cleanQuery,
      results: [],
      creditsConsumed: 0,
      fromCache: false,
      reason: 'NETWORK_ERROR',
      error: err.message || String(err),
    };
  }
}

/**
 * Extracts raw page content and markdown from a list of candidate URLs
 * (Consumes 1 credit per 5 successful URL extractions)
 */
export async function executeTavilyExtract(
  urls: string[],
  timeoutMs = 8000
): Promise<LiveExtractionResponse> {
  const validUrls = urls.filter(u => u && u.startsWith('http'));
  if (validUrls.length === 0) {
    return {
      success: false,
      urlsRequested: 0,
      urlsExtracted: 0,
      creditsConsumed: 0,
      extractions: [],
      reason: 'NO_VALID_URLS',
    };
  }

  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey || apiKey.trim().length === 0 || apiKey.includes('placeholder')) {
    return {
      success: false,
      urlsRequested: validUrls.length,
      urlsExtracted: 0,
      creditsConsumed: 0,
      extractions: [],
      reason: 'TAVILY_API_KEY_NOT_CONFIGURED',
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch('https://api.tavily.com/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        urls: validUrls,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!res.ok) {
      return {
        success: false,
        urlsRequested: validUrls.length,
        urlsExtracted: 0,
        creditsConsumed: 0,
        extractions: [],
        reason: `HTTP_${res.status}`,
      };
    }

    const data = await res.json();
    const results = data.results || [];
    const successfulCount = results.filter((r: any) => r.raw_content).length;

    // Credit accounting: 1 credit per 5 successful URLs
    const creditsConsumed = Math.ceil(successfulCount / 5);

    return {
      success: true,
      urlsRequested: validUrls.length,
      urlsExtracted: successfulCount,
      creditsConsumed,
      extractions: results.map((r: any) => ({
        url: r.url,
        rawContent: r.raw_content,
        error: r.error,
      })),
    };
  } catch (err: any) {
    clearTimeout(timeoutId);
    return {
      success: false,
      urlsRequested: validUrls.length,
      urlsExtracted: 0,
      creditsConsumed: 0,
      extractions: [],
      reason: err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
    };
  }
}
