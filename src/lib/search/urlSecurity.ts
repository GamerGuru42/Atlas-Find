/**
 * Outbound URL Security & SSRF Protection Module
 *
 * Implements strict, defense-in-depth network boundary protections for external
 * opportunity and portal validation:
 * - Comprehensive IPv4 and IPv6 private/reserved address blocking (including IPv4-mapped IPv6)
 * - DNS pre-resolution & rebinding checks
 * - Protocol, unsafe port, and embedded credential rejections
 * - Redirect revalidation (re-validates every redirect hop before connecting)
 * - Bounded response sizes (2MB limit) and timeouts (5,000ms default)
 * - Non-destructive URL normalization preserving legitimate job/requisition parameters
 */

import dnsPromises from 'node:dns/promises';
import net from 'node:net';

export interface UrlValidationResult {
  safe: boolean;
  reason?: string;
  resolvedIps?: string[];
  canonicalUrl?: string;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  allowHttp?: boolean;
}

export interface SafeFetchResponse {
  status: number;
  statusText: string;
  headers: Headers;
  finalUrl: string;
  text: string;
  bytesReceived: number;
  redirectChain: string[];
}

export interface NormalizedUrlResult {
  rawUrl: string;
  canonicalUrl: string;
  hostname: string;
  strippedParams: string[];
}

