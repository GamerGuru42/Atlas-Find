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
 * 2. Unambiguous Separation of Historical vs Current Closure:
 *    - HISTORICAL_CYCLE_CLOSED: Catalog deadline from a past intake has passed.
 *      CRITICAL: A past catalog deadline NEVER establishes that a current or upcoming intake is closed.
 *    - CONFIRMED_CURRENTLY_CLOSED: Live organizer page explicitly inspected and confirms applications are closed.
 *    - CONFIRMED_OPEN: Live organizer page verified with active application form/apply action.
 *    - UNCONFIRMED_STATUS: Current application status cannot be verified from live page or is unverified archival.
 *
 * 3. Evidence Enforcement for Eligibility & Work Arrangements:
 *    - Backend prohibits unsupported claims regarding nationality, degree level, geographic restrictions,
 *      remote/onsite format, work authorization, visa sponsorship, start date, and duration.
 *    - Sourced either via EVIDENCE_BACKED snippets or explicitly stamped GENERAL_GUIDANCE_UNVERIFIED.
 */

import type { VerifiedOpportunityDossier, SourceAuthenticityTier } from './liveVerifier.ts';
import { normalizeOpportunityUrl } from './urlSecurity.ts';

export type ProvenanceClassification =
  | 'LIVE_VERIFIED'
  | 'DATABASE_ARCHIVAL'
  | 'UNVERIFIED'
  | 'LIVE_SEARCH_UNAVAILABLE';

export type GateLifecycleStatus =
  | 'HISTORICAL_CYCLE_CLOSED'
  | 'CONFIRMED_CURRENTLY_CLOSED'
  | 'CONFIRMED_OPEN'
  | 'CLOSING_SOON'
  | 'APPLICATIONS_UPCOMING'
  | 'UNCONFIRMED_STATUS';

export type EligibilityEvidenceStatus = 'EVIDENCE_BACKED' | 'GENERAL_GUIDANCE_UNVERIFIED';

export interface EligibilityEvidenceDossier {
  status: EligibilityEvidenceStatus;
  nationalityEvidenceSnippet?: string;
  degreeEvidenceSnippet?: string;
  geographicEvidenceSnippet?: string;
  remoteArrangementSnippet?: string;
  workAuthSnippet?: string;
  durationSnippet?: string;
  startDateSnippet?: string;
  guidanceNotice: string;
}

export interface GateVerifiedOpportunity {
  id: string;
  title: string;
  sponsor: string;
  type: string;
  provenance: ProvenanceClassification;
  isOfficiallyVerified: boolean;
  lifecycleStatus: GateLifecycleStatus;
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
  eligibilityEvidence: EligibilityEvidenceDossier;
}

/**
 * Validates a database record through the server-side gate.
 * Stamping rule: Database records are ALWAYS classified as DATABASE_ARCHIVAL.
 * They are NEVER considered OFFICIALLY_VERIFIED or CONFIRMED_OPEN for current cycles,
 * regardless of what is stored in the database verificationStatus column.
 *
 * Historical vs Current Closure rule:
 * A past deadline in the database is stamped HISTORICAL_CYCLE_CLOSED.
 * It NEVER establishes that a current or upcoming cycle is closed.
 */
export function validateDatabaseRecordThroughGate(dbOpp: any): GateVerifiedOpportunity {
  const norm = normalizeOpportunityUrl(dbOpp.applyUrl || dbOpp.sourceUrl || 'https://unknown.portal');

  const isNigerianEligible =
    (!dbOpp.eligibleCountries || dbOpp.eligibleCountries.length === 0 || dbOpp.eligibleCountries.includes('Nigeria') || dbOpp.eligibleCountries.includes('Global') || dbOpp.eligibleCountries.includes('All')) &&
    (!dbOpp.degreeLevel || dbOpp.degreeLevel.length === 0 || dbOpp.degreeLevel.includes('bachelors') || dbOpp.degreeLevel.includes('undergraduate') || dbOpp.degreeLevel.includes('all'));

  const rawDeadline = dbOpp.deadline ? new Date(dbOpp.deadline) : null;
  const isPast = rawDeadline ? rawDeadline.getTime() < Date.now() : false;

  const lifecycleStatus: GateLifecycleStatus = isPast ? 'HISTORICAL_CYCLE_CLOSED' : 'UNCONFIRMED_STATUS';
  const displayStatus = isPast
    ? 'Historical Cycle Closed (Current/Upcoming Cycle Unverified)'
    : 'Archival Catalog (Current Cycle Unverified)';

  const archivalNotice = isPast
    ? 'The historical deadline in our catalog has passed. This ONLY reflects an earlier catalog cycle and does NOT establish that a current or upcoming intake is closed. Verify current cycle status directly on the official portal.'
    : 'Retrieved from AtlasFind historical catalog. Current cycle application window and deadline have not been verified against live organizer pages.';

  const eligibilityEvidence: EligibilityEvidenceDossier = {
    status: 'GENERAL_GUIDANCE_UNVERIFIED',
    guidanceNotice:
      'UNVERIFIED GENERAL GUIDANCE: This criteria is sourced from historical catalog records. Nationality eligibility, degree requirements, geographic restrictions, remote arrangements, work authorization, visa terms, start date, and duration have NOT been verified against the current programme cycle. Must be explicitly presented to the user as unverified general guidance.',
  };

  return {
    id: dbOpp.id,
    title: dbOpp.title,
    sponsor: dbOpp.sponsor || 'Organization',
    type: dbOpp.type || 'INTERNSHIP',
    provenance: 'DATABASE_ARCHIVAL',
    isOfficiallyVerified: false, // REJECT: database seed is not proof of current cycle
    lifecycleStatus,
    displayStatus,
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
    archivalNotice,
    description: dbOpp.description || '',
    eligibilityNotes: dbOpp.eligibility || '',
    eligibilityEvidence,
  };
}

