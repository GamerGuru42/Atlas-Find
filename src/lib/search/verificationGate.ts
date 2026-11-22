/**
 * Backend Evidence Verification Gate
 *
 * Grounded verification principles:
 * 1. Strict Provenance Separation:
 *    - LIVE_VERIFIED: Confirmed via live web fetch + extracted DOM/JSON-LD evidence dossier.
 *    - DATABASE_ARCHIVAL: Sourced from historical database catalog; current cycle unverified.
 *    - UNVERIFIED: General homepage, portal root, or unconfirmed external listing.
 *    - LIVE_SEARCH_UNAVAILABLE: Search provider unavailable/unconfigured; no live search performed.
 *
 * 2. Backend-Enforced Verification Gate:
 *    - The backend, NOT the language model, decides which opportunities are verified or open.
 *    - An opportunity can ONLY receive OFFICIALLY_VERIFIED or CONFIRMED_OPEN if a valid
 *      dossier exists with authentic source tier, specific opportunity confirmation,
 *      and raw extracted evidence snippets for status and deadline.
 *    - Never treat existing database verificationStatus: "verified" as current proof.
 *    - If the source does not establish a deadline, retain UNCONFIRMED.
 *    - A general homepage (e.g. root domain) cannot verify a specific opportunity cycle.
 *    - Officially closed opportunities cannot appear as active open recommendations.
 */

import type { VerifiedOpportunityDossier, SourceAuthenticityTier } from './liveVerifier.ts';
import { normalizeOpportunityUrl } from './urlSecurity.ts';

export type ProvenanceClassification =
  | 'LIVE_VERIFIED'
  | 'DATABASE_ARCHIVAL'
  | 'UNVERIFIED'
  | 'LIVE_SEARCH_UNAVAILABLE';

export interface GateVerifiedOpportunity {
  id: string;
  title: string;
  sponsor: string;
  type: string;
  provenance: ProvenanceClassification;
  isOfficiallyVerified: boolean;
  lifecycleStatus: 'CONFIRMED_OPEN' | 'CLOSING_SOON' | 'APPLICATIONS_UPCOMING' | 'CONFIRMED_CLOSED' | 'UNCONFIRMED_STATUS';
  displayStatus: string;
  deadline: string;
  deadlineConfidence: 'CONFIRMED' | 'HIGH_CONFIDENCE' | 'MODERATE' | 'UNCONFIRMED';
  hasDeadlineEvidence: boolean;
  programmeStartDate?: string | null;
  applicationOpeningDate?: string | null;
  applyUrl: string;
  sourceUrl: string;
  sourceDomain: string;
  sourceAuthenticityTier: SourceAuthenticityTier;
  isSpecificOpportunity: boolean;
  eligibleCountries: string[];
  disciplines: string[];
  degreeLevel: string[];
  isNigerianUndergradEligible: boolean | 'UNCONFIRMED';
  evidenceSnippet?: string;
  deadlineEvidenceSnippet?: string;
  archivalNotice?: string;
  description?: string;
  eligibilityNotes?: string;
}

/**
 * Validates a database record through the server-side gate.
 * Stamping rule: Database records are ALWAYS classified as DATABASE_ARCHIVAL.
 * They are NEVER considered OFFICIALLY_VERIFIED or CONFIRMED_OPEN for current cycles,
 * regardless of what is stored in the database verificationStatus column.
 */