// -----------------------------------------------------------------------------
// 1. CIDR & IP Subnet Checking Logic
// -----------------------------------------------------------------------------

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(p => parseInt(p, 10));
  if (parts.length !== 4 || parts.some(p => isNaN(p) || p < 0 || p > 255)) {
    return -1;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

interface Ipv4Cidr {
  network: number;
  mask: number;
  description: string;
}

function parseIpv4Cidr(cidr: string, description: string): Ipv4Cidr {
  const [ipStr, prefixStr] = cidr.split('/');
  const prefix = parseInt(prefixStr, 10);
  const network = ipv4ToInt(ipStr);
  const mask = prefix === 0 ? 0 : ((~((1 << (32 - prefix)) - 1)) >>> 0);
  return { network: network & mask, mask, description };
}

// Complete IPv4 reserved/private ranges per IANA specifications
const IPV4_BLOCKED_RANGES: Ipv4Cidr[] = [
  parseIpv4Cidr('0.0.0.0/8', 'Current network (RFC 1122)'),
  parseIpv4Cidr('10.0.0.0/8', 'Private-Use (RFC 1918)'),
  parseIpv4Cidr('100.64.0.0/10', 'Shared Address Space / CGNAT (RFC 6598)'),
  parseIpv4Cidr('127.0.0.0/8', 'Loopback (RFC 1122)'),
  parseIpv4Cidr('169.254.0.0/16', 'Link-Local / Cloud Metadata (RFC 3927)'),
  parseIpv4Cidr('172.16.0.0/12', 'Private-Use (RFC 1918)'),
  parseIpv4Cidr('192.0.0.0/24', 'IETF Protocol Assignments (RFC 6890)'),
  parseIpv4Cidr('192.0.2.0/24', 'Documentation TEST-NET-1 (RFC 5737)'),
  parseIpv4Cidr('192.88.99.0/24', '6to4 Relay Anycast (RFC 7526)'),
  parseIpv4Cidr('192.168.0.0/16', 'Private-Use (RFC 1918)'),
  parseIpv4Cidr('198.18.0.0/15', 'Benchmarking (RFC 2544)'),
  parseIpv4Cidr('198.51.100.0/24', 'Documentation TEST-NET-2 (RFC 5737)'),
  parseIpv4Cidr('203.0.113.0/24', 'Documentation TEST-NET-3 (RFC 5737)'),
  parseIpv4Cidr('224.0.0.0/4', 'Multicast (RFC 5771)'),
  parseIpv4Cidr('240.0.0.0/4', 'Reserved for Future Use (RFC 1112)'),
  parseIpv4Cidr('255.255.255.255/32', 'Limited Broadcast (RFC 919)'),
];

export function isPrivateOrReservedIpv4(ip: string): { blocked: boolean; reason?: string } {
  const ipInt = ipv4ToInt(ip);
  if (ipInt === -1) {
    return { blocked: true, reason: 'Malformed IPv4 address' };
  }
  for (const range of IPV4_BLOCKED_RANGES) {
    if ((ipInt & range.mask) === range.network) {
      return { blocked: true, reason: `IPv4 ${ip} matches blocked range: ${range.description}` };
    }
  }
  return { blocked: false };
}

export function isPrivateOrReservedIpv6(ip: string): { blocked: boolean; reason?: string } {
  const normalized = ip.trim().toLowerCase();

  // 1. Unspecified address (::)
  if (normalized === '::' || normalized === '0:0:0:0:0:0:0:0') {
    return { blocked: true, reason: 'IPv6 Unspecified address' };
  }

  // 2. Loopback (::1)
  if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') {
    return { blocked: true, reason: 'IPv6 Loopback address' };
  }

  // 3. IPv4-Mapped IPv6 address (::ffff:x.x.x.x or ::ffff:hhhh:hhhh)
  const mappedMatch = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mappedMatch) {
    const embeddedIpv4 = mappedMatch[1];
    const check = isPrivateOrReservedIpv4(embeddedIpv4);
    if (check.blocked) {
      return { blocked: true, reason: `IPv4-mapped IPv6 embedded blocked address: ${check.reason}` };
    }
  }

  // Check hex-encoded IPv4-mapped (e.g. ::ffff:7f00:0001)
  if (normalized.startsWith('::ffff:')) {
    const remaining = normalized.slice(7);
    const hexParts = remaining.split(':');
    if (hexParts.length === 2) {
      const h1 = parseInt(hexParts[0], 16);
      const h2 = parseInt(hexParts[1], 16);
      if (!isNaN(h1) && !isNaN(h2)) {
        const b1 = (h1 >> 8) & 0xff;
        const b2 = h1 & 0xff;
        const b3 = (h2 >> 8) & 0xff;
        const b4 = h2 & 0xff;
        const ipv4Str = `${b1}.${b2}.${b3}.${b4}`;
        const check = isPrivateOrReservedIpv4(ipv4Str);
        if (check.blocked) {
          return { blocked: true, reason: `IPv4-mapped IPv6 hex embedded blocked address: ${check.reason}` };
        }
      }
    }
  }

  // 4. Unique Local Address - Private IPv6 (fc00::/7 - starts with fc or fd)
  if (/^f[cd][0-9a-f]{2}:/i.test(normalized) || normalized.startsWith('fc') || normalized.startsWith('fd')) {
    return { blocked: true, reason: 'IPv6 Unique Local / Private Address (fc00::/7)' };
  }

  // 5. Link-Local Address (fe80::/10 - starts with fe8, fe9, fea, feb)
  if (/^fe[89ab][0-9a-f]:/i.test(normalized)) {
    return { blocked: true, reason: 'IPv6 Link-Local Address (fe80::/10)' };
  }

  // 6. Multicast (ff00::/8 - starts with ff)
  if (/^ff[0-9a-f]{2}:/i.test(normalized)) {
    return { blocked: true, reason: 'IPv6 Multicast Address (ff00::/8)' };
  }

  // 7. Documentation (2001:db8::/32)
  if (normalized.startsWith('2001:db8:') || normalized.startsWith('2001:0db8:')) {
    return { blocked: true, reason: 'IPv6 Documentation Address (2001:db8::/32)' };
  }

  // 8. Discard-only (100::/64)
  if (normalized.startsWith('100::') || normalized.startsWith('0100::')) {
    return { blocked: true, reason: 'IPv6 Discard-only prefix (100::/64)' };
  }

  return { blocked: false };
}

export function isPrivateOrReservedIp(ip: string): { blocked: boolean; reason?: string } {
  const family = net.isIP(ip);
  if (family === 4) {
    return isPrivateOrReservedIpv4(ip);
  } else if (family === 6) {
    return isPrivateOrReservedIpv6(ip);
  }
  return { blocked: true, reason: `Unrecognized IP address format: ${ip}` };
}

