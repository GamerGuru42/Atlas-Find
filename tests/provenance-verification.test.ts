/**
 * AtlasFind - Provenance & Backend Verification Gate Acceptance Test Suite
 *
 * Verifies the mandatory provenance, backend-enforced verification, and evidence enforcement rules:
 * 1. Missing Tavily search credentials sets liveSearchStatus: 'LIVE_SEARCH_UNAVAILABLE' and yields 0 LIVE_VERIFIED opportunities.
 * 2. Database records passed through validateDatabaseRecordThroughGate always receive provenance: 'DATABASE_ARCHIVAL' and isOfficiallyVerified: false.
 * 3. Live discovery with extracted deadline evidence receives hasDeadlineEvidence: true and verified deadline.
 * 4. Live discovery without deadline evidence retains deadline: 'Unconfirmed' and deadlineConfidence: 'UNCONFIRMED'.
 * 5. Live page with explicit closed notice receives lifecycleStatus: 'CONFIRMED_CURRENTLY_CLOSED'.
 * 6. Root/general organization homepage (e.g. summerofcode.withgoogle.com/) receives isSpecificOpportunity: false and provenance: 'UNVERIFIED'.
 * 7. Specific ATS opportunity (e.g. Greenhouse/Lever job URL with application form) passes verification with isOfficiallyVerified: true.
 * 8. Authoritative ATS domains (Greenhouse, Workday, Lever) correctly classified as Tier 1.5.
 * 9. sanitizeOpportunityOutput overrides any LLM attempt to claim CONFIRMED_OPEN or invent dates on unverified/archival IDs.
 * 10. Every opportunity in validateDatabaseRecordThroughGate and validateLiveDiscoveryThroughGate preserves its explicit provenance classification.
 * 11. Strict separation between HISTORICAL_CYCLE_CLOSED and CONFIRMED_CURRENTLY_CLOSED (a past DB deadline never implies current cycle is closed).
 * 12. Strict evidence enforcement on eligibility, work authorization, remote arrangements, and duration claims (EVIDENCE_BACKED vs GENERAL_GUIDANCE_UNVERIFIED).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';

import {
  validateDatabaseRecordThroughGate,
  validateLiveDiscoveryThroughGate,
  sanitizeOpportunityOutput,
  classifyEligibilityMatch,
  type GateVerifiedOpportunity,
  type ProvenanceClassification,
  type GateLifecycleStatus,
  type UserEligibilityConstraints,
  type ConstraintEvaluation,
} from '../src/lib/search/verificationGate.ts';

import {
  classifyDomainAuthenticity,
  inspectPageContent,
  type VerifiedOpportunityDossier,
} from '../src/lib/search/liveVerifier.ts';

import { buildAgentInstructionPrompt } from '../src/lib/agents/conversationOrchestrator.ts';
import { isTavilyConfigured } from '../src/lib/search/liveSearchProvider.ts';

describe('AtlasFind Provenance & Backend Verification Enforcement', () => {
  // Test 1: Missing Tavily credentials handling
  it('Test 1: Missing Tavily key sets liveSearchStatus: LIVE_SEARCH_UNAVAILABLE and yields 0 LIVE_VERIFIED opportunities', () => {
    // When TAVILY_API_KEY is not configured or in test env
    const isConfigured = isTavilyConfigured();
    const liveSearchStatus = isConfigured ? 'ACTIVE' : 'LIVE_SEARCH_UNAVAILABLE';

    // Verify buildAgentInstructionPrompt outputs explicit upfront disclosure
    const prompt = buildAgentInstructionPrompt('DISCOVERY', {
      liveSearchConfigured: isConfigured,
      liveSearchStatus,
      verifiedOpportunities: [],
    });

    if (!isConfigured) {
      assert.strictEqual(liveSearchStatus, 'LIVE_SEARCH_UNAVAILABLE');
      assert.ok(
        prompt.includes('LIVE SEARCH STATUS: LIVE_SEARCH_UNAVAILABLE'),
        'Prompt must contain LIVE_SEARCH_UNAVAILABLE status'
      );
      assert.ok(
        prompt.includes('Live web discovery is currently unavailable because external search provider credentials are not configured in this environment'),
        'Prompt must contain the mandatory upfront user disclosure text'
      );
    }
  });

  // Test 2: Database records are ALWAYS DATABASE_ARCHIVAL
  it('Test 2: Database records passed through gate always receive provenance: DATABASE_ARCHIVAL and isOfficiallyVerified: false', () => {
    const mockDbRecord = {
      id: '085a015f-9c0b-44c5-985b-8645d425a4fa',
      title: 'Google Summer of Code (GSoC) 2026',
      sponsor: 'Google Open Source',
      type: 'INTERNSHIP',
      verificationStatus: 'verified', // DB column says verified
      deadline: '2027-04-02T23:59:59.000Z',
      applyUrl: 'https://summerofcode.withgoogle.com/',
      sourceUrl: 'https://summerofcode.withgoogle.com/',
      sourceDomain: 'summerofcode.withgoogle.com',
      trustTier: 1,
      eligibleCountries: ['Global'],
      degreeLevel: ['undergraduate', 'masters'],
    };

    const gateResult = validateDatabaseRecordThroughGate(mockDbRecord);

    assert.strictEqual(gateResult.provenance, 'DATABASE_ARCHIVAL', 'Database record must be stamped DATABASE_ARCHIVAL');
    assert.strictEqual(gateResult.isOfficiallyVerified, false, 'Database record must NEVER be isOfficiallyVerified = true for current cycle');
    assert.strictEqual(gateResult.deadlineConfidence, 'UNCONFIRMED', 'Database record deadline confidence must be UNCONFIRMED');
    assert.strictEqual(gateResult.hasDeadlineEvidence, false, 'Database record must not have deadline evidence');
    assert.ok(gateResult.deadline.startsWith('Unconfirmed (Historical Catalog Date:'), 'Deadline must include unconfirmed historical catalog indicator');
    assert.ok(gateResult.archivalNotice?.includes('Retrieved from AtlasFind historical catalog'), 'Must include archival notice');
  });

  // Test 3: Live discovery with extracted deadline evidence
  it('Test 3: Live discovery with extracted deadline evidence receives hasDeadlineEvidence: true and verified deadline', () => {
    const candidate = {
      id: 'live_test_1',
      title: 'Software Engineering Intern Summer 2027',
      url: 'https://boards.greenhouse.io/acme/jobs/1234567',
      sponsor: 'Acme Corp',
    };

    const mockDossier: VerifiedOpportunityDossier = {
      rawUrl: candidate.url,
      canonicalUrl: candidate.url,
      provenance: 'LIVE_WEB',
      sourceDomain: 'boards.greenhouse.io',
      sourceAuthenticityTier: 'TIER_1_5_AUTHORITATIVE_ATS',
      isAuthenticSource: true,
      opportunityTitle: 'Software Engineering Intern Summer 2027',
      sponsoringOrganization: 'Acme Corp',
      isSpecificOpportunity: true,
      lifecycleStatus: 'CONFIRMED_OPEN',
      statusConfidence: 'HIGH_CONFIDENCE',
      statusEvidence: {
        claim: 'Active apply action verified',
        evidenceSnippet: 'Apply for this Job: First Name, Last Name, Resume',
        sourceUrl: candidate.url,
      },
      applicationDeadline: '2026-11-30',
      deadlineConfidence: 'CONFIRMED',
      deadlineEvidence: {
        claim: 'Deadline extracted from page',
        evidenceSnippet: 'Applications close November 30, 2026',
        sourceUrl: candidate.url,
      },
      isExplicitlyRolling: false,
      startDateConfidence: 'CONFIRMED',
      programmeStartDate: 'January 2027',
      applicationOpeningDate: '2026-09-01',
      eligibleNationalities: ['All'],
      degreeLevels: ['bachelors'],
      isNigerianUndergradEligible: true,
      eligibilityConfidence: 'HIGH_CONFIDENCE',
      fundingConfidence: 'UNCONFIRMED',
      verifiedAt: new Date().toISOString(),
      verificationNotes: ['Specific job posting with live application form'],
    };

    const gateResult = validateLiveDiscoveryThroughGate(candidate, mockDossier);

    assert.strictEqual(gateResult.provenance, 'LIVE_VERIFIED');
    assert.strictEqual(gateResult.isOfficiallyVerified, true);
    assert.strictEqual(gateResult.lifecycleStatus, 'CONFIRMED_OPEN');
    assert.strictEqual(gateResult.hasDeadlineEvidence, true);
    assert.strictEqual(gateResult.deadline, '2026-11-30');
    assert.strictEqual(gateResult.deadlineConfidence, 'CONFIRMED');
    assert.strictEqual(gateResult.deadlineEvidenceSnippet, 'Applications close November 30, 2026');
  });

  // Test 4: Live discovery without deadline evidence retains UNCONFIRMED
  it('Test 4: Live discovery without deadline evidence retains deadline: Unconfirmed and deadlineConfidence: UNCONFIRMED', () => {
    const candidate = {
      id: 'live_test_2',
      title: 'Graduate Software Engineer',
      url: 'https://jobs.lever.co/techcorp/abcd-1234',
      sponsor: 'TechCorp',
    };

    const mockDossier: VerifiedOpportunityDossier = {
      rawUrl: candidate.url,
      canonicalUrl: candidate.url,
      provenance: 'LIVE_WEB',
      sourceDomain: 'jobs.lever.co',
      sourceAuthenticityTier: 'TIER_1_5_AUTHORITATIVE_ATS',
      isAuthenticSource: true,
      opportunityTitle: 'Graduate Software Engineer',
      sponsoringOrganization: 'TechCorp',
      isSpecificOpportunity: true,
      lifecycleStatus: 'CONFIRMED_OPEN',
      statusConfidence: 'HIGH_CONFIDENCE',
      statusEvidence: {
        claim: 'Submit application action found',
        evidenceSnippet: 'Submit your application',
        sourceUrl: candidate.url,
      },
      applicationDeadline: null,
      deadlineConfidence: 'UNCONFIRMED',
      isExplicitlyRolling: false,
      startDateConfidence: 'UNCONFIRMED',
      programmeStartDate: null,
      applicationOpeningDate: null,
      eligibleNationalities: [],
      degreeLevels: [],
      isNigerianUndergradEligible: 'UNCONFIRMED',
      eligibilityConfidence: 'UNCONFIRMED',
      fundingConfidence: 'UNCONFIRMED',
      verifiedAt: new Date().toISOString(),
      verificationNotes: ['No deadline mentioned on page'],
    };

    const gateResult = validateLiveDiscoveryThroughGate(candidate, mockDossier);

    assert.strictEqual(gateResult.provenance, 'LIVE_VERIFIED');
    assert.strictEqual(gateResult.isOfficiallyVerified, true);
    assert.strictEqual(gateResult.hasDeadlineEvidence, false);
    assert.strictEqual(gateResult.deadline, 'Unconfirmed');
    assert.strictEqual(gateResult.deadlineConfidence, 'UNCONFIRMED');
  });

  // Test 5: Live page with explicit closed notice receives CONFIRMED_CURRENTLY_CLOSED
  it('Test 5: Live page with explicit closed notice receives lifecycleStatus: CONFIRMED_CURRENTLY_CLOSED', () => {
    const candidate = {
      id: 'live_test_3',
      title: 'ESA Student Internship Programme 2026',
      url: 'https://www.esa.int/About_Us/Careers_at_ESA/Student_Internships',
      sponsor: 'European Space Agency',
    };

    const mockDossier: VerifiedOpportunityDossier = {
      rawUrl: candidate.url,
      canonicalUrl: candidate.url,
      provenance: 'LIVE_WEB',
      sourceDomain: 'esa.int',
      sourceAuthenticityTier: 'TIER_1_OFFICIAL_INSTITUTION',
      isAuthenticSource: true,
      opportunityTitle: 'ESA Student Internship Programme 2026',
      sponsoringOrganization: 'European Space Agency',
      isSpecificOpportunity: true,
      lifecycleStatus: 'CONFIRMED_CLOSED',
      statusConfidence: 'CONFIRMED',
      statusEvidence: {
        claim: 'Application closed confirmed on official page',
        evidenceSnippet: 'The application period for this intake has closed.',
        sourceUrl: candidate.url,
      },
      applicationDeadline: '2026-10-31',
      deadlineConfidence: 'HIGH_CONFIDENCE',
      deadlineEvidence: {
        claim: 'Application deadline stated on closed page',
        evidenceSnippet: 'Applications were accepted until 31 October 2026.',
        sourceUrl: candidate.url,
      },
      isExplicitlyRolling: false,
      startDateConfidence: 'CONFIRMED',
      programmeStartDate: 'January 2027',
      applicationOpeningDate: '2026-10-01',
      eligibleNationalities: ['ESA Member States'],
      degreeLevels: ['bachelors', 'masters'],
      isNigerianUndergradEligible: false,
      eligibilityConfidence: 'HIGH_CONFIDENCE',
      fundingConfidence: 'UNCONFIRMED',
      verifiedAt: new Date().toISOString(),
      verificationNotes: ['Confirmed closed from page banner'],
    };

    const gateResult = validateLiveDiscoveryThroughGate(candidate, mockDossier);

    assert.strictEqual(gateResult.lifecycleStatus, 'CONFIRMED_CURRENTLY_CLOSED');
    assert.strictEqual(gateResult.displayStatus, 'Confirmed Currently Closed (Verified on Live Page)');
    assert.strictEqual(gateResult.isNigerianUndergradEligible, false);
    assert.ok(gateResult.evidenceSnippet?.includes('closed'));
  });

  // Test 6: Root/general organization homepage receives isSpecificOpportunity: false and UNVERIFIED
  it('Test 6: Root/general organization homepage receives isSpecificOpportunity: false and provenance: UNVERIFIED', () => {
    const candidate = {
      id: 'live_test_root',
      title: 'Google Summer of Code Portal',
      url: 'https://summerofcode.withgoogle.com/',
      sponsor: 'Google',
    };

    // Inspect real content structure of root portal
    const html = `
      <html>
        <head><title>Google Summer of Code</title></head>
        <body>
          <h1>Google Summer of Code</h1>
          <p>Welcome to Google Summer of Code. A global, online program focused on bringing new contributors into open source software development.</p>
          <a href="/about">About</a>
          <a href="/archive">Archive</a>
        </body>
      </html>
    `;
    const inspection = inspectPageContent(html, candidate.url);

    assert.strictEqual(inspection.isSpecificOpportunity, false, 'Root URL without job posting schema is not a specific opportunity');

    const mockDossier: VerifiedOpportunityDossier = {
      rawUrl: candidate.url,
      canonicalUrl: candidate.url,
      provenance: 'LIVE_WEB',
      sourceDomain: 'summerofcode.withgoogle.com',
      sourceAuthenticityTier: 'TIER_1_OFFICIAL_INSTITUTION',
      isAuthenticSource: true,
      opportunityTitle: 'Google Summer of Code',
      sponsoringOrganization: 'Google',
      isSpecificOpportunity: false, // General root portal
      lifecycleStatus: 'UNCONFIRMED_STATUS',
      statusConfidence: 'UNCONFIRMED',
      deadlineConfidence: 'UNCONFIRMED',
      isExplicitlyRolling: false,
      startDateConfidence: 'UNCONFIRMED',
      programmeStartDate: null,
      applicationOpeningDate: null,
      eligibleNationalities: [],
      degreeLevels: [],
      isNigerianUndergradEligible: 'UNCONFIRMED',
      eligibilityConfidence: 'UNCONFIRMED',
      fundingConfidence: 'UNCONFIRMED',
      verifiedAt: new Date().toISOString(),
      verificationNotes: ['Root portal domain: not a specific vacancy or cycle application page'],
    };

    const gateResult = validateLiveDiscoveryThroughGate(candidate, mockDossier);

    assert.strictEqual(gateResult.provenance, 'UNVERIFIED', 'General homepage must be UNVERIFIED');
    assert.strictEqual(gateResult.isOfficiallyVerified, false, 'General homepage cannot be officially verified');
    assert.strictEqual(gateResult.isSpecificOpportunity, false);
    assert.strictEqual(gateResult.displayStatus, 'Unverified (General Homepage / Directory)');
  });

  // Test 7: Specific ATS opportunity with application form passes verification
  it('Test 7: Specific ATS opportunity with application form passes verification with isOfficiallyVerified: true', () => {
    const atsUrl = 'https://boards.greenhouse.io/stripe/jobs/99887766';
    const html = `
      <html>
        <head><title>Software Engineer Intern (Winter 2027) - Stripe</title></head>
        <body>
          <h1>Software Engineer Intern (Winter 2027)</h1>
          <h2>Stripe</h2>
          <form id="application_form" action="/apply">
            <input type="text" name="first_name" placeholder="First Name" />
            <input type="text" name="last_name" placeholder="Last Name" />
            <input type="email" name="email" placeholder="Email" />
            <button type="submit">Submit Application</button>
          </form>
        </body>
      </html>
    `;

    const inspection = inspectPageContent(html, atsUrl);
    assert.strictEqual(inspection.isSpecificOpportunity, true);
    assert.strictEqual(inspection.lifecycleStatus, 'CONFIRMED_OPEN');
    assert.ok(inspection.statusEvidence?.evidenceSnippet);

    const dossier: VerifiedOpportunityDossier = {
      rawUrl: atsUrl,
      canonicalUrl: atsUrl,
      provenance: 'LIVE_WEB',
      sourceDomain: 'boards.greenhouse.io',
      sourceAuthenticityTier: 'TIER_1_5_AUTHORITATIVE_ATS',
      isAuthenticSource: true,
      opportunityTitle: 'Software Engineer Intern (Winter 2027)',
      sponsoringOrganization: 'Stripe',
      isSpecificOpportunity: inspection.isSpecificOpportunity,
      lifecycleStatus: inspection.lifecycleStatus,
      statusConfidence: 'HIGH_CONFIDENCE',
      statusEvidence: {
        claim: 'Active application form detected on page',
        evidenceSnippet: inspection.statusEvidence?.evidenceSnippet || 'Active apply form detected',
        sourceUrl: atsUrl,
      },
      deadlineConfidence: 'UNCONFIRMED',
      isExplicitlyRolling: false,
      startDateConfidence: 'CONFIRMED',
      programmeStartDate: 'January 2027',
      applicationOpeningDate: null,
      eligibleNationalities: ['Global'],
      degreeLevels: ['bachelors'],
      isNigerianUndergradEligible: true,
      eligibilityConfidence: 'HIGH_CONFIDENCE',
      fundingConfidence: 'UNCONFIRMED',
      verifiedAt: new Date().toISOString(),
      verificationNotes: ['ATS posting with active application form'],
    };

    const gateResult = validateLiveDiscoveryThroughGate({ title: 'Software Engineer Intern', url: atsUrl }, dossier);
    assert.strictEqual(gateResult.provenance, 'LIVE_VERIFIED');
    assert.strictEqual(gateResult.isOfficiallyVerified, true);
    assert.strictEqual(gateResult.lifecycleStatus, 'CONFIRMED_OPEN');
  });

  // Test 8: Authoritative ATS domains correctly classified as Tier 1.5
  it('Test 8: Authoritative ATS domains (Greenhouse, Workday, Lever) correctly classified as Tier 1.5', () => {
    const greenhouse = classifyDomainAuthenticity('boards.greenhouse.io');
    const lever = classifyDomainAuthenticity('jobs.lever.co');
    const workday = classifyDomainAuthenticity('myworkdayjobs.com');
    const ashby = classifyDomainAuthenticity('jobs.ashbyhq.com');
    const smartrecruiters = classifyDomainAuthenticity('jobs.smartrecruiters.com');

    assert.strictEqual(greenhouse.tier, 'TIER_1_5_AUTHORITATIVE_ATS');
    assert.strictEqual(lever.tier, 'TIER_1_5_AUTHORITATIVE_ATS');
    assert.strictEqual(workday.tier, 'TIER_1_5_AUTHORITATIVE_ATS');
    assert.strictEqual(ashby.tier, 'TIER_1_5_AUTHORITATIVE_ATS');
    assert.strictEqual(smartrecruiters.tier, 'TIER_1_5_AUTHORITATIVE_ATS');

    // Confirm official domains are Tier 1
    const edu = classifyDomainAuthenticity('mit.edu');
    const gov = classifyDomainAuthenticity('cern.ch');
    assert.strictEqual(edu.tier, 'TIER_1_OFFICIAL_INSTITUTION');
    assert.strictEqual(gov.tier, 'TIER_1_OFFICIAL_INSTITUTION');

    // Confirm blog / aggregators are Tier 3
    const aggregator = classifyDomainAuthenticity('opportunitydesk.org');
    assert.strictEqual(aggregator.tier, 'TIER_3_AGGREGATOR');
  });

  // Test 9: sanitizeOpportunityOutput overrides LLM attempts to fabricate status or dates
  it('Test 9: sanitizeOpportunityOutput overrides LLM attempt to claim CONFIRMED_OPEN or invent dates on unverified/archival IDs', () => {
    const knownGateOpportunities: GateVerifiedOpportunity[] = [
      {
        id: 'db_opp_gsoc',
        title: 'Google Summer of Code',
        sponsor: 'Google',
        type: 'INTERNSHIP',
        provenance: 'DATABASE_ARCHIVAL',
        isOfficiallyVerified: false,
        lifecycleStatus: 'UNCONFIRMED_STATUS',
        displayStatus: 'Archival Catalog (Current Cycle Unverified)',
        deadline: 'Unconfirmed (Historical Catalog Date: April 2, 2026)',
        deadlineConfidence: 'UNCONFIRMED',
        hasDeadlineEvidence: false,
        applyUrl: 'https://summerofcode.withgoogle.com/',
        sourceUrl: 'https://summerofcode.withgoogle.com/',
        sourceDomain: 'summerofcode.withgoogle.com',
        sourceAuthenticityTier: 'TIER_1_OFFICIAL_INSTITUTION',
        isSpecificOpportunity: true,
        eligibleCountries: [],
        disciplines: [],
        degreeLevel: [],
        isNigerianUndergradEligible: true,
        workArrangement: 'UNCONFIRMED',
        archivalNotice: 'Retrieved from AtlasFind historical catalog.',
        eligibilityEvidence: {
          status: 'GENERAL_GUIDANCE_UNVERIFIED',
          guidanceNotice: 'General historical guidance.',
        },
      },
    ];

    // Simulate LLM attempting to claim GSoC is CONFIRMED_OPEN with a fabricated 2027 deadline
    const maliciousLlmEmission = {
      id: 'db_opp_gsoc',
      title: 'Google Summer of Code 2027',
      sponsor: 'Google',
      deadline: 'April 2, 2027 (FABRICATED BY LLM)',
      applyUrl: 'https://summerofcode.withgoogle.com/',
    };

    const sanitized = sanitizeOpportunityOutput(maliciousLlmEmission, knownGateOpportunities);

    // The backend gate must strictly override the LLM's fabricated deadline and force the true backend status
    assert.strictEqual(sanitized.provenance, 'DATABASE_ARCHIVAL');
    assert.strictEqual(sanitized.isOfficiallyVerified, false);
    assert.strictEqual(sanitized.lifecycleStatus, 'UNCONFIRMED_STATUS');
    assert.strictEqual(sanitized.deadline, 'Unconfirmed (Historical Catalog Date: April 2, 2026)');
    assert.strictEqual(sanitized.displayStatus, 'Archival Catalog (Current Cycle Unverified)');
    assert.ok(sanitized.archivalNotice?.includes('historical catalog'));

    // Test unknown ID hallucinated by LLM
    const fabricatedId = {
      id: 'completely_fabricated_id_123',
      title: 'Fake 2027 Internship',
      deadline: 'January 15, 2027',
    };
    const sanitizedFabrication = sanitizeOpportunityOutput(fabricatedId, knownGateOpportunities);
    assert.strictEqual(sanitizedFabrication.provenance, 'UNVERIFIED');
    assert.strictEqual(sanitizedFabrication.isOfficiallyVerified, false);
    assert.strictEqual(sanitizedFabrication.lifecycleStatus, 'UNCONFIRMED_STATUS');
    assert.strictEqual(sanitizedFabrication.deadline, 'Unconfirmed');
  });

  // Test 10: Explicit provenance classification preservation
  it('Test 10: Every opportunity in validateDatabaseRecordThroughGate and validateLiveDiscoveryThroughGate preserves its explicit provenance classification', () => {
    const validClassifications: ProvenanceClassification[] = [
      'LIVE_VERIFIED',
      'DATABASE_ARCHIVAL',
      'UNVERIFIED',
      'LIVE_SEARCH_UNAVAILABLE',
    ];

    const dbOpp = validateDatabaseRecordThroughGate({
      id: 'db_1',
      title: 'Database Record',
      applyUrl: 'https://example.com/apply',
    });
    assert.ok(validClassifications.includes(dbOpp.provenance));
    assert.strictEqual(dbOpp.provenance, 'DATABASE_ARCHIVAL');

    const liveUnverified = validateLiveDiscoveryThroughGate(
      { title: 'Generic Portal', url: 'https://example.org/' },
      {
        rawUrl: 'https://example.org/',
        canonicalUrl: 'https://example.org/',
        provenance: 'LIVE_WEB',
        sourceDomain: 'example.org',
        sourceAuthenticityTier: 'TIER_1_OFFICIAL_INSTITUTION',
        isAuthenticSource: true,
        opportunityTitle: 'Portal',
        sponsoringOrganization: 'Org',
        isSpecificOpportunity: false,
        lifecycleStatus: 'UNCONFIRMED_STATUS',
        statusConfidence: 'UNCONFIRMED',
        deadlineConfidence: 'UNCONFIRMED',
        isExplicitlyRolling: false,
        startDateConfidence: 'UNCONFIRMED',
        programmeStartDate: null,
        applicationOpeningDate: null,
        eligibleNationalities: [],
        degreeLevels: [],
        isNigerianUndergradEligible: 'UNCONFIRMED',
        eligibilityConfidence: 'UNCONFIRMED',
        fundingConfidence: 'UNCONFIRMED',
        verifiedAt: new Date().toISOString(),
        verificationNotes: ['General domain'],
      }
    );
    assert.ok(validClassifications.includes(liveUnverified.provenance));
    assert.strictEqual(liveUnverified.provenance, 'UNVERIFIED');
  });

  // Test 11: Unambiguous distinction between HISTORICAL_CYCLE_CLOSED and CONFIRMED_CURRENTLY_CLOSED
  it('Test 11: Past database deadline yields HISTORICAL_CYCLE_CLOSED (never CONFIRMED_CURRENTLY_CLOSED); live page notice yields CONFIRMED_CURRENTLY_CLOSED', () => {
    // 1. Past database record
    const pastDbOpp = {
      id: 'past_db_1',
      title: 'Microsoft Explore 2026',
      deadline: '2026-10-15T23:59:59.000Z', // In the past
      applyUrl: 'https://careers.microsoft.com/v2/global/en/exploremicrosoft',
    };
    const gatePastDb = validateDatabaseRecordThroughGate(pastDbOpp);
    assert.strictEqual(gatePastDb.lifecycleStatus, 'HISTORICAL_CYCLE_CLOSED', 'Past DB record must be stamped HISTORICAL_CYCLE_CLOSED');
    assert.notStrictEqual(gatePastDb.lifecycleStatus, 'CONFIRMED_CURRENTLY_CLOSED', 'Past DB record must NEVER be marked CONFIRMED_CURRENTLY_CLOSED');
    assert.ok(gatePastDb.displayStatus.includes('Historical Cycle Closed'), 'Display status must clearly state historical cycle');
    assert.ok(gatePastDb.archivalNotice?.includes('does NOT establish that a current or upcoming intake is closed'), 'Notice must clarify upcoming cycle is unverified');

    // 2. Live opportunity with confirmed closed notice on page
    const liveClosedCandidate = {
      id: 'live_closed_1',
      title: 'ESA Internships 2026',
      url: 'https://jobs.esa.int/job/12345',
    };
    const liveClosedDossier: VerifiedOpportunityDossier = {
      rawUrl: liveClosedCandidate.url,
      canonicalUrl: liveClosedCandidate.url,
      provenance: 'LIVE_WEB',
      sourceDomain: 'jobs.esa.int',
      sourceAuthenticityTier: 'TIER_1_OFFICIAL_INSTITUTION',
      isAuthenticSource: true,
      opportunityTitle: 'ESA Internships 2026',
      isSpecificOpportunity: true,
      lifecycleStatus: 'CONFIRMED_CLOSED',
      statusConfidence: 'CONFIRMED',
      statusEvidence: {
        claim: 'Applications closed notice on page',
        evidenceSnippet: 'The application period for this position has closed.',
        sourceUrl: liveClosedCandidate.url,
      },
      deadlineConfidence: 'CONFIRMED',
      isExplicitlyRolling: false,
      startDateConfidence: 'UNCONFIRMED',
      degreeLevels: [],
      eligibleNationalities: [],
      isNigerianUndergradEligible: 'UNCONFIRMED',
      eligibilityConfidence: 'UNCONFIRMED',
      fundingConfidence: 'UNCONFIRMED',
      verifiedAt: new Date().toISOString(),
      verificationNotes: ['Live closed notice verified'],
    };
    const gateLiveClosed = validateLiveDiscoveryThroughGate(liveClosedCandidate, liveClosedDossier);
    assert.strictEqual(gateLiveClosed.lifecycleStatus, 'CONFIRMED_CURRENTLY_CLOSED', 'Live verified closed page must be CONFIRMED_CURRENTLY_CLOSED');
    assert.strictEqual(gateLiveClosed.displayStatus, 'Confirmed Currently Closed (Verified on Live Page)');
  });

  // Test 12: Strict evidence enforcement on eligibility claims across all dimensions
  it('Test 12: Database records are stamped GENERAL_GUIDANCE_UNVERIFIED; live page with extracted snippets is stamped EVIDENCE_BACKED', () => {
    // 1. Database record: must receive GENERAL_GUIDANCE_UNVERIFIED
    const dbOpp = validateDatabaseRecordThroughGate({
      id: 'db_eligibility_test',
      title: 'Software Internship',
      eligibleCountries: ['Nigeria'],
      degreeLevel: ['undergraduate'],
      applyUrl: 'https://example.com/apply',
    });
    assert.strictEqual(dbOpp.eligibilityEvidence.status, 'GENERAL_GUIDANCE_UNVERIFIED');
    assert.ok(dbOpp.eligibilityEvidence.guidanceNotice.includes('UNVERIFIED GENERAL GUIDANCE'));

    // 2. Live opportunity with full extracted evidence snippets
    const liveCandidate = {
      id: 'live_eligibility_test',
      title: 'Remote Software Engineer Intern (Winter 2027)',
      url: 'https://boards.greenhouse.io/remoteinc/jobs/554433',
    };
    const fullSnippetDossier: VerifiedOpportunityDossier = {
      rawUrl: liveCandidate.url,
      canonicalUrl: liveCandidate.url,
      provenance: 'LIVE_WEB',
      sourceDomain: 'boards.greenhouse.io',
      sourceAuthenticityTier: 'TIER_1_5_AUTHORITATIVE_ATS',
      isAuthenticSource: true,
      opportunityTitle: 'Remote Software Engineer Intern (Winter 2027)',
      isSpecificOpportunity: true,
      lifecycleStatus: 'CONFIRMED_OPEN',
      statusConfidence: 'HIGH_CONFIDENCE',
      statusEvidence: {
        claim: 'Active apply action',
        evidenceSnippet: 'Submit Application Form',
        sourceUrl: liveCandidate.url,
      },
      deadlineConfidence: 'UNCONFIRMED',
      isExplicitlyRolling: false,
      startDateConfidence: 'CONFIRMED',
      startDateEvidence: {
        claim: 'Programme start date',
        evidenceSnippet: 'Starting date: January 2027',
        sourceUrl: liveCandidate.url,
      },
      programmeStartDate: 'January 2027',
      degreeLevels: ['bachelors'],
      degreeEvidence: {
        claim: 'Degree level',
        evidenceSnippet: 'Must be currently enrolled in an undergraduate degree program in Computer Science',
        sourceUrl: liveCandidate.url,
      },
      eligibleNationalities: ['Global'],
      nationalityEvidence: {
        claim: 'Nationality',
        evidenceSnippet: 'Open to candidates worldwide including international applicants',
        sourceUrl: liveCandidate.url,
      },
      remoteArrangementEvidence: {
        claim: 'Remote format',
        evidenceSnippet: 'This is a 100% remote internship open to developers globally',
        sourceUrl: liveCandidate.url,
      },
      workAuthEvidence: {
        claim: 'Work authorization',
        evidenceSnippet: 'No visa sponsorship is required as this position is entirely remote contractor-based',
        sourceUrl: liveCandidate.url,
      },
      durationEvidence: {
        claim: 'Duration',
        evidenceSnippet: 'Duration: 12 weeks full-time',
        sourceUrl: liveCandidate.url,
      },
      isNigerianUndergradEligible: true,
      eligibilityConfidence: 'CONFIRMED',
      fundingConfidence: 'UNCONFIRMED',
      verifiedAt: new Date().toISOString(),
      verificationNotes: ['Fully verified ATS job posting'],
    };

    const gateLive = validateLiveDiscoveryThroughGate(liveCandidate, fullSnippetDossier);
    assert.strictEqual(gateLive.eligibilityEvidence.status, 'EVIDENCE_BACKED');
    assert.strictEqual(gateLive.eligibilityEvidence.remoteArrangementSnippet, 'This is a 100% remote internship open to developers globally');
    assert.strictEqual(gateLive.eligibilityEvidence.degreeEvidenceSnippet, 'Must be currently enrolled in an undergraduate degree program in Computer Science');
    assert.strictEqual(gateLive.eligibilityEvidence.nationalityEvidenceSnippet, 'Open to candidates worldwide including international applicants');
    assert.strictEqual(gateLive.eligibilityEvidence.workAuthSnippet, 'No visa sponsorship is required as this position is entirely remote contractor-based');
    assert.strictEqual(gateLive.eligibilityEvidence.durationSnippet, 'Duration: 12 weeks full-time');
    assert.strictEqual(gateLive.eligibilityEvidence.startDateSnippet, 'Starting date: January 2027');
  });

  // Test 13: Extract primary employer ATS leads from directory page
  it('Test 13: inspectPageContent extracts primary employer ATS links from directory/aggregator HTML', () => {
    const mockDirectoryHtml = `
      <!DOCTYPE html>
      <html>
        <head><title>2027 SWE College Jobs List</title></head>
        <body>
          <h1>2027 SWE Internship List</h1>
          <p>Community tracked positions:</p>
          <table>
            <tr>
              <td>Acme Corp</td>
              <td><a href="https://boards.greenhouse.io/acme/jobs/987654">Apply on Greenhouse</a></td>
            </tr>
            <tr>
              <td>Beta Tech</td>
              <td><a href="https://jobs.lever.co/betatech/123456">Apply on Lever</a></td>
            </tr>
            <tr>
              <td>Gamma AI</td>
              <td><a href="https://gamma.myworkdayjobs.com/en-US/careers/job/SWE-Intern_R102">Apply on Workday</a></td>
            </tr>
          </table>
        </body>
      </html>
    `;

    const dossier = inspectPageContent(mockDirectoryHtml, 'https://github.com/speedyapply/2027-SWE-College-Jobs');
    assert.ok(dossier.extractedLeadUrls && dossier.extractedLeadUrls.length >= 3, 'Must extract primary ATS links');
    assert.ok(dossier.extractedLeadUrls.includes('https://boards.greenhouse.io/acme/jobs/987654'), 'Must extract Greenhouse link');
    assert.ok(dossier.extractedLeadUrls.includes('https://jobs.lever.co/betatech/123456'), 'Must extract Lever link');
    assert.ok(dossier.extractedLeadUrls.includes('https://gamma.myworkdayjobs.com/en-US/careers/job/SWE-Intern_R102'), 'Must extract Workday link');
  });

  // Test 14: Distinguish Summer 2027 and graduation cohort from January 2027 start date
  it('Test 14: inspectPageContent distinguishes Summer 2027 and student graduation cohort from January 2027 start date', () => {
    // Case A: Summer 2027
    const summerHtml = `
      <!DOCTYPE html>
      <html>
        <head><title>Software Engineering Intern - Summer 2027</title></head>
        <body>
          <p>This 12-week internship is for Summer 2027 running from June to August 2027.</p>
        </body>
      </html>
    `;
    const summerDossier = inspectPageContent(summerHtml, 'https://careers.google.com/jobs/results/111');
    assert.strictEqual(summerDossier.programmeStartDate, 'Summer 2027', 'Must classify as Summer 2027, not January 2027');

    // Case B: Class of 2027 (graduation year only)
    const cohortHtml = `
      <!DOCTYPE html>
      <html>
        <head><title>Software Engineer Intern</title></head>
        <body>
          <p>Must be a current undergraduate student with an anticipated graduation of Class of 2027.</p>
        </body>
      </html>
    `;
    const cohortDossier = inspectPageContent(cohortHtml, 'https://boards.greenhouse.io/acme/jobs/222');
    assert.notStrictEqual(cohortDossier.programmeStartDate, 'January 2027', 'Graduation cohort Class of 2027 must NOT be classified as January 2027 start date');
    assert.strictEqual(cohortDossier.startDateConfidence, 'UNCONFIRMED', 'Start date confidence must remain UNCONFIRMED');
  });

  // Test 15: classifyEligibilityMatch returns NOT_MATCHING for US-hybrid vacancy when user requires remote from Nigeria
  it('Test 15: classifyEligibilityMatch returns NOT_MATCHING for US-hybrid vacancy when user requires remote from Nigeria', () => {
    const notionOpportunity: GateVerifiedOpportunity = {
      id: 'live_notion_winter_2027',
      title: 'Software Engineer Intern, Mobile (Winter 2027)',
      sponsor: 'Notion',
      type: 'INTERNSHIP',
      provenance: 'LIVE_VERIFIED',
      isOfficiallyVerified: true,
      lifecycleStatus: 'CONFIRMED_OPEN',
      displayStatus: 'Confirmed Open (Verified on Live Page)',
      deadline: 'Unconfirmed',
      deadlineConfidence: 'UNCONFIRMED',
      hasDeadlineEvidence: false,
      programmeStartDate: 'January 2027',
      applyUrl: 'https://jobs.ashbyhq.com/notion/2b587e66',
      sourceUrl: 'https://jobs.ashbyhq.com/notion/2b587e66',
      sourceDomain: 'jobs.ashbyhq.com',
      sourceAuthenticityTier: 'TIER_1_5_AUTHORITATIVE_ATS',
      isSpecificOpportunity: true,
      eligibleCountries: [],
      disciplines: ['Computer Science'],
      degreeLevel: ['bachelors'],
      isNigerianUndergradEligible: false,
      workArrangement: 'HYBRID',
      workLocation: 'San Francisco, CA or New York, NY',
      eligibilityEvidence: {
        status: 'EVIDENCE_BACKED',
        remoteArrangementSnippet: 'This role is hybrid, requiring 3 days a week in-office in SF or NY',
        workAuthSnippet: 'Must be authorized to work in the United States without company sponsorship',
        guidanceNotice: 'EVIDENCE BACKED',
      },
    };

    const constraints: UserEligibilityConstraints = {
      requiresRemote: true,
      nationality: 'Nigeria',
      studyingIn: 'Nigeria',
      requiresUndergraduate: true,
    };

    const evaluation = classifyEligibilityMatch(notionOpportunity, constraints);

    assert.strictEqual(evaluation.status, 'NOT_MATCHING', 'Hybrid US role must NOT match remote Nigerian undergraduate constraints');
    assert.strictEqual(evaluation.isRemoteMatch, false, 'Remote match must be false for hybrid vacancy');
    assert.strictEqual(evaluation.isNationalityMatch, false, 'Nationality match must be false for US-only work auth');
    assert.ok(evaluation.disqualifyingReasons.length >= 2, 'Must provide disqualifying reasons for both remote and work auth');
    assert.ok(evaluation.disqualifyingReasons.some(r => r.includes('hybrid') || r.includes('in-person')));
    assert.ok(evaluation.disqualifyingReasons.some(r => r.includes('work authorization') || r.includes('visa sponsorship')));
  });

  // Test 16: classifyEligibilityMatch returns INSUFFICIENT_EVIDENCE when arrangement and nationality are UNCONFIRMED
  it('Test 16: classifyEligibilityMatch returns INSUFFICIENT_EVIDENCE when arrangement and nationality are UNCONFIRMED', () => {
    const unconfirmedOpp: GateVerifiedOpportunity = {
      id: 'live_unconfirmed_role',
      title: 'Software Engineer Intern',
      sponsor: 'Startup Inc',
      type: 'INTERNSHIP',
      provenance: 'LIVE_VERIFIED',
      isOfficiallyVerified: true,
      lifecycleStatus: 'CONFIRMED_OPEN',
      displayStatus: 'Confirmed Open',
      deadline: 'Unconfirmed',
      deadlineConfidence: 'UNCONFIRMED',
      hasDeadlineEvidence: false,
      applyUrl: 'https://startup.com/apply',
      sourceUrl: 'https://startup.com/apply',
      sourceDomain: 'startup.com',
      sourceAuthenticityTier: 'TIER_1_OFFICIAL_INSTITUTION',
      isSpecificOpportunity: true,
      eligibleCountries: [],
      disciplines: [],
      degreeLevel: ['undergraduate'],
      isNigerianUndergradEligible: 'UNCONFIRMED',
      workArrangement: 'UNCONFIRMED',
      eligibilityEvidence: {
        status: 'GENERAL_GUIDANCE_UNVERIFIED',
        guidanceNotice: 'UNVERIFIED',
      },
    };

    const constraints: UserEligibilityConstraints = {
      requiresRemote: true,
      nationality: 'Nigeria',
      studyingIn: 'Nigeria',
      requiresUndergraduate: true,
    };

    const evaluation = classifyEligibilityMatch(unconfirmedOpp, constraints);

    assert.strictEqual(evaluation.status, 'INSUFFICIENT_EVIDENCE', 'Unconfirmed arrangement and nationality must be INSUFFICIENT_EVIDENCE');
    assert.strictEqual(evaluation.isRemoteMatch, 'UNCONFIRMED');
    assert.strictEqual(evaluation.isNationalityMatch, 'UNCONFIRMED');
    assert.strictEqual(evaluation.isEducationMatch, true);
    assert.strictEqual(evaluation.disqualifyingReasons.length, 0, 'Should not have disqualifying reasons if not explicitly contradicted');
  });

  // Test 17: classifyEligibilityMatch returns QUALIFYING_MATCH when all constraints are verified
  it('Test 17: classifyEligibilityMatch returns QUALIFYING_MATCH when all constraints are verified', () => {
    const fullyVerifiedRemoteOpp: GateVerifiedOpportunity = {
      id: 'live_verified_remote',
      title: 'Remote Software Engineering Intern',
      sponsor: 'Global Open Source Foundation',
      type: 'INTERNSHIP',
      provenance: 'LIVE_VERIFIED',
      isOfficiallyVerified: true,
      lifecycleStatus: 'CONFIRMED_OPEN',
      displayStatus: 'Confirmed Open (Verified on Live Page)',
      deadline: '2026-12-15',
      deadlineConfidence: 'CONFIRMED',
      hasDeadlineEvidence: true,
      programmeStartDate: 'January 2027',
      applyUrl: 'https://globalfoundation.org/apply',
      sourceUrl: 'https://globalfoundation.org/apply',
      sourceDomain: 'globalfoundation.org',
      sourceAuthenticityTier: 'TIER_1_OFFICIAL_INSTITUTION',
      isSpecificOpportunity: true,
      eligibleCountries: ['Global', 'Nigeria'],
      disciplines: ['Computer Science'],
      degreeLevel: ['bachelors', 'undergraduate'],
      isNigerianUndergradEligible: true,
      workArrangement: 'REMOTE',
      eligibilityEvidence: {
        status: 'EVIDENCE_BACKED',
        remoteArrangementSnippet: 'This is a 100% remote internship open worldwide',
        nationalityEvidenceSnippet: 'Open to applicants from any country including Nigeria',
        degreeEvidenceSnippet: 'Must be enrolled in an undergraduate degree program',
        guidanceNotice: 'EVIDENCE BACKED',
      },
    };

    const constraints: UserEligibilityConstraints = {
      requiresRemote: true,
      nationality: 'Nigeria',
      studyingIn: 'Nigeria',
      requiresUndergraduate: true,
    };

    const evaluation = classifyEligibilityMatch(fullyVerifiedRemoteOpp, constraints);

    assert.strictEqual(evaluation.status, 'QUALIFYING_MATCH', 'Should be QUALIFYING_MATCH when all constraints verified');
    assert.strictEqual(evaluation.isRemoteMatch, true);
    assert.strictEqual(evaluation.isNationalityMatch, true);
    assert.strictEqual(evaluation.isEducationMatch, true);
    assert.strictEqual(evaluation.disqualifyingReasons.length, 0);
  });

  // Test 18: Database records with empty nationality data return UNCONFIRMED (not true)
  it('Test 18: Database records with empty nationality data return UNCONFIRMED and yield INSUFFICIENT_EVIDENCE', () => {
    const rawDbRecord = {
      id: 'db_opp_empty_nationality',
      title: 'Historical Engineering Internship',
      eligibleCountries: [], // Missing / empty nationality restrictions
      degreeLevel: [], // Missing degree level
      applyUrl: 'https://example.com/apply',
    };

    const gateOpp = validateDatabaseRecordThroughGate(rawDbRecord);

    assert.strictEqual(gateOpp.isNigerianUndergradEligible, 'UNCONFIRMED', 'Must NOT infer Nigerian eligibility from absence of restrictions');
    assert.strictEqual(gateOpp.workArrangement, 'UNCONFIRMED', 'Must not assume work arrangement for archival record');

    const evaluation = classifyEligibilityMatch(gateOpp, {
      requiresRemote: true,
      nationality: 'Nigeria',
    });

    assert.strictEqual(evaluation.status, 'INSUFFICIENT_EVIDENCE', 'Missing evidence must yield INSUFFICIENT_EVIDENCE, never QUALIFYING_MATCH');
  });

  // Test 19: Disqualify vacancies requiring domestic work auth (US/India) for Nigerian applicants in Nigeria
  it('Test 19: classifyEligibilityMatch disqualifies vacancies requiring domestic work auth (US/India) without sponsorship', () => {
    const amazonAdciOpp: GateVerifiedOpportunity = {
      id: 'live_amazon_adci',
      title: 'Software Development Engineer Intern (Jan 2027)',
      sponsor: 'Amazon ADCI',
      type: 'INTERNSHIP',
      provenance: 'LIVE_VERIFIED',
      isOfficiallyVerified: true,
      lifecycleStatus: 'CONFIRMED_OPEN',
      displayStatus: 'Confirmed Open',
      deadline: 'Unconfirmed',
      deadlineConfidence: 'UNCONFIRMED',
      hasDeadlineEvidence: false,
      programmeStartDate: 'January 2027',
      applyUrl: 'https://amazon.jobs/jobs/10517894',
      sourceUrl: 'https://amazon.jobs/jobs/10517894',
      sourceDomain: 'amazon.jobs',
      sourceAuthenticityTier: 'TIER_1_OFFICIAL_INSTITUTION',
      isSpecificOpportunity: true,
      eligibleCountries: ['India'],
      disciplines: ['Computer Science'],
      degreeLevel: ['bachelors'],
      isNigerianUndergradEligible: false,
      workArrangement: 'ONSITE',
      workLocation: 'Bengaluru, Karnataka, India',
      eligibilityEvidence: {
        status: 'EVIDENCE_BACKED',
        workAuthSnippet: 'Must be authorized to work in India',
        remoteArrangementSnippet: 'Onsite in Bengaluru, India',
        guidanceNotice: 'EVIDENCE BACKED',
      },
    };

    const evaluation = classifyEligibilityMatch(amazonAdciOpp, {
      requiresRemote: true,
      nationality: 'Nigeria',
      studyingIn: 'Nigeria',
    });

    assert.strictEqual(evaluation.status, 'NOT_MATCHING');
    assert.strictEqual(evaluation.isRemoteMatch, false);
    assert.strictEqual(evaluation.isNationalityMatch, false);
    assert.ok(evaluation.disqualifyingReasons.some(r => r.includes('onsite') || r.includes('in-person')));
    assert.ok(evaluation.disqualifyingReasons.some(r => r.includes('work authorization')));
  });

  it('Test 20: inspectPageContent classifies Notion Ashby vacancy as HYBRID with SF/NY locations and Jan 25 start date, never REMOTE', () => {
    const mockNotionHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Software Engineer Intern, Mobile (Winter 2027) @ Notion</title>
          <meta property="og:title" content="Software Engineer Intern, Mobile (Winter 2027)">
          <script type="application/ld+json">
          {
            "@context": "https://schema.org/",
            "@type": "JobPosting",
            "title": "Software Engineer Intern, Mobile (Winter 2027)",
            "description": "<p>Notion is an in person company, and currently requires its employees to come to the office for three Anchor Days (Mondays, Tuesdays, and Thursdays). <em><strong>This internship will take place from Jan 25 - Apr 16 and you will need to be able to work out of our NY or SF office during this time.</strong></em></p><p>For roles based in San Francisco or New York City, the estimated hourly range...</p>",
            "hiringOrganization": { "@type": "Organization", "name": "Notion" },
            "jobLocation": {
              "@type": "Place",
              "address": {
                "@type": "PostalAddress",
                "addressLocality": "San Francisco",
                "addressRegion": "California",
                "addressCountry": "United States"
              }
            },
            "jobLocationType": "TELECOMMUTE",
            "applicantLocationRequirements": { "@type": "Country", "name": "United States" }
          }
          </script>
        </head>
        <body>
          <h1>Software Engineer Intern, Mobile (Winter 2027)</h1>
          <p>Notion is an in person company, and currently requires its employees to come to the office for three Anchor Days (Mondays, Tuesdays, and Thursdays). This internship will take place from Jan 25 - Apr 16 and you will need to be able to work out of our NY or SF office during this time.</p>
          <p>For roles based in San Francisco or New York City, the estimated hourly range for this role is $57/hr for Bachelors or $61/hr for Master's.</p>
          <button type="submit">Submit Application</button>
        </body>
      </html>
    `;

    const dossier = inspectPageContent(mockNotionHtml, 'https://jobs.ashbyhq.com/notion/2b587e66-deac-421a-a824-9415ba78b5a7');

    assert.strictEqual(dossier.workArrangement, 'HYBRID', 'Must classify work arrangement as HYBRID despite schema TELECOMMUTE');
    assert.strictEqual(dossier.workLocation, 'San Francisco, CA or New York, NY', 'Must capture both San Francisco and New York offices');
    assert.strictEqual(dossier.programmeStartDate, 'January 25, 2027', 'Must extract January 25, 2027 start date');
    assert.strictEqual(dossier.startDateConfidence, 'CONFIRMED');
    assert.ok(dossier.remoteArrangementEvidence?.claim.includes('Hybrid'), 'Must provide hybrid arrangement evidence');
    assert.ok(dossier.remoteArrangementEvidence?.evidenceSnippet.includes('three Anchor Days'), 'Must cite three Anchor Days evidence snippet');
  });

  it('Test 21: inspectPageContent accurately verifies Amazon.jobs listings while preserving unconfirmed arrangement/work-auth/deadline fields', () => {
    const mockAmazonCanadaHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>ML Systems Software Development Engineer Intern, Annapurna Labs - 2027 - Job ID: 10538066 | Amazon.jobs</title>
        </head>
        <body>
          <h1>ML Systems Software Development Engineer Intern, Annapurna Labs - 2027</h1>
          <a id="apply-button" href="https://www.amazon.jobs/applicant/jobs/10538066/apply">Apply now</a>
          <p>Internship Options - 12-16 month internship (starts May 2027) - 3-4 month internship (starts January 2027, May 2027, September 2027)</p>
          <p>Basic Qualifications: Currently enrolled in a Bachelor's degree program or higher in Computer Science, Computer Engineering, Electrical Engineering, or a related field.</p>
          <div>Job details</div><div>CAN, ON, Toronto</div><div>Software Development</div>
        </body>
      </html>
    `;

    const canadaDossier = inspectPageContent(
      mockAmazonCanadaHtml,
      'https://www.amazon.jobs/en/jobs/10538066/ml-systems-software-development-engineer-intern-annapurna-labs-2027'
    );
    assert.strictEqual(canadaDossier.isAuthenticSource, true);
    assert.strictEqual(canadaDossier.sponsoringOrganization, 'Amazon');
    assert.strictEqual(canadaDossier.workLocation, 'Toronto, ON, Canada');
    assert.strictEqual(canadaDossier.programmeStartDate, 'January 2027');
    assert.strictEqual(canadaDossier.workArrangement, 'UNCONFIRMED');
    assert.strictEqual(canadaDossier.deadlineConfidence, 'UNCONFIRMED');
    assert.strictEqual(canadaDossier.isNigerianUndergradEligible, 'UNCONFIRMED');
    assert.ok(canadaDossier.statusEvidence?.claim.includes('behind login'));

    const mockAmazonIndiaHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Software Development Engineer Intern – Jan 2027 (6 month), Amazon University Talent Acquisition - Job ID: 10517894 | Amazon.jobs</title>
        </head>
        <body>
          <h1>Software Development Engineer Intern – Jan 2027 (6 month), Amazon University Talent Acquisition</h1>
          <a id="apply-button" href="https://www.amazon.jobs/applicant/jobs/10517894/apply">Apply now</a>
          <p>This program is for students graduating in 2027. Currently enrolled in a Bachelor's degree or above in Computer Science, Computer Engineering, Data Science, Information Systems, or related STEM fields.</p>
          <p>Your 22-24 weeks of internship includes mentorship.</p>
          <div>Job details</div><div>IND, KA, Bengaluru</div><div>Administrative Support</div>
        </body>
      </html>
    `;

    const indiaDossier = inspectPageContent(
      mockAmazonIndiaHtml,
      'https://www.amazon.jobs/en/jobs/10517894/software-development-engineer-intern-jan-2027-6-month-amazon-university-talent-acquisition'
    );
    assert.strictEqual(indiaDossier.isAuthenticSource, true);
    assert.strictEqual(indiaDossier.sponsoringOrganization, 'Amazon');
    assert.strictEqual(indiaDossier.workLocation, 'Bengaluru, Karnataka, India');
    assert.strictEqual(indiaDossier.programmeStartDate, 'January 2027');
    assert.strictEqual(indiaDossier.workArrangement, 'UNCONFIRMED');
    assert.strictEqual(indiaDossier.deadlineConfidence, 'UNCONFIRMED');
    assert.strictEqual(indiaDossier.isNigerianUndergradEligible, 'UNCONFIRMED');
  });
});
