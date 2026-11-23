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
  workArrangement: 'REMOTE' | 'HYBRID' | 'ONSITE' | 'UNCONFIRMED';
  workLocation?: string;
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

  // Conservative rule: NEVER infer Nigerian eligibility from absence of restrictions!
  // Only explicitly stated Nigeria / Global eligible countries are eligible. If missing/empty, it is UNCONFIRMED.
  const hasExplicitNigerianEligibility =
    Boolean(dbOpp.eligibleCountries && Array.isArray(dbOpp.eligibleCountries) && (dbOpp.eligibleCountries.includes('Nigeria') || dbOpp.eligibleCountries.includes('Global') || dbOpp.eligibleCountries.includes('All'))) &&
    Boolean(dbOpp.degreeLevel && Array.isArray(dbOpp.degreeLevel) && (dbOpp.degreeLevel.includes('bachelors') || dbOpp.degreeLevel.includes('undergraduate') || dbOpp.degreeLevel.includes('all')));

  const isNigerianUndergradEligible: boolean | 'UNCONFIRMED' = hasExplicitNigerianEligibility
    ? true
    : (dbOpp.eligibleCountries && dbOpp.eligibleCountries.length > 0 && !dbOpp.eligibleCountries.includes('Nigeria') && !dbOpp.eligibleCountries.includes('Global') && !dbOpp.eligibleCountries.includes('All'))
    ? false
    : 'UNCONFIRMED';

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
    isNigerianUndergradEligible,
    workArrangement: 'UNCONFIRMED',
    workLocation: dbOpp.location || undefined,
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

  let workArrangement: 'REMOTE' | 'HYBRID' | 'ONSITE' | 'UNCONFIRMED' = dossier.workArrangement || 'UNCONFIRMED';
  if (workArrangement === 'UNCONFIRMED' && dossier.remoteArrangementEvidence?.evidenceSnippet) {
    const snippet = dossier.remoteArrangementEvidence.evidenceSnippet.toLowerCase();
    if (/hybrid/i.test(snippet)) {
      workArrangement = 'HYBRID';
    } else if (/onsite|in-person|office-based/i.test(snippet)) {
      workArrangement = 'ONSITE';
    } else if (/100% remote|fully remote|virtual internship|work from home/i.test(snippet)) {
      workArrangement = 'REMOTE';
    }
  }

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
      workArrangement: 'UNCONFIRMED',
      workLocation: dossier.workLocation,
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
      workArrangement,
      workLocation: dossier.workLocation,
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
      workArrangement,
      workLocation: dossier.workLocation,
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
    workArrangement: 'UNCONFIRMED',
    workLocation: dossier.workLocation,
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
  workArrangement: 'REMOTE' | 'HYBRID' | 'ONSITE' | 'UNCONFIRMED';
  workLocation?: string;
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
      workArrangement: 'UNCONFIRMED',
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
    workArrangement: match.workArrangement,
    workLocation: match.workLocation,
    archivalNotice: match.archivalNotice,
    eligibilityEvidence: match.eligibilityEvidence,
  };
}

/**
 * User eligibility constraints for server-side constraint matching.
 */
export interface UserEligibilityConstraints {
  requiresRemote?: boolean;
  nationality?: string; // e.g. 'Nigeria'
  requiresUndergraduate?: boolean;
  studyingIn?: string; // e.g. 'Nigeria'
  discipline?: string;
  startPeriod?: string; // e.g. 'January 2027'
}

export type ConstraintMatchStatus =
  | 'QUALIFYING_MATCH'
  | 'PARTIAL_MATCH'
  | 'NOT_MATCHING'
  | 'INSUFFICIENT_EVIDENCE';

export interface ConstraintEvaluation {
  status: ConstraintMatchStatus;
  isRemoteMatch: boolean | 'UNCONFIRMED' | 'NOT_APPLICABLE';
  isNationalityMatch: boolean | 'UNCONFIRMED' | 'NOT_APPLICABLE';
  isEducationMatch: boolean | 'UNCONFIRMED' | 'NOT_APPLICABLE';
  reasons: string[];
  disqualifyingReasons: string[];
}

/**
 * Evaluates an opportunity against user-specified constraints on the server side.
 * Grounded enforcement:
 * 1. If remote is required and the opportunity is onsite or hybrid -> NOT_MATCHING (disqualified)
 * 2. If remote is required and work arrangement is UNCONFIRMED -> cannot be QUALIFYING_MATCH
 * 3. If Nigerian student residing/studying in Nigeria is specified and role requires domestic work auth
 *    (e.g. US or India) without sponsorship -> NOT_MATCHING (disqualified)
 * 4. Missing eligibility evidence is strictly treated as UNCONFIRMED (never inferred from absence)
 * 5. International or global accessibility does NOT imply remote work
 */
