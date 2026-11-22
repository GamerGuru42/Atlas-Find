/**
 * Opportunity Deduplication & Canonicalization Module
 *
 * Grounded deduplication principles:
 * - Non-destructive: preserves original database records and URLs without alterations
 * - Canonical URL matching: strips marketing query parameters while preserving legitimate job IDs
 * - Cross-references live discovered opportunities against existing database records
 * - Detects artificial permutation variants (e.g. titles with trailing '(569)' seed numbers)
 * - Classifies matches into EXACT_DATABASE_MATCH, SIMILAR_DATABASE_VARIANT, or DISTINCT_LIVE_OPPORTUNITY
 */

import { normalizeOpportunityUrl } from './urlSecurity.ts';

export type DeduplicationClassification =
  | 'EXACT_DATABASE_MATCH'
  | 'SIMILAR_DATABASE_VARIANT'
  | 'DISTINCT_LIVE_OPPORTUNITY';

export interface DeduplicationComparisonResult {
  classification: DeduplicationClassification;
  matchedDatabaseId?: string;
  matchedDatabaseTitle?: string;
  matchedDatabaseSponsor?: string;
  similarityScore: number; // 0.0 to 1.0
  reason: string;
}

/**
 * Strips artificial seed numbering like " (569)" or " (123)" and standardizes title string
 */
export function cleanTitleForComparison(title: string): string {
  if (!title) return '';
  return title
    .replace(/\s*\(\d+\)$/, '') // Strip trailing "(123)" seed numbering
    .replace(/[^a-zA-Z0-9\s]/g, ' ') // Strip special characters
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Computes Jaccard word-set similarity between two strings (0.0 to 1.0)
 */
export function computeTokenJaccardSimilarity(strA: string, strB: string): number {
  const wordsA = new Set(cleanTitleForComparison(strA).split(' ').filter(w => w.length > 2));
  const wordsB = new Set(cleanTitleForComparison(strB).split(' ').filter(w => w.length > 2));

  if (wordsA.size === 0 || wordsB.size === 0) return 0;

  let intersectionCount = 0;
  for (const word of wordsA) {
    if (wordsB.has(word)) {
      intersectionCount++;
    }
  }

  const unionCount = new Set([...wordsA, ...wordsB]).size;
  return unionCount === 0 ? 0 : intersectionCount / unionCount;
}

/**
 * Checks if a query string is specifically an artificial seed tracking artifact (e.g. id=xyz_123)
 */
export function isArtificialSeedIdParam(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    const idVal = u.searchParams.get('id');
    return Boolean(idVal && /^[a-z0-9]+_\d+$/i.test(idVal));
  } catch {
    return false;
  }
}

/**
 * Returns origin + pathname without query params or trailing slash
 */
export function getBaseUrlPath(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    let p = u.pathname;
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    return `${u.origin}${p}`.toLowerCase();
  } catch {
    return urlStr.toLowerCase();
  }
}

/**
 * Compares a candidate opportunity against an array of existing database opportunities
 */
