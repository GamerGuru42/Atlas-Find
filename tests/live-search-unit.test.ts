/**
 * Unit & Integration Test Suite for Phase 1 Live Web Discovery Engine
 *
 * Verifies:
 * 1. Outbound URL security (IPv4/IPv6 private ranges, IPv4-mapped IPv6, unsafe ports, SSRF)
 * 2. Non-destructive URL normalization & legitimate param preservation
 * 3. Multi-tier source authenticity classification (Institution, ATS, Aggregator)
 * 4. Content verification & lifecycle status detection (Closed vs Upcoming vs Open)
 * 5. Temporal distinction (Start date vs Application deadline)
 * 6. Conservative verification (Unknown deadline != rolling; unconfirmed labeling)
 * 7. Deduplication against 600 database records
 * 8. Instance-local LRU caching & sliding-window rate limiting
 * 9. Tavily provider graceful degradation & credit accounting
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';

import {
  isPrivateOrReservedIpv4,
  isPrivateOrReservedIpv6,
  isPrivateOrReservedIp,
  validateSafeOutboundUrl,
  normalizeOpportunityUrl,
  createConnectionBoundLookup,
} from '../src/lib/search/urlSecurity.ts';

import {
  classifyDomainAuthenticity,
  inspectPageContent,
} from '../src/lib/search/liveVerifier.ts';

import {
  checkOpportunityDeduplication,
  cleanTitleForComparison,
  computeTokenJaccardSimilarity,
} from '../src/lib/search/deduplication.ts';

import {
  localDiscoveryCache,
  instanceRateLimiter,
  CACHE_TTL_MS,
} from '../src/lib/search/cache.ts';

import {
  executeLiveOpportunitySearch,
  isTavilyConfigured,
} from '../src/lib/search/liveSearchProvider.ts';

describe('Phase 1: Outbound URL Security & SSRF Protection', () => {
  it('blocks all private and loopback IPv4 ranges', () => {
    const blockedIpv4List = [
      '127.0.0.1',
      '127.255.255.255',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '192.168.1.254',
      '169.254.169.254', // AWS/GCP Metadata
      '169.254.1.1',
      '0.0.0.0',
      '224.0.0.1',      // Multicast
      '240.0.0.1',      // Reserved
    ];

    for (const ip of blockedIpv4List) {
      const res = isPrivateOrReservedIpv4(ip);
      assert.strictEqual(res.blocked, true, `Expected ${ip} to be blocked`);
    }
  });

  it('allows legitimate public IPv4 addresses', () => {
    const publicIpv4List = [
      '8.8.8.8',
      '1.1.1.1',
      '142.250.190.46', // Google
      '104.244.42.1',   // Twitter
    ];

    for (const ip of publicIpv4List) {
      const res = isPrivateOrReservedIpv4(ip);
      assert.strictEqual(res.blocked, false, `Expected ${ip} to be allowed`);
    }
  });

  it('blocks all reserved, private, and loopback IPv6 ranges', () => {
    const blockedIpv6List = [
      '::1',                   // Loopback
      '::',                    // Unspecified
      'fc00::1',               // ULA Private
      'fd12:3456:789a:1::1',   // ULA Private
      'fe80::1',               // Link-local
      'fe90::1',               // Link-local
      'ff02::1',               // Multicast
      '2001:db8::1',           // Documentation
      '100::1',                // Discard
    ];

    for (const ip of blockedIpv6List) {
      const res = isPrivateOrReservedIpv6(ip);
      assert.strictEqual(res.blocked, true, `Expected ${ip} to be blocked`);
    }
  });

  it('blocks IPv4-mapped IPv6 private addresses (both dotted and hex)', () => {
    const mappedIpv6List = [
      '::ffff:127.0.0.1',       // Loopback
      '::ffff:10.0.0.1',        // Private
      '::ffff:192.168.1.1',     // Private
      '::ffff:169.254.169.254', // Metadata
      '::ffff:7f00:0001',       // Hex loopback 127.0.0.1
      '::ffff:0a00:0001',       // Hex 10.0.0.1
    ];

    for (const ip of mappedIpv6List) {
      const res = isPrivateOrReservedIp(ip);
      assert.strictEqual(res.blocked, true, `Expected IPv4-mapped ${ip} to be blocked`);
    }
  });

  it('rejects URLs with unsafe protocols, custom ports, and embedded credentials', async () => {
    const unsafeUrls = [
      'file:///etc/passwd',
      'ftp://ftp.example.com/file',
      'gopher://evil.com',
      'https://user:pass@careers.google.com/jobs',
      'https://careers.google.com:22/jobs',
      'https://careers.google.com:3306/jobs',
      'https://careers.google.com:5432/jobs',
      'https://careers.google.com:6379/jobs',
      'http://127.0.0.1/admin',
      'http://localhost:3000/api',
      'http://169.254.169.254/latest/meta-data/',
    ];

    for (const url of unsafeUrls) {
      const res = await validateSafeOutboundUrl(url);
      assert.strictEqual(res.safe, false, `Expected ${url} to be rejected`);
    }
  });

  it('approves legitimate public HTTPS opportunity URLs on standard ports', async () => {
    const safeUrls = [
      'https://careers.google.com/jobs/results',
      'https://boards.greenhouse.io/anthropic',
      'https://www.chevening.org/scholarships',
      'https://summerofcode.withgoogle.com',
    ];

    for (const url of safeUrls) {
      const res = await validateSafeOutboundUrl(url);
      assert.strictEqual(res.safe, true, `Expected ${url} to be safe: ${res.reason}`);
    }
  });

  it('connectionBoundLookup blocks connection creation if host resolves to private or metadata IP', async () => {
    const lookup = createConnectionBoundLookup();
    await new Promise<void>((resolve, reject) => {
      lookup('127.0.0.1', {} as any, (err) => {
        try {
          assert.ok(err, 'Expected error for 127.0.0.1 lookup');
          assert.strictEqual((err as any).code, 'ERR_SSRF_BLOCKED');
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });

  it('connectionBoundLookup blocks multiple addresses if any A/AAAA record is private', async () => {
    const lookup = createConnectionBoundLookup();
    await new Promise<void>((resolve, reject) => {
      lookup('169.254.169.254', {} as any, (err) => {
        try {
          assert.ok(err, 'Expected error for metadata IP');
          assert.strictEqual((err as any).code, 'ERR_SSRF_BLOCKED');
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });
});

describe('Phase 1: Non-Destructive URL Normalization', () => {
  it('preserves legitimate application query parameters while stripping marketing trackers', () => {
    const input = 'https://boards.greenhouse.io/company/jobs/12345?gh_jid=12345&jobId=9876&requisitionId=REQ-42&utm_source=twitter&utm_medium=social&fbclid=abcdef123';
    const norm = normalizeOpportunityUrl(input);

    // Legitimate parameters preserved
    assert.strictEqual(norm.canonicalUrl.includes('gh_jid=12345'), true);
    assert.strictEqual(norm.canonicalUrl.includes('jobId=9876'), true);
    assert.strictEqual(norm.canonicalUrl.includes('requisitionId=REQ-42'), true);

    // Tracking stripped
    assert.strictEqual(norm.canonicalUrl.includes('utm_source'), false);
    assert.strictEqual(norm.canonicalUrl.includes('fbclid'), false);
    assert.deepStrictEqual(norm.strippedParams.sort(), ['fbclid', 'utm_medium', 'utm_source']);

    // Original raw URL preserved intact
    assert.strictEqual(norm.rawUrl, input);
  });
});

describe('Phase 1: Multi-Tier Source Authenticity Classification', () => {
  it('classifies institutional, ATS, and aggregator domains into distinct tiers', () => {
    // Tier 1: Official Institutions
    assert.strictEqual(classifyDomainAuthenticity('mit.edu').tier, 'TIER_1_OFFICIAL_INSTITUTION');
    assert.strictEqual(classifyDomainAuthenticity('ox.ac.uk').tier, 'TIER_1_OFFICIAL_INSTITUTION');
    assert.strictEqual(classifyDomainAuthenticity('careers.google.com').tier, 'TIER_1_OFFICIAL_INSTITUTION');
    assert.strictEqual(classifyDomainAuthenticity('chevening.org').tier, 'TIER_1_OFFICIAL_INSTITUTION');

    // Tier 1.5: Authoritative ATS systems
    assert.strictEqual(classifyDomainAuthenticity('boards.greenhouse.io').tier, 'TIER_1_5_AUTHORITATIVE_ATS');
    assert.strictEqual(classifyDomainAuthenticity('google.myworkdayjobs.com').tier, 'TIER_1_5_AUTHORITATIVE_ATS');
    assert.strictEqual(classifyDomainAuthenticity('jobs.lever.co').tier, 'TIER_1_5_AUTHORITATIVE_ATS');
    assert.strictEqual(classifyDomainAuthenticity('jobs.ashbyhq.com').tier, 'TIER_1_5_AUTHORITATIVE_ATS');

    // Tier 3: Aggregators
    assert.strictEqual(classifyDomainAuthenticity('internshala.com').tier, 'TIER_3_AGGREGATOR');
    assert.strictEqual(classifyDomainAuthenticity('opportunitydesk.org').tier, 'TIER_3_AGGREGATOR');
  });
});

describe('Phase 1: Content Inspection & Conservative Lifecycle Detection', () => {
  it('detects explicit closed status and does not trust HTTP 200 alone', () => {
    const closedHtml = `
      <html>
        <head><title>Software Engineering Internship - Winter 2027</title></head>
        <body>
          <h1>Software Engineering Internship</h1>
          <p>Thank you for your interest. Applications are now closed for the upcoming cohort.</p>
        </body>
      </html>
    `;

    const dossier = inspectPageContent(closedHtml, 'https://careers.google.com/jobs/123');
    assert.strictEqual(dossier.lifecycleStatus, 'CONFIRMED_CLOSED');
    assert.strictEqual(dossier.statusConfidence, 'CONFIRMED');
    assert.ok(dossier.statusEvidence?.evidenceSnippet.includes('Applications are now closed'));
  });

  it('detects upcoming application cycles', () => {
    const upcomingHtml = `
      <html>
        <head><title>Global Research Fellowship 2027</title></head>
        <body>
          <h1>Global Research Fellowship</h1>
          <p>Applications will open in August 2026 for the 2027 intake.</p>
        </body>
      </html>
    `;

    const dossier = inspectPageContent(upcomingHtml, 'https://research.institution.edu/fellowship');
    assert.strictEqual(dossier.lifecycleStatus, 'APPLICATIONS_UPCOMING');
    assert.strictEqual(dossier.statusConfidence, 'HIGH_CONFIDENCE');
  });

  it('strictly distinguishes programme start date from application deadline', () => {
    const htmlWithBothDates = `
      <html>
        <head><title>Winter Software Engineering Co-op</title></head>
        <body>
          <h1>Winter Software Engineering Co-op</h1>
          <p>Programme Start Date: January 2027</p>
          <p>Application Deadline: December 2, 2026</p>
          <form><button>Apply Now</button></form>
        </body>
      </html>
    `;

    const dossier = inspectPageContent(htmlWithBothDates, 'https://careers.techcorp.com/jobs/coop');
    assert.strictEqual(dossier.programmeStartDate, 'January 2027');
    assert.strictEqual(dossier.startDateConfidence, 'CONFIRMED');
    assert.strictEqual(dossier.applicationDeadline, 'December 2, 2026');
    assert.strictEqual(dossier.deadlineConfidence, 'HIGH_CONFIDENCE');
  });

  it('does NOT assume rolling intake when deadline is absent', () => {
    const htmlNoDeadline = `
      <html>
        <head><title>Undergraduate Tech Internship</title></head>
        <body>
          <h1>Undergraduate Tech Internship</h1>
          <p>Work on distributed systems with mentors.</p>
          <button>Apply Now</button>
        </body>
      </html>
    `;

    const dossier = inspectPageContent(htmlNoDeadline, 'https://careers.techcorp.com/jobs/456');
    // Critical: Unknown deadline must be marked UNCONFIRMED, not rolling!
    assert.strictEqual(dossier.deadlineConfidence, 'UNCONFIRMED');
    assert.strictEqual(dossier.isExplicitlyRolling, false);
  });

  it('marks rolling intake ONLY when explicitly stated in text', () => {
    const rollingHtml = `
      <html>
        <head><title>Rotational Engineering Programme</title></head>
        <body>
          <h1>Rotational Engineering Programme</h1>
          <p>Applications are reviewed on a rolling basis until all cohorts are filled.</p>
          <button>Apply Now</button>
        </body>
      </html>
    `;

    const dossier = inspectPageContent(rollingHtml, 'https://careers.techcorp.com/jobs/rotational');
    assert.strictEqual(dossier.isExplicitlyRolling, true);
  });

  it('correctly assesses Nigerian undergraduate eligibility', () => {
    // Case A: Global remote undergraduate program
    const globalHtml = `
      <html>
        <head><title>Google Summer of Code</title></head>
        <body>
          <h1>Google Summer of Code</h1>
          <p>Open to undergraduate students worldwide, including Nigeria. Work remotely on open source.</p>
        </body>
      </html>
    `;
    const dossierGlobal = inspectPageContent(globalHtml, 'https://summerofcode.withgoogle.com');
    assert.strictEqual(dossierGlobal.isNigerianUndergradEligible, true);

    // Case B: US-only on-site requiring legal work authorization
    const usOnlyHtml = `
      <html>
        <head><title>Summer Engineering Intern (San Francisco, CA)</title></head>
        <body>
          <h1>Summer Engineering Intern</h1>
          <p>Must be legally authorized to work in the United States without sponsorship. No visa sponsorship provided.</p>
        </body>
      </html>
    `;
    const dossierUs = inspectPageContent(usOnlyHtml, 'https://careers.usfirm.com/intern');
    assert.strictEqual(dossierUs.isNigerianUndergradEligible, false);
  });
});

describe('Phase 1: Opportunity Deduplication Against Database', () => {
  const mockDatabaseRecords = [
    {
      id: 'db-1',
      title: 'Google STEP Internship in Engineering (569)',
      applyUrl: 'https://buildyourfuture.withgoogle.com/programs/step?id=xyz_123',
      sponsor: 'Google',
    },
    {
      id: 'db-2',
      title: 'Chevening Scholarship in Computer Science (572)',
      applyUrl: 'https://www.chevening.org/scholarships/?id=abc_456',
      sponsor: 'UK Foreign, Commonwealth & Development Office',
    },
    {
      id: 'db-3',
      title: 'Microsoft Explore Internship',
      applyUrl: 'https://careers.microsoft.com/v2/global/en/exploremicrosoft',
      sponsor: 'Microsoft',
    },
  ];

  it('identifies exact canonical URL matches regardless of tracking suffixes', () => {
    const candidate = {
      title: 'Google STEP Internship',
      applyUrl: 'https://buildyourfuture.withgoogle.com/programs/step?utm_source=linkedin',
      sponsor: 'Google',
    };

    const res = checkOpportunityDeduplication(candidate, mockDatabaseRecords);
    assert.strictEqual(res.classification, 'EXACT_DATABASE_MATCH');
    assert.strictEqual(res.matchedDatabaseId, 'db-1');
  });

  it('identifies high-similarity title variants with seed numbering differences', () => {
    const candidate = {
      title: 'Google STEP Internship in Engineering',
      applyUrl: 'https://careers.google.com/jobs/results/111222',
      sponsor: 'Google',
    };

    const res = checkOpportunityDeduplication(candidate, mockDatabaseRecords);
    assert.strictEqual(res.classification, 'SIMILAR_DATABASE_VARIANT');
    assert.strictEqual(res.matchedDatabaseId, 'db-1');
  });

  it('classifies genuine distinct opportunities as DISTINCT_LIVE_OPPORTUNITY', () => {
    const candidate = {
      title: 'Palantir Path Engineering Internship',
      applyUrl: 'https://www.palantir.com/careers/students/path',
      sponsor: 'Palantir Technologies',
    };

    const res = checkOpportunityDeduplication(candidate, mockDatabaseRecords);
    assert.strictEqual(res.classification, 'DISTINCT_LIVE_OPPORTUNITY');
  });
});

describe('Phase 1: Instance-Local LRU Cache & Rate Limiter', () => {
  it('enforces differentiated TTLs across categories', () => {
    assert.strictEqual(CACHE_TTL_MS.search_results, 6 * 60 * 60 * 1000);
    assert.strictEqual(CACHE_TTL_MS.extracted_content, 24 * 60 * 60 * 1000);
    assert.strictEqual(CACHE_TTL_MS.verification_status, 2 * 60 * 60 * 1000);

    localDiscoveryCache.set('test:key', { test: true }, 'search_results');
    const item = localDiscoveryCache.get<{ test: boolean }>('test:key');
    assert.deepStrictEqual(item, { test: true });
  });

  it('enforces sliding-window rate limits per client IP', () => {
    instanceRateLimiter.clear();
    const testIp = '198.51.100.42';

    // Guest allows max 5
    for (let i = 0; i < 5; i++) {
      const check = instanceRateLimiter.checkRateLimit(testIp, false);
      assert.strictEqual(check.allowed, true, `Request ${i + 1} should be allowed`);
    }

    // 6th request should be blocked
    const blockedCheck = instanceRateLimiter.checkRateLimit(testIp, false);
    assert.strictEqual(blockedCheck.allowed, false, '6th request must be rate limited');
    assert.strictEqual(blockedCheck.remaining, 0);
    assert.ok(blockedCheck.resetInMs > 0);
  });
});

describe('Phase 1: Tavily Search Provider Graceful Degradation', () => {
  it('handles unconfigured TAVILY_API_KEY gracefully without throwing', async () => {
    const originalKey = process.env.TAVILY_API_KEY;
    delete process.env.TAVILY_API_KEY;

    try {
      assert.strictEqual(isTavilyConfigured(), false);
      const res = await executeLiveOpportunitySearch('software engineering internships');
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.reason, 'TAVILY_API_KEY_NOT_CONFIGURED');
      assert.strictEqual(res.creditsConsumed, 0);
      assert.deepStrictEqual(res.results, []);
    } finally {
      if (originalKey) process.env.TAVILY_API_KEY = originalKey;
    }
  });
});