// -----------------------------------------------------------------------------
// 2. Outbound URL Validation Engine
// -----------------------------------------------------------------------------

const ALLOWED_PORTS = new Set(['80', '443', '']);
const DISALLOWED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'local',
  'internal',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'router',
  'gateway',
]);

/**
 * Validates whether an outbound destination URL is safe to connect to,
 * verifying protocol, ports, credentials, and pre-resolving DNS against
 * private/reserved IP addresses to prevent SSRF and DNS rebinding.
 */
export async function validateSafeOutboundUrl(
  rawUrl: string,
  options?: { allowHttp?: boolean }
): Promise<UrlValidationResult> {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { safe: false, reason: 'URL string is empty or invalid' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (err: any) {
    return { safe: false, reason: `URL syntax invalid: ${err.message}` };
  }

  // 1. Protocol check
  const allowHttp = options?.allowHttp ?? false;
  if (parsed.protocol === 'https:') {
    // HTTPS is standard
  } else if (parsed.protocol === 'http:') {
    if (!allowHttp) {
      return { safe: false, reason: 'Insecure protocol: HTTP is not allowed by default (HTTPS required)' };
    }
  } else {
    return { safe: false, reason: `Disallowed protocol: ${parsed.protocol} (only HTTPS/HTTP permitted)` };
  }

  // 2. Embedded credentials check
  if (parsed.username || parsed.password) {
    return { safe: false, reason: 'URL contains embedded user credentials (user:pass@)' };
  }

  // 3. Port check
  if (!ALLOWED_PORTS.has(parsed.port)) {
    return { safe: false, reason: `Disallowed port: ${parsed.port} (only standard web ports 80/443 permitted)` };
  }

  // 4. Hostname check
  const hostname = parsed.hostname.toLowerCase();
  if (DISALLOWED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { safe: false, reason: `Hostname is in blocked local/internal domain set: ${hostname}` };
  }

  // 5. IP Address or DNS Pre-Resolution
  const resolvedIps: string[] = [];

  if (net.isIP(hostname)) {
    // Destination is directly an IP literal
    const ipCheck = isPrivateOrReservedIp(hostname);
    if (ipCheck.blocked) {
      return { safe: false, reason: ipCheck.reason, resolvedIps: [hostname] };
    }
    resolvedIps.push(hostname);
  } else {
    // Destination is a domain name - pre-resolve via DNS
    try {
      const records = await dnsPromises.lookup(hostname, { all: true });
      if (!records || records.length === 0) {
        return { safe: false, reason: `DNS lookup returned zero records for host: ${hostname}` };
      }

      for (const rec of records) {
        resolvedIps.push(rec.address);
        const check = isPrivateOrReservedIp(rec.address);
        if (check.blocked) {
          return {
            safe: false,
            reason: `Host ${hostname} resolves to blocked address: ${rec.address} (${check.reason})`,
            resolvedIps,
          };
        }
      }
    } catch (dnsErr: any) {
      return { safe: false, reason: `DNS resolution failed for ${hostname}: ${dnsErr.message}` };
    }
  }

  return {
    safe: true,
    resolvedIps,
    canonicalUrl: parsed.href,
  };
}

// -----------------------------------------------------------------------------
// 3. Connection-Bound Safe Outbound Fetch Wrapper with SSRF & Rebinding Protection
// -----------------------------------------------------------------------------

import http from 'node:http';
import https from 'node:https';

/**
 * Creates a socket-level lookup function that pre-resolves DNS and validates ALL
 * returned addresses against private/reserved/multicast ranges before establishing
 * the TCP/TLS socket. This binds validation directly to socket creation, completely
 * neutralizing DNS rebinding attacks.
 */
export function createConnectionBoundLookup(onValidatedIp?: (ip: string) => void) {
  return function connectionBoundLookup(
    hostname: string,
    options: any,
    callback: (err: NodeJS.ErrnoException | null, address: any, family?: number) => void
  ) {
    dnsPromises.lookup(hostname, { all: true }).then((addresses) => {
      if (!addresses || addresses.length === 0) {
        return callback(new Error(`DNS resolution returned zero records for host: ${hostname}`), null);
      }

      for (const rec of addresses) {
        const check = isPrivateOrReservedIp(rec.address);
        if (check.blocked) {
          const blockErr: any = new Error(
            `SSRF connection blocked: Host ${hostname} resolves to blocked address ${rec.address} (${check.reason})`
          );
          blockErr.code = 'ERR_SSRF_BLOCKED';
          return callback(blockErr, null);
        }
      }

      const chosen = addresses[0];
      if (onValidatedIp) {
        onValidatedIp(chosen.address);
      }

      if (options && options.all) {
        callback(null, addresses as any);
      } else {
        callback(null, chosen.address, chosen.family);
      }
    }).catch((err) => {
      callback(err, null);
    });
  };
}

/**
 * Performs a hardened HTTP/HTTPS request to external portals:
 * - Binds DNS validation to the socket connection via custom lookup (prevents DNS rebinding)
 * - Manually catches and re-validates each redirect hop before following
 * - Rejects non-standard ports, unsupported protocols, and embedded credentials
 * - Enforces bounded response payload limits (default 2MB)
 * - Enforces bounded timeout limits (default 5,000ms)
 */
export async function safeOutboundFetch(
  targetUrl: string,
  options?: SafeFetchOptions
): Promise<SafeFetchResponse> {
  const timeoutMs = options?.timeoutMs ?? 5000;
  const maxBytes = options?.maxBytes ?? 2 * 1024 * 1024; // 2MB default
  const maxRedirects = options?.maxRedirects ?? 5;
  const allowHttp = options?.allowHttp ?? false;

  let currentUrl = targetUrl;
  let redirectsRemaining = maxRedirects;
  const redirectChain: string[] = [currentUrl];

  while (redirectsRemaining >= 0) {
    // 1. Initial syntax, protocol, and port pre-validation
    const preCheck = await validateSafeOutboundUrl(currentUrl, { allowHttp });
    if (!preCheck.safe) {
      throw new Error(`Outbound security check failed for ${currentUrl}: ${preCheck.reason}`);
    }

    const parsed = new URL(currentUrl);
    const isHttps = parsed.protocol === 'https:';
    const requestModule = isHttps ? https : http;

    const res = await new Promise<{
      statusCode: number;
      statusMessage: string;
      headers: Record<string, string | string[] | undefined>;
      bodyText: string;
      bytesReceived: number;
    }>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout;

      const req = requestModule.request(
        parsed,
        {
          method: 'GET',
          lookup: createConnectionBoundLookup(),
          headers: {
            'User-Agent': 'AtlasFind-OpportunityValidator/1.0 (+https://atlas-find.vercel.app)',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
            'Accept-Language': 'en-US,en;q=0.9',
            ...options?.headers,
          },
          timeout: timeoutMs,
        },
        (response) => {
          clearTimeout(timer);
          const statusCode = response.statusCode || 0;
          const statusMessage = response.statusMessage || '';
          const headers = response.headers;

          // Check if this is a redirect
          if ([301, 302, 303, 307, 308].includes(statusCode)) {
            response.resume(); // drain response
            settled = true;
            return resolve({
              statusCode,
              statusMessage,
              headers,
              bodyText: '',
              bytesReceived: 0,
            });
          }

          // Check Content-Length header upfront
          const contentLengthStr = response.headers['content-length'];
          if (contentLengthStr) {
            const declaredSize = parseInt(Array.isArray(contentLengthStr) ? contentLengthStr[0] : contentLengthStr, 10);
            if (!isNaN(declaredSize) && declaredSize > maxBytes) {
              response.destroy();
              settled = true;
              return reject(new Error(`Payload size ${declaredSize} exceeds limit of ${maxBytes} bytes`));
            }
          }

          const chunks: Buffer[] = [];
          let bytesReceived = 0;

          response.on('data', (chunk: Buffer) => {
            bytesReceived += chunk.length;
            if (bytesReceived > maxBytes) {
              response.destroy();
              if (!settled) {
                settled = true;
                reject(new Error(`Response stream exceeded maximum allowed size of ${maxBytes} bytes`));
              }
              return;
            }
            chunks.push(chunk);
          });

          response.on('end', () => {
            if (!settled) {
              settled = true;
              const totalBuffer = Buffer.concat(chunks);
              const bodyText = totalBuffer.toString('utf-8');
              resolve({
                statusCode,
                statusMessage,
                headers,
                bodyText,
                bytesReceived,
              });
            }
          });

          response.on('error', (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          });
        }
      );

      timer = setTimeout(() => {
        req.destroy(new Error(`Request to ${currentUrl} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      req.on('timeout', () => {
        req.destroy(new Error(`Request to ${currentUrl} timed out after ${timeoutMs}ms`));
      });

      req.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      req.end();
    });

    // Handle Redirects
    if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
      const locationRaw = res.headers['location'];
      const location = Array.isArray(locationRaw) ? locationRaw[0] : locationRaw;
      if (!location) {
        throw new Error(`Redirect status ${res.statusCode} returned without Location header`);
      }

      // Resolve relative redirect against current URL
      const nextUrl = new URL(location, currentUrl).href;
      redirectChain.push(nextUrl);
      currentUrl = nextUrl;
      redirectsRemaining--;

      if (redirectsRemaining < 0) {
        throw new Error(`Maximum redirect limit (${maxRedirects}) exceeded`);
      }
      continue;
    }

    // Convert raw headers to Headers object
    const headersObj = new Headers();
    for (const [k, v] of Object.entries(res.headers)) {
      if (v !== undefined) {
        if (Array.isArray(v)) {
          v.forEach(val => headersObj.append(k, val));
        } else {
          headersObj.set(k, v);
        }
      }
    }

    return {
      status: res.statusCode,
      statusText: res.statusMessage,
      headers: headersObj,
      finalUrl: currentUrl,
      text: res.bodyText,
      bytesReceived: res.bytesReceived,
      redirectChain,
    };
  }

  throw new Error(`Exhausted redirects for ${targetUrl}`);
}

// -----------------------------------------------------------------------------
// 4. Non-Destructive URL Normalization Engine
// -----------------------------------------------------------------------------

// Only marketing and tracking query parameters that carry NO application data
const TRACKING_QUERY_PARAMS = new Set([
  // Marketing & analytics
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'utm_name',
  // Social & ads click IDs
  'fbclid',
  'gclid',
  'msclkid',
  'twclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  // Google Analytics & referrers
  '_ga',
  '_gl',
  'ref_src',
  'source_type',
  'spref',
]);

/**
 * Non-destructively normalizes an opportunity URL:
 * - Retains the original raw URL intact
 * - Preserves all legitimate application parameters (jobId, requisitionId, id, gh_jid, etc.)
 * - Strips only conclusively identified marketing/tracking query parameters
 * - Normalizes host case and removes trailing slash
 */
export function normalizeOpportunityUrl(rawUrl: string): NormalizedUrlResult {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { rawUrl: '', canonicalUrl: '', hostname: '', strippedParams: [] };
  }

  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.toLowerCase();
    const strippedParams: string[] = [];

    const keysToRemove: string[] = [];
    parsed.searchParams.forEach((_value, key) => {
      const lowerKey = key.toLowerCase();
      if (TRACKING_QUERY_PARAMS.has(lowerKey)) {
        keysToRemove.push(key);
      }
    });

    for (const k of keysToRemove) {
      strippedParams.push(k);
      parsed.searchParams.delete(k);
    }

    // Remove default ports if present
    if (parsed.port === '80' && parsed.protocol === 'http:') parsed.port = '';
    if (parsed.port === '443' && parsed.protocol === 'https:') parsed.port = '';

    // Standardize trailing slash on path (unless path is just '/')
    let pathname = parsed.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
      parsed.pathname = pathname;
    }

    return {
      rawUrl: trimmed,
      canonicalUrl: parsed.href,
      hostname,
      strippedParams,
    };
  } catch {
    return {
      rawUrl: trimmed,
      canonicalUrl: trimmed,
      hostname: '',
      strippedParams: [],
    };
  }
}