export function validateDatabaseRecordThroughGate(dbOpp: any): GateVerifiedOpportunity {
  const norm = normalizeOpportunityUrl(dbOpp.applyUrl || dbOpp.sourceUrl || 'https://unknown.portal');

  const isNigerianEligible =
    (!dbOpp.eligibleCountries || dbOpp.eligibleCountries.length === 0 || dbOpp.eligibleCountries.includes('Nigeria') || dbOpp.eligibleCountries.includes('Global') || dbOpp.eligibleCountries.includes('All')) &&
    (!dbOpp.degreeLevel || dbOpp.degreeLevel.length === 0 || dbOpp.degreeLevel.includes('bachelors') || dbOpp.degreeLevel.includes('undergraduate') || dbOpp.degreeLevel.includes('all'));

  const rawDeadline = dbOpp.deadline ? new Date(dbOpp.deadline) : null;
  const isPast = rawDeadline ? rawDeadline.getTime() < Date.now() : false;

  return {
    id: dbOpp.id,
    title: dbOpp.title,
    sponsor: dbOpp.sponsor || 'Organization',
    type: dbOpp.type || 'INTERNSHIP',
    provenance: 'DATABASE_ARCHIVAL',
    isOfficiallyVerified: false, // REJECT: database seed is not proof of current cycle
    lifecycleStatus: isPast ? 'CONFIRMED_CLOSED' : 'UNCONFIRMED_STATUS',
    displayStatus: isPast ? 'Historical Record (Past Deadline)' : 'Archival Catalog (Current Cycle Unverified)',
    deadline: rawDeadline
      ? `Unconfirmed (Historical Catalog Date: ${rawDeadline.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })})`
      : 'Unconfirmed',
    deadlineConfidence: 'UNCONFIRMED',
    hasDeadlineEvidence: false,
    applyUrl: dbOpp.applyUrl || norm.canonicalUrl,
    sourceUrl: dbOpp.sourceUrl || norm.rawUrl,
    sourceDomain: dbOpp.sourceDomain || norm.hostname,
    sourceAuthenticityTier: dbOpp.trustTier === 1 ? 'TIER_1_OFFICIAL_INSTITUTION' : dbOpp.trustTier === 2 ? 'TIER_2_RECOGNIZED_PORTAL' : 'TIER_3_AGGREGATOR',
    isSpecificOpportunity: true,
    eligibleCountries: dbOpp.eligibleCountries || [],
    disciplines: dbOpp.disciplines || [],
    degreeLevel: dbOpp.degreeLevel || [],
    isNigerianUndergradEligible: isNigerianEligible,
    archivalNotice: 'Retrieved from AtlasFind historical catalog. Current cycle application window and deadline have not been verified against live organizer pages.',
    description: dbOpp.description || '',
    eligibilityNotes: dbOpp.eligibility || '',
  };
}

/**
 * Validates a live-discovered opportunity and its verification dossier through the backend gate.
 * Strict evidence requirement:
 * - Must be authentic source (Tier 1, 1.5, or 2)
 * - Must be a specific opportunity listing (not a generic homepage or index)
 * - Must have extracted DOM/JSON-LD evidence for status
 * - If claiming a deadline date, must have extracted evidence for that deadline date
 */