/**
 * Validates a live-discovered opportunity and its verification dossier through the backend gate.
 * Strict evidence requirement:
 * - Must be authentic source (Tier 1, 1.5, or 2)
 * - Must be a specific opportunity listing (not a generic homepage or index)
 * - Must have extracted DOM/JSON-LD evidence for status
 * - If claiming a deadline date, must have extracted evidence for that deadline date
 * - Strictly separates CONFIRMED_CURRENTLY_CLOSED from historical closure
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

  const hasLiveEligibilityEvidence = Boolean(
    dossier.nationalityEvidence?.evidenceSnippet ||
    dossier.degreeEvidence?.evidenceSnippet ||
    dossier.remoteArrangementEvidence?.evidenceSnippet ||
    dossier.workAuthEvidence?.evidenceSnippet ||
    dossier.durationEvidence?.evidenceSnippet ||
    dossier.startDateEvidence?.evidenceSnippet
  );

  const eligibilityEvidence: EligibilityEvidenceDossier = {
    status: hasLiveEligibilityEvidence ? 'EVIDENCE_BACKED' : 'GENERAL_GUIDANCE_UNVERIFIED',
    nationalityEvidenceSnippet: dossier.nationalityEvidence?.evidenceSnippet,
    degreeEvidenceSnippet: dossier.degreeEvidence?.evidenceSnippet,
    geographicEvidenceSnippet: dossier.geographicEvidence?.evidenceSnippet,
    remoteArrangementSnippet: dossier.remoteArrangementEvidence?.evidenceSnippet,
    workAuthSnippet: dossier.workAuthEvidence?.evidenceSnippet,
    durationSnippet: dossier.durationEvidence?.evidenceSnippet,
    startDateSnippet: dossier.startDateEvidence?.evidenceSnippet,
    guidanceNotice: hasLiveEligibilityEvidence
      ? 'EVIDENCE BACKED: Eligibility criteria, work authorization, and arrangements extracted directly from live organizer page.'
      : 'UNVERIFIED GENERAL GUIDANCE: Live page does not state explicit eligibility, visa, or duration terms; present to user as general guidance requiring direct portal confirmation.',
  };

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
      eligibilityEvidence: {
        status: 'GENERAL_GUIDANCE_UNVERIFIED',
        guidanceNotice: 'UNVERIFIED GENERAL GUIDANCE: Target URL is a general organization homepage or index; does not contain cycle-specific eligibility terms.',
      },
    };
  }

  // 2. Closed opportunity verification: CONFIRMED_CURRENTLY_CLOSED (from live page)
  if (dossier.lifecycleStatus === 'CONFIRMED_CLOSED') {
    return {
      id: candidate.id || `live_${Buffer.from(norm.canonicalUrl).toString('base64url').slice(0, 16)}`,
      title: dossier.opportunityTitle || candidate.title,
      sponsor: dossier.sponsoringOrganization || candidate.sponsor || 'Organization',
      type: candidate.type || 'INTERNSHIP',
      provenance: 'LIVE_VERIFIED',
      isOfficiallyVerified: true,
      lifecycleStatus: 'CONFIRMED_CURRENTLY_CLOSED',
      displayStatus: 'Confirmed Currently Closed (Verified on Live Page)',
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
      evidenceSnippet: dossier.statusEvidence?.evidenceSnippet || 'Live page explicitly confirms applications are closed for this cycle.',
      deadlineEvidenceSnippet: dossier.deadlineEvidence?.evidenceSnippet,
      description: candidate.content || '',
      eligibilityEvidence,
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

    const mappedStatus: GateLifecycleStatus =
      dossier.lifecycleStatus === 'CONFIRMED_OPEN'
        ? 'CONFIRMED_OPEN'
        : dossier.lifecycleStatus === 'CLOSING_SOON'
        ? 'CLOSING_SOON'
        : 'APPLICATIONS_UPCOMING';

    const mappedDisplay =
      mappedStatus === 'CONFIRMED_OPEN'
        ? 'Confirmed Open (Verified on Live Page)'
        : mappedStatus === 'CLOSING_SOON'
        ? 'Closing Soon (Verified on Live Page)'
        : 'Applications Upcoming (Verified on Live Page)';

    return {
      id: candidate.id || `live_${Buffer.from(norm.canonicalUrl).toString('base64url').slice(0, 16)}`,
      title: dossier.opportunityTitle || candidate.title,
      sponsor: dossier.sponsoringOrganization || candidate.sponsor || 'Organization',
      type: candidate.type || 'INTERNSHIP',
      provenance: 'LIVE_VERIFIED',
      isOfficiallyVerified: true,
      lifecycleStatus: mappedStatus,
      displayStatus: mappedDisplay,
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
      eligibilityEvidence,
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
    eligibilityEvidence,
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
  lifecycleStatus: GateLifecycleStatus;
  displayStatus: string;
  archivalNotice?: string;
  eligibilityEvidence?: EligibilityEvidenceDossier;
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
      eligibilityEvidence: {
        status: 'GENERAL_GUIDANCE_UNVERIFIED',
        guidanceNotice: 'Unverified opportunity emitted by model without backend verification dossier.',
      },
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
    eligibilityEvidence: match.eligibilityEvidence,
  };
}