export function checkOpportunityDeduplication(
  candidate: {
    title: string;
    applyUrl?: string;
    sponsor?: string;
  },
  existingDatabaseRecords: Array<{
    id: string;
    title: string;
    applyUrl?: string | null;
    sponsor?: string;
  }>
): DeduplicationComparisonResult {
  const candidateNorm = candidate.applyUrl ? normalizeOpportunityUrl(candidate.applyUrl) : null;
  const candidateCleanTitle = cleanTitleForComparison(candidate.title);
  const candidateSponsorClean = (candidate.sponsor || '').trim().toLowerCase();
  const candidateBasePath = candidateNorm?.canonicalUrl ? getBaseUrlPath(candidateNorm.canonicalUrl) : '';

  let highestSimilarity = 0;
  let bestMatch: (typeof existingDatabaseRecords)[0] | null = null;
  let matchReason = '';

  for (const dbOpp of existingDatabaseRecords) {
    const dbNorm = dbOpp.applyUrl ? normalizeOpportunityUrl(dbOpp.applyUrl) : null;
    const dbBasePath = dbNorm?.canonicalUrl ? getBaseUrlPath(dbNorm.canonicalUrl) : '';

    // 1. Exact Canonical URL match OR Base URL match where difference is only artificial seed id
    if (candidateNorm && dbNorm && candidateNorm.canonicalUrl && dbNorm.canonicalUrl) {
      if (candidateNorm.canonicalUrl === dbNorm.canonicalUrl) {
        return {
          classification: 'EXACT_DATABASE_MATCH',
          matchedDatabaseId: dbOpp.id,
          matchedDatabaseTitle: dbOpp.title,
          matchedDatabaseSponsor: dbOpp.sponsor,
          similarityScore: 1.0,
          reason: `Exact canonical URL match: ${candidateNorm.canonicalUrl}`,
        };
      }

      // Check base path match when DB has artificial seed ID parameter
      if (candidateBasePath && dbBasePath && candidateBasePath === dbBasePath) {
        const isDbArtificialSeed = isArtificialSeedIdParam(dbOpp.applyUrl || '');
        if (isDbArtificialSeed) {
          return {
            classification: 'EXACT_DATABASE_MATCH',
            matchedDatabaseId: dbOpp.id,
            matchedDatabaseTitle: dbOpp.title,
            matchedDatabaseSponsor: dbOpp.sponsor,
            similarityScore: 1.0,
            reason: `Base URL match with existing database seed record: ${candidateBasePath}`,
          };
        }
      }
    }

    // 2. Exact Title + Same Sponsor match
    const dbCleanTitle = cleanTitleForComparison(dbOpp.title);
    const dbSponsorClean = (dbOpp.sponsor || '').trim().toLowerCase();

    if (candidateCleanTitle === dbCleanTitle && candidateSponsorClean && candidateSponsorClean === dbSponsorClean) {
      // If URLs point to different locations, it's a similar program variant
      const urlsDifferent = candidateBasePath && dbBasePath && candidateBasePath !== dbBasePath;
      return {
        classification: urlsDifferent ? 'SIMILAR_DATABASE_VARIANT' : 'EXACT_DATABASE_MATCH',
        matchedDatabaseId: dbOpp.id,
        matchedDatabaseTitle: dbOpp.title,
        matchedDatabaseSponsor: dbOpp.sponsor,
        similarityScore: 1.0,
        reason: urlsDifferent
          ? `Identical program title with different application portal URL: ${dbOpp.title}`
          : 'Identical base title and identical sponsoring organization',
      };
    }

    // 3. High Title Similarity (Jaccard) when sponsor matches or is related
    const similarity = computeTokenJaccardSimilarity(candidate.title, dbOpp.title);
    const sameSponsor = candidateSponsorClean && dbSponsorClean && (
      candidateSponsorClean.includes(dbSponsorClean) || dbSponsorClean.includes(candidateSponsorClean)
    );

    if (sameSponsor && similarity > 0.70) {
      if (similarity > highestSimilarity) {
        highestSimilarity = similarity;
        bestMatch = dbOpp;
        matchReason = `Same sponsor (${dbOpp.sponsor}) and high title similarity (${(similarity * 100).toFixed(0)}%)`;
      }
    } else if (similarity > 0.85) {
      if (similarity > highestSimilarity) {
        highestSimilarity = similarity;
        bestMatch = dbOpp;
        matchReason = `Very high title similarity (${(similarity * 100).toFixed(0)}%)`;
      }
    }
  }

  if (bestMatch && highestSimilarity >= 0.70) {
    return {
      classification: 'SIMILAR_DATABASE_VARIANT',
      matchedDatabaseId: bestMatch.id,
      matchedDatabaseTitle: bestMatch.title,
      matchedDatabaseSponsor: bestMatch.sponsor,
      similarityScore: highestSimilarity,
      reason: matchReason,
    };
  }

  return {
    classification: 'DISTINCT_LIVE_OPPORTUNITY',
    similarityScore: highestSimilarity,
    reason: 'No duplicate or high-similarity match identified in existing records',
  };
}