export function validateLiveDiscoveryThroughGate(
  candidate: {
    id?: string;
    title: string;
    url: string;
    rawUrl?: string;
    sponsor?: string;
    type?: string;
    content?: string;
  },
  dossier: VerifiedOpportunityDossier
): GateVerifiedOpportunity {
  const norm = normalizeOpportunityUrl(candidate.url || dossier.canonicalUrl);

  // 1. General homepage rejection: A general homepage cannot verify a specific opportunity cycle
  if (!dossier.isSpecificOpportunity) {
    return {
      id: candidate.id || `unverified_${Buffer.from(norm.canonicalUrl).toString('base64url').slice(0, 16)}`,
      title: dossier.opportunityTitle || candidate.title,
      sponsor: dossier.sponsoringOrganization || candidate.sponsor || 'Organization',
      type: candidate.type || 'INTERNSHIP',
      provenance: 'UNVERIFIED',
      isOfficiallyVerified: false,
      lifecycleStatus: 'UNCONFIRMED_STATUS',
      displayStatus: 'Unverified (General Homepage / Directory)',
      deadline: 'Unconfirmed',
      deadlineConfidence: 'UNCONFIRMED',
      hasDeadlineEvidence: false,
      applyUrl: norm.canonicalUrl,
      sourceUrl: norm.rawUrl,
      sourceDomain: dossier.sourceDomain,
      sourceAuthenticityTier: dossier.sourceAuthenticityTier,
      isSpecificOpportunity: false,
      eligibleCountries: [],
      disciplines: [],
      degreeLevel: [],
      isNigerianUndergradEligible: 'UNCONFIRMED',
      evidenceSnippet: dossier.verificationNotes.join('; '),
      description: candidate.content || '',
    };
  }

  // 2. Closed opportunity verification: Closed opportunities cannot be presented as open
  if (dossier.lifecycleStatus === 'CONFIRMED_CLOSED') {
    return {
      id: candidate.id || `live_${Buffer.from(norm.canonicalUrl).toString('base64url').slice(0, 16)}`,
      title: dossier.opportunityTitle || candidate.title,
      sponsor: dossier.sponsoringOrganization || candidate.sponsor || 'Organization',
      type: candidate.type || 'INTERNSHIP',
      provenance: 'LIVE_VERIFIED',
      isOfficiallyVerified: true,
      lifecycleStatus: 'CONFIRMED_CLOSED',
      displayStatus: 'Confirmed Closed',
      deadline: dossier.applicationDeadline || 'Closed',
      deadlineConfidence: dossier.deadlineConfidence,
      hasDeadlineEvidence: Boolean(dossier.deadlineEvidence?.evidenceSnippet),
      applyUrl: norm.canonicalUrl,
      sourceUrl: norm.rawUrl,
      sourceDomain: dossier.sourceDomain,
      sourceAuthenticityTier: dossier.sourceAuthenticityTier,
      isSpecificOpportunity: true,
      eligibleCountries: dossier.eligibleNationalities,
      disciplines: [],
      degreeLevel: dossier.degreeLevels,
      isNigerianUndergradEligible: dossier.isNigerianUndergradEligible,
      evidenceSnippet: dossier.statusEvidence?.evidenceSnippet || 'Page confirms applications are closed.',
      deadlineEvidenceSnippet: dossier.deadlineEvidence?.evidenceSnippet,
      description: candidate.content || '',
    };
  }

  // 3. Open or Closing Soon verification: Must have authentic source and status evidence
  const hasValidStatusEvidence = Boolean(dossier.statusEvidence?.evidenceSnippet && dossier.statusEvidence.evidenceSnippet.trim().length > 0);
  const isAuthentic = dossier.isAuthenticSource;

  if (isAuthentic && hasValidStatusEvidence && (dossier.lifecycleStatus === 'CONFIRMED_OPEN' || dossier.lifecycleStatus === 'CLOSING_SOON' || dossier.lifecycleStatus === 'APPLICATIONS_UPCOMING')) {
    const hasDeadlineEvidence = Boolean(dossier.deadlineEvidence?.evidenceSnippet && dossier.deadlineConfidence !== 'UNCONFIRMED' && dossier.applicationDeadline);
    const resolvedDeadline = hasDeadlineEvidence
      ? dossier.applicationDeadline!
      : (dossier.isExplicitlyRolling ? 'Explicitly Rolling (Verified on Page)' : 'Unconfirmed');

    return {
      id: candidate.id || `live_${Buffer.from(norm.canonicalUrl).toString('base64url').slice(0, 16)}`,
      title: dossier.opportunityTitle || candidate.title,
      sponsor: dossier.sponsoringOrganization || candidate.sponsor || 'Organization',
      type: candidate.type || 'INTERNSHIP',
      provenance: 'LIVE_VERIFIED',
      isOfficiallyVerified: true,
      lifecycleStatus: dossier.lifecycleStatus,
      displayStatus: dossier.lifecycleStatus === 'CONFIRMED_OPEN' ? 'Confirmed Open' : dossier.lifecycleStatus === 'CLOSING_SOON' ? 'Closing Soon' : 'Applications Upcoming',
      deadline: resolvedDeadline,
      deadlineConfidence: hasDeadlineEvidence ? dossier.deadlineConfidence : 'UNCONFIRMED',
      hasDeadlineEvidence,
      programmeStartDate: dossier.programmeStartDate || null,
      applicationOpeningDate: dossier.applicationOpeningDate || null,
      applyUrl: norm.canonicalUrl,
      sourceUrl: norm.rawUrl,
      sourceDomain: dossier.sourceDomain,
      sourceAuthenticityTier: dossier.sourceAuthenticityTier,
      isSpecificOpportunity: true,
      eligibleCountries: dossier.eligibleNationalities,
      disciplines: [],
      degreeLevel: dossier.degreeLevels,
      isNigerianUndergradEligible: dossier.isNigerianUndergradEligible,
      evidenceSnippet: dossier.statusEvidence?.evidenceSnippet,
      deadlineEvidenceSnippet: dossier.deadlineEvidence?.evidenceSnippet,
      description: candidate.content || '',
    };
  }

  // 4. Default: Cannot verify status -> UNVERIFIED
  return {
    id: candidate.id || `unverified_${Buffer.from(norm.canonicalUrl).toString('base64url').slice(0, 16)}`,
    title: dossier.opportunityTitle || candidate.title,
    sponsor: dossier.sponsoringOrganization || candidate.sponsor || 'Organization',
    type: candidate.type || 'INTERNSHIP',
    provenance: 'UNVERIFIED',
    isOfficiallyVerified: false,
    lifecycleStatus: 'UNCONFIRMED_STATUS',
    displayStatus: 'Unconfirmed Status',
    deadline: 'Unconfirmed',
    deadlineConfidence: 'UNCONFIRMED',
    hasDeadlineEvidence: false,
    applyUrl: norm.canonicalUrl,
    sourceUrl: norm.rawUrl,
    sourceDomain: dossier.sourceDomain,
    sourceAuthenticityTier: dossier.sourceAuthenticityTier,
    isSpecificOpportunity: dossier.isSpecificOpportunity,
    eligibleCountries: dossier.eligibleNationalities,
    disciplines: [],
    degreeLevel: dossier.degreeLevels,
    isNigerianUndergradEligible: dossier.isNigerianUndergradEligible,
    evidenceSnippet: dossier.verificationNotes.join('; '),
    description: candidate.content || '',
  };
}