export function classifyEligibilityMatch(
  opp: GateVerifiedOpportunity,
  constraints: UserEligibilityConstraints
): ConstraintEvaluation {
  const reasons: string[] = [];
  const disqualifyingReasons: string[] = [];

  let isRemoteMatch: boolean | 'UNCONFIRMED' | 'NOT_APPLICABLE' = 'NOT_APPLICABLE';
  let isNationalityMatch: boolean | 'UNCONFIRMED' | 'NOT_APPLICABLE' = 'NOT_APPLICABLE';
  let isEducationMatch: boolean | 'UNCONFIRMED' | 'NOT_APPLICABLE' = 'NOT_APPLICABLE';

  // 1. Remote constraint check
  if (constraints.requiresRemote) {
    if (opp.workArrangement === 'REMOTE') {
      isRemoteMatch = true;
      reasons.push('Confirmed fully remote work arrangement.');
    } else if (opp.workArrangement === 'ONSITE' || opp.workArrangement === 'HYBRID') {
      isRemoteMatch = false;
      const locText = opp.workLocation ? ` in ${opp.workLocation}` : '';
      disqualifyingReasons.push(
        `Requires in-person participation (${opp.workArrangement.toLowerCase()}${locText}), not remote.`
      );
    } else {
      isRemoteMatch = 'UNCONFIRMED';
      reasons.push('Remote vs in-person work arrangement is unconfirmed from primary source.');
    }
  }

  // 2. Nationality & Geographic studyingIn constraint check
  if (constraints.nationality || constraints.studyingIn) {
    const isNigerianReq = constraints.nationality === 'Nigeria' || constraints.studyingIn === 'Nigeria';

    if (isNigerianReq) {
      const workAuthSnippet = (opp.eligibilityEvidence?.workAuthSnippet || '').toLowerCase();
      const evidenceSnippet = (opp.evidenceSnippet || '').toLowerCase();
      const notesSnippet = (opp.eligibilityNotes || '').toLowerCase();
      const descSnippet = (opp.description || '').toLowerCase();
      const combined = `${workAuthSnippet} ${evidenceSnippet} ${notesSnippet} ${descSnippet}`;

      // Check domestic work authorization restrictions
      const hasLocalWorkAuthRestriction =
        /must be legally authorized to work in the united states|us citizens? only|no visa sponsorship|sponsorship is not available|authorized to work in india|must be authorized to work in/i.test(
          combined
        );

      if (opp.isNigerianUndergradEligible === false || hasLocalWorkAuthRestriction) {
        isNationalityMatch = false;
        disqualifyingReasons.push(
          'Requires domestic work authorization (e.g. US or India) without visa sponsorship; Nigerian students residing in Nigeria cannot apply.'
        );
      } else if (opp.isNigerianUndergradEligible === true) {
        isNationalityMatch = true;
        reasons.push('Confirmed eligible for international / Nigerian applicants.');
      } else {
        isNationalityMatch = 'UNCONFIRMED';
        reasons.push('Eligibility for Nigerian applicants studying in Nigeria is unconfirmed from primary source.');
      }
    }
  }

  // 3. Undergraduate degree level check
  if (constraints.requiresUndergraduate) {
    const hasBachelors = opp.degreeLevel.some(d =>
      /bachelor|undergraduate|all/i.test(d)
    );
    if (opp.degreeLevel.length > 0 && !hasBachelors) {
      isEducationMatch = false;
      disqualifyingReasons.push('Requires postgraduate degree (Master/PhD) or is not open to undergraduates.');
    } else if (hasBachelors) {
      isEducationMatch = true;
      reasons.push('Open to undergraduate students.');
    } else {
      isEducationMatch = 'UNCONFIRMED';
      reasons.push('Undergraduate eligibility unconfirmed on page.');
    }
  }

  // Determine overall status
  let status: ConstraintMatchStatus;
  if (disqualifyingReasons.length > 0) {
    status = 'NOT_MATCHING';
  } else {
    const checks = [
      constraints.requiresRemote ? isRemoteMatch : 'NOT_APPLICABLE',
      (constraints.nationality || constraints.studyingIn) ? isNationalityMatch : 'NOT_APPLICABLE',
      constraints.requiresUndergraduate ? isEducationMatch : 'NOT_APPLICABLE',
    ];

    const activeChecks = checks.filter(c => c !== 'NOT_APPLICABLE');
    if (activeChecks.length === 0) {
      status = 'QUALIFYING_MATCH';
    } else if (activeChecks.every(c => c === true)) {
      status = 'QUALIFYING_MATCH';
    } else if (activeChecks.some(c => c === 'UNCONFIRMED') && !activeChecks.includes(false)) {
      status = 'INSUFFICIENT_EVIDENCE';
    } else {
      status = 'PARTIAL_MATCH';
    }
  }

  return {
    status,
    isRemoteMatch,
    isNationalityMatch,
    isEducationMatch,
    reasons,
    disqualifyingReasons,
  };
}
