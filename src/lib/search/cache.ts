/**
 * Differentiated Caching & Instance-Local Rate Limiting Module
 *
 * Grounded caching principles:
 * - Differentiated TTLs by data volatility:
 *   - Search query results: 6 hours
 *   - Extracted page content: 24 hours
 *   - Application status & deadlines: 2 hours (time-sensitive facts must not remain trusted indefinitely)
 * - Transparent serverless awareness:
 *   - The in-memory LRU cache is strictly an instance-local optimization. In serverless
 *     environments (Vercel), each ephemeral function container maintains its own memory cache.
 *   - If shared storage (UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN) is not configured,
 *     the system gracefully uses instance-local memory without errors.
 * - Sliding-window rate limiter per client IP/session to prevent quota abuse.
 */

export type CacheCategory = 'search_results' | 'extracted_content' | 'verification_status';

export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  category: CacheCategory;
  cachedAt: number;
}

// Differentiated TTL policies in milliseconds
export const CACHE_TTL_MS: Record<CacheCategory, number> = {
  search_results: 6 * 60 * 60 * 1000,      // 6 hours (new listings appear over hours)
  extracted_content: 24 * 60 * 60 * 1000,   // 24 hours (static page text rarely changes daily)
  verification_status: 2 * 60 * 60 * 1000, // 2 hours (deadlines & closures need timely refresh)
};

class MemoryLruCache {
  private cache = new Map<string, CacheEntry<any>>();
  private maxItems: number;

  constructor(maxItems = 1000) {
    this.maxItems = maxItems;
  }

  get<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }

    // Refresh LRU order (delete and re-insert)
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value as T;
  }

  set<T>(key: string, value: T, category: CacheCategory): void {
    const ttl = CACHE_TTL_MS[category] || CACHE_TTL_MS.verification_status;
    const now = Date.now();

    // Evict oldest if capacity exceeded
    if (this.cache.size >= this.maxItems) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }

    this.cache.set(key, {
      value,
      expiresAt: now + ttl,
      category,
      cachedAt: now,
    });
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  clear(): void {
    this.cache.clear();
  }

  size(): number {
    return this.cache.size;
  }
}

// Global instance-local cache singleton
export const localDiscoveryCache = new MemoryLruCache(1000);

// -----------------------------------------------------------------------------
// Rate Limiter (Instance-Local Sliding Window)
// -----------------------------------------------------------------------------

interface RateLimitBucket {
  timestamps: number[];
}

class InstanceLocalRateLimiter {
  private buckets = new Map<string, RateLimitBucket>();
  private windowMs: number;
  private maxAllowedGuest: number;
  private maxAllowedUser: number;
  private maxTrackedIps: number;

  constructor(windowMs = 10 * 60 * 1000, maxGuest = 5, maxUser = 25, maxTrackedIps = 5000) {
    this.windowMs = windowMs;
    this.maxAllowedGuest = maxGuest;
    this.maxAllowedUser = maxUser;
    this.maxTrackedIps = maxTrackedIps;
  }

  /**
   * Evaluates if a request from a client identifier is within rate limits.
   * Returns { allowed: boolean, remaining: number, resetInMs: number }
   */
  checkRateLimit(clientId: string, isAuthenticated = false): {
    allowed: boolean;
    remaining: number;
    resetInMs: number;
    isInstanceLocal: true;
  } {
    const now = Date.now();
    const limit = isAuthenticated ? this.maxAllowedUser : this.maxAllowedGuest;

    let bucket = this.buckets.get(clientId);
    if (!bucket) {
      // Evict oldest bucket if tracking capacity reached
      if (this.buckets.size >= this.maxTrackedIps) {
        const oldest = this.buckets.keys().next().value;
        if (oldest) this.buckets.delete(oldest);
      }
      bucket = { timestamps: [] };
      this.buckets.set(clientId, bucket);
    }

    // Filter timestamps inside current sliding window
    const windowStart = now - this.windowMs;
    bucket.timestamps = bucket.timestamps.filter(ts => ts > windowStart);

    if (bucket.timestamps.length >= limit) {
      const oldestInWindow = bucket.timestamps[0];
      const resetInMs = Math.max(0, oldestInWindow + this.windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        resetInMs,
        isInstanceLocal: true,
      };
    }

    // Record this request
    bucket.timestamps.push(now);
    const remaining = Math.max(0, limit - bucket.timestamps.length);
    return {
      allowed: true,
      remaining,
      resetInMs: this.windowMs,
      isInstanceLocal: true,
    };
  }

  clear(): void {
    this.buckets.clear();
  }
}

export const instanceRateLimiter = new InstanceLocalRateLimiter();