/**
 * Server-side gatekeeper that sanitizes any opportunity emitted by the language model.
 * The model CANNOT unilaterally override verification status or invent dates.
 */
export function sanitizeOpportunityOutput(
  emittedOpp: {
    id: string;
    title?: string;
    sponsor?: string;
    deadline?: string;
    applyUrl?: string;
  },
  knownGateOpportunities: GateVerifiedOpportunity[]
): {
  id: string;
  title: string;
  sponsor: string;
  deadline: string;
  applyUrl: string;
  provenance: ProvenanceClassification;
  isOfficiallyVerified: boolean;
  lifecycleStatus: string;
  displayStatus: string;
  archivalNotice?: string;
} {
  const match = knownGateOpportunities.find(o => o.id === emittedOpp.id || o.applyUrl === emittedOpp.applyUrl);

  if (!match) {
    return {
      id: emittedOpp.id,
      title: emittedOpp.title || 'Unverified Opportunity',
      sponsor: emittedOpp.sponsor || 'Organization',
      deadline: 'Unconfirmed',
      applyUrl: emittedOpp.applyUrl || '#',
      provenance: 'UNVERIFIED',
      isOfficiallyVerified: false,
      lifecycleStatus: 'UNCONFIRMED_STATUS',
      displayStatus: 'Unverified',
      archivalNotice: 'Opportunity not verified through AtlasFind server verification gate.',
    };
  }

  return {
    id: match.id,
    title: match.title,
    sponsor: match.sponsor,
    deadline: match.deadline,
    applyUrl: match.applyUrl,
    provenance: match.provenance,
    isOfficiallyVerified: match.isOfficiallyVerified,
    lifecycleStatus: match.lifecycleStatus,
    displayStatus: match.displayStatus,
    archivalNotice: match.archivalNotice,
  };
}
