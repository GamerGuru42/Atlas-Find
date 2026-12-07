import test from 'node:test';
import assert from 'node:assert';
import {
  GEMINI_MODEL_ID,
  GEMINI_REASONING_MODEL_ID,
  GEMINI_FALLBACK_MODEL_ID,
  getAIModel,
  isAIConfigured,
  AI_CONFIG,
} from '../src/lib/ai/config.ts';
import {
  parseNaturalLanguageSearch,
  buildLiveOpportunitySearchQuery,
  buildTargetedLiveSearchQueries,
} from '../src/lib/agents/discoveryAgent.ts';
import { explainOpportunityEligibility } from '../src/lib/agents/eligibilityAgent.ts';
import { researchOpportunityBackground } from '../src/lib/agents/researchAgent.ts';
import { generateApplicationStrategy } from '../src/lib/agents/applicationStrategistAgent.ts';
import { reviewApplicationDraft } from '../src/lib/agents/writingAssistantAgent.ts';
import { assessOpportunityDeadlineHealth } from '../src/lib/agents/monitoringAgent.ts';
import { classifyIntent, buildAgentInstructionPrompt } from '../src/lib/agents/conversationOrchestrator.ts';
import { verifyCronAuthorization } from '../src/lib/auth/cronAuth.ts';

// 1. Centralized AI Model Configuration Tests
test('AI Configuration: Centralizes supported production Gemini model', () => {
  assert.strictEqual(GEMINI_MODEL_ID, 'gemini-3.8-flash', 'Primary model must be gemini-3.8-flash');
  assert.strictEqual(GEMINI_REASONING_MODEL_ID, 'gemini-4-argon', 'Reasoning model must be gemini-4-argon');
  assert.strictEqual(GEMINI_FALLBACK_MODEL_ID, 'gemini-3.6-flash', 'Fallback model must be gemini-3.6-flash');

  // Verify model factory creates valid provider instances without throwing
  const primaryModel = getAIModel('primary');
  assert.strictEqual(primaryModel.modelId, 'gemini-3.8-flash');
  assert.strictEqual(primaryModel.provider, 'google.generative-ai');

  const reasoningModel = getAIModel('reasoning');
  assert.strictEqual(reasoningModel.modelId, 'gemini-4-argon');

  const defaultModel = getAIModel('default');
  assert.strictEqual(defaultModel.modelId, 'gemini-3.8-flash');

  const fallbackModel = getAIModel('fallback');
  assert.strictEqual(fallbackModel.modelId, 'gemini-3.6-flash');

  // Check config parameters
  assert.strictEqual(AI_CONFIG.primaryModelId, 'gemini-3.8-flash');
  assert.strictEqual(AI_CONFIG.reasoningModelId, 'gemini-4-argon');
  assert.strictEqual(AI_CONFIG.fallbackModelId, 'gemini-3.6-flash');
  assert.strictEqual(AI_CONFIG.streamingTimeoutSeconds, 60);
  assert.strictEqual(AI_CONFIG.maxRetries, 1);
  assert.strictEqual(AI_CONFIG.temperature.balanced, 0.6);
});

// 2. Agent A: Discovery Assistant
test('Agent A (Discovery): Extracts structured queries and January 2027 start dates', () => {
  const query = parseNaturalLanguageSearch('Find AI research internships in Switzerland starting in January 2027');
  assert.ok(query.types?.includes('INTERNSHIP'), 'Should detect INTERNSHIP');
  assert.strictEqual(query.startDateFrom?.toISOString().slice(0, 10), '2027-01-01');
  assert.strictEqual(query.startDateTo?.toISOString().slice(0, 10), '2027-01-31');
  assert.ok(query.hostCountries?.includes('Switzerland'), 'Should detect Switzerland');

  // Test live search query builder
  const liveQuery = buildLiveOpportunitySearchQuery("I'm looking for software engineering internships starting in January 2027");
  assert.ok(liveQuery.toLowerCase().includes('"software engineering"'), 'Must extract software engineering role');
  assert.ok(liveQuery.toLowerCase().includes('internship'), 'Must extract internship type');
  assert.ok(liveQuery.toLowerCase().includes('"january 2027"'), 'Must extract January 2027 intake constraint');

  // Test targeted multi-query search builder (Phase 3)
  const targetedSpecs = buildTargetedLiveSearchQueries("Find international or remote software engineering internships starting in January 2027 that Nigerian undergraduate students can apply for.");
  assert.ok(targetedSpecs.length >= 3, 'Must produce at least 3 targeted search queries');
  const atsSpec = targetedSpecs.find(s => s.strategy === 'ATS_PRIMARY');
  assert.ok(atsSpec, 'Must include ATS_PRIMARY strategy');
  assert.ok(atsSpec.includeDomains?.includes('boards.greenhouse.io'), 'Must target authoritative ATS domains');
  assert.ok(atsSpec.query.includes('January 2027'), 'Must include January 2027 timing terms');

  const employerSpec = targetedSpecs.find(s => s.strategy === 'EMPLOYER_CAREERS');
  assert.ok(employerSpec, 'Must include EMPLOYER_CAREERS strategy');
  assert.ok(employerSpec.includeDomains?.includes('careers.microsoft.com'), 'Must target verified employer domains');

  // Test Query C targeted search intent translation (Quantum computing in Antarctica starting Feb 2027 with Esperanto)
  const queryCPrompt = "Find verified remote quantum computing PhD research fellowships in Antarctica starting in February 2027 that require fluency in Esperanto.";
  const queryCStruct = parseNaturalLanguageSearch(queryCPrompt);
  assert.strictEqual(queryCStruct.primarySubject, 'Quantum Computing');
  assert.ok(queryCStruct.types?.includes('FELLOWSHIP'), 'Must detect FELLOWSHIP type');
  assert.ok(queryCStruct.hostCountries?.includes('Antarctica'), 'Must detect Antarctica location');
  assert.strictEqual(queryCStruct.timingLabel, 'February 2027');
  assert.ok(queryCStruct.degreeLevels?.includes('phd'), 'Must detect PhD degree level');
  assert.ok(queryCStruct.languages?.includes('Esperanto'), 'Must detect Esperanto language requirement');
  assert.strictEqual(queryCStruct.isRemote, true, 'Must detect remote requirement');

  const queryCSpecs = buildTargetedLiveSearchQueries(queryCPrompt, queryCStruct);
  assert.ok(queryCSpecs.length >= 3, 'Must produce 3 targeted specs');
  for (const spec of queryCSpecs) {
    const qLower = spec.query.toLowerCase();
    assert.ok(qLower.includes('quantum computing'), `Query must include quantum computing: "${spec.query}"`);
    assert.ok(qLower.includes('fellowship') || qLower.includes('research'), `Query must include fellowship: "${spec.query}"`);
    assert.ok(!qLower.includes('software engineering'), `Query must NOT include default software engineering: "${spec.query}"`);
  }
});

// 3. Agent B: Eligibility Assistant
test('Agent B (Eligibility): Delivers transparent eligibility explanation without hallucinations', () => {
  const opp = {
    id: 'opp_epos',
    title: 'DAAD EPOS Postgraduate Scholarship',
    hostCountry: 'Germany',
    degreeLevel: ['masters'],
    eligibleCountries: ['Developing Countries'],
    deadline: new Date('2027-10-31T23:59:59.000Z'),
  };

  // Matched candidate
  const profileEligible = {
    nationality: 'Nigeria',
    level: 'bachelors',
    fieldOfStudy: 'Engineering',
  };

  const explanation1 = explainOpportunityEligibility(profileEligible, opp);
  assert.strictEqual(explanation1.status, 'ELIGIBLE');
  assert.ok(explanation1.matchScore >= 70);
  assert.ok(explanation1.explanation.includes('You meet all established mandatory criteria'));

  // Disqualified candidate
  const profileDisqualified = {
    nationality: 'Germany', // Citizens of Germany ineligible for DAAD scholarships in Germany
    level: 'bachelors',
    fieldOfStudy: 'Engineering',
  };

  const explanation2 = explainOpportunityEligibility(profileDisqualified, opp);
  assert.strictEqual(explanation2.status, 'NOT_ELIGIBLE');
  assert.ok(explanation2.disqualifications.length > 0);
});

// 4. Agent C: Research Assistant
test('Agent C (Research): Builds verifiable opportunity dossiers and detects official portals', () => {
  const dossier = researchOpportunityBackground({
    sponsor: 'CERN',
    orgType: 'International Research Organization',
    applyUrl: 'https://careers.cern/students',
    sourceDomain: 'cern.ch',
    type: 'INTERNSHIP',
  });

  assert.strictEqual(dossier.sponsor, 'CERN');
  assert.strictEqual(dossier.domainTrustTier, 1);
  assert.strictEqual(dossier.isDomainVerified, true);
  assert.ok(dossier.requiredDocuments.includes('Official Academic Transcripts (Certified English translation if applicable)'));
  assert.ok(dossier.requiredDocuments.some((d) => d.includes('Certificate of Enrollment')));
  assert.ok(dossier.intakeCadence.includes('Seasonal intakes'));
});

// 5. Agent D: Application Strategist
test('Agent D (Strategist): Builds milestone roadmaps backward from deadline', () => {
  // 60 days ahead
  const deadlineFuture = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
  const strategy = generateApplicationStrategy('Gates Cambridge Scholarship', deadlineFuture);

  assert.strictEqual(strategy.urgencyLevel, 'MODERATE');
  assert.strictEqual(strategy.daysRemaining, 60);
  assert.ok(strategy.milestones.length >= 3);
  assert.strictEqual(strategy.milestones[0].phase, 'Eligibility Confirmation & Document Audit');

  // 10 days ahead (Urgent)
  const deadlineUrgent = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
  const strategyUrgent = generateApplicationStrategy('Urgent Grant', deadlineUrgent);
  assert.strictEqual(strategyUrgent.urgencyLevel, 'URGENT');
});

// 6. Agent E: Writing Assistant (Anti-Ghostwriting Governance)
test('Agent E (Writing Assistant): Enforces anti-ghostwriting governance and structural critique', () => {
  const sampleDraft = `I am applying for this scholarship because I am very interested in data science. I have studied at university for three years and completed various projects. I want to contribute to the field.`;
  const feedback = reviewApplicationDraft(sampleDraft, 'STATEMENT_OF_PURPOSE', {
    title: 'Rhodes Scholarship',
    sponsor: 'Rhodes Trust',
  });

  assert.strictEqual(feedback.documentType, 'STATEMENT_OF_PURPOSE');
  // Flagged for brief word count (<500)
  assert.ok(feedback.areasForImprovement.some((a) => a.includes('is brief')));
  // Flagged for lack of quantitative metrics
  assert.ok(feedback.areasForImprovement.some((a) => a.includes('Lacks quantitative evidence')));
  // Enforces authentic authorship disclaimer
  assert.ok(feedback.authenticityNotice.includes('does not ghostwrite'));
});

// 7. Agent F: Monitoring Assistant
test('Agent F (Monitoring): Assesses urgency and deadline health correctly', () => {
  const now = new Date();
  const closingSoon = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000); // 5 days
  const health = assessOpportunityDeadlineHealth('opp_cern', closingSoon);

  assert.strictEqual(health.lifecycleStatus, 'CLOSING_SOON');
  assert.strictEqual(health.isUrgent, true);
  assert.strictEqual(health.daysUntilDeadline, 5);
});

// 8. Agent G: Conversation Orchestrator
test('Agent G (Orchestrator): Accurately routes user intents across 7 specializations', () => {
  assert.strictEqual(classifyIntent('find software engineering internships starting in January 2027'), 'DISCOVERY');
  assert.strictEqual(classifyIntent('Am I eligible for this scholarship with a 3.5 GPA?'), 'ELIGIBILITY_CHECK');
  assert.strictEqual(classifyIntent('Can you critique my CV and personal statement?'), 'WRITING_ASSISTANCE');
  assert.strictEqual(classifyIntent('Tell me about the official sponsor and required documents for Chevening'), 'RESEARCH');
  assert.strictEqual(classifyIntent('What is the preparation timeline and strategy for Gates Cambridge?'), 'APPLICATION_STRATEGY');
  assert.strictEqual(classifyIntent('Which opportunities are closing soon or have expired deadlines?'), 'DEADLINE_MONITORING');
  assert.strictEqual(classifyIntent('Hello! How does AtlasFind work?'), 'GENERAL_CONVERSATION');

  // Acceptance Test Multi-Turn Journey Intent Routing
  assert.strictEqual(classifyIntent('Which ones are still accepting applications?'), 'DEADLINE_MONITORING');
  assert.strictEqual(classifyIntent('Show me the official application links'), 'RESEARCH');
  assert.strictEqual(classifyIntent('Which of these would be suitable for a Nigerian undergraduate?'), 'ELIGIBILITY_CHECK');
  assert.strictEqual(classifyIntent('Compare the deadlines'), 'DEADLINE_MONITORING');

  // Conversational intelligence: Pure Greetings
  assert.strictEqual(classifyIntent('Hello'), 'GREETING');
  assert.strictEqual(classifyIntent('Hi!'), 'GREETING');
  assert.strictEqual(classifyIntent('Good morning'), 'GREETING');

  // Conversational intelligence: Casual Chitchat
  assert.strictEqual(classifyIntent('How are you doing today?'), 'CASUAL_CHITCHAT');
  assert.strictEqual(classifyIntent("I'm fine, thanks"), 'CASUAL_CHITCHAT');

  // Conversational intelligence: Multi-turn Contextual Follow-up
  const history = [
    { role: 'user', content: "I'm looking for internships." },
    { role: 'assistant', content: 'Nice! What kind of internships are you interested in?' }
  ];
  assert.strictEqual(classifyIntent('Software engineering', history), 'CONTEXTUAL_FOLLOWUP');

  // Name Personalization: When user name is known
  const userNamedInstruction = buildAgentInstructionPrompt('GREETING', {
    userName: 'Benny',
    verifiedOpportunities: [],
  });
  assert.ok(userNamedInstruction.includes('First Name: "Benny"'));
  assert.ok(userNamedInstruction.includes('address them by first name'));

  // Name Personalization: When guest/anonymous (no name)
  const anonymousInstruction = buildAgentInstructionPrompt('GREETING', {
    verifiedOpportunities: [],
  });
  assert.ok(anonymousInstruction.includes('DO NOT invent, guess, or assume a name'));
  assert.ok(anonymousInstruction.includes('do NOT call them Benny'));

  // Verify prompt assembly includes grounded context for discovery
  const instruction = buildAgentInstructionPrompt('DISCOVERY', {
    userName: 'Chioma',
    verifiedOpportunities: [
      {
        id: 'opp_esa',
        title: 'European Space Agency Winter Internship 2027',
        sponsor: 'ESA',
        hostCountry: 'Germany',
        deadline: new Date('2026-10-31T23:59:59.000Z'),
        degreeLevel: ['bachelors', 'masters'],
        fundingType: 'fully_funded',
      },
    ],
  });

  assert.ok(instruction.includes('European Space Agency Winter Internship 2027'));
  assert.ok(instruction.includes('GROUNDED OPPORTUNITY CONTEXT'));

  // Search-state transparency tests
  const liveSuccessPrompt = buildAgentInstructionPrompt('DISCOVERY', {
    verifiedOpportunities: [],
    liveSearchConfigured: true,
    liveSearchStatus: 'ACTIVE',
    liveSearchTelemetry: {
      state: 'LIVE_SEARCH_SUCCEEDED',
      queriesExecuted: 3,
      queriesSucceeded: 3,
      rawCandidatesCount: 12,
      inspectedCount: 8,
      verifiedPassCount: 1,
      databaseCount: 20,
    },
  });
  assert.ok(liveSuccessPrompt.includes('LIVE_SEARCH_SUCCEEDED'));
  assert.ok(liveSuccessPrompt.includes('3/3 live Tavily searches succeeded'));
  assert.ok(liveSuccessPrompt.includes('NEVER say "live web search isn\'t currently active"'));

  const liveFailedPrompt = buildAgentInstructionPrompt('DISCOVERY', {
    verifiedOpportunities: [],
    liveSearchConfigured: true,
    liveSearchStatus: 'FAILED',
    liveSearchTelemetry: {
      state: 'LIVE_SEARCH_FAILED',
      queriesExecuted: 3,
      queriesSucceeded: 0,
      rawCandidatesCount: 0,
      inspectedCount: 0,
      verifiedPassCount: 0,
      databaseCount: 20,
    },
  });
  assert.ok(liveFailedPrompt.includes('LIVE_SEARCH_FAILED'));
  assert.ok(liveFailedPrompt.includes('Do NOT claim that live web search succeeded'));
});

// 9. Cron Authorization Guard Tests
test('Cron Authorization: Defends scheduled endpoints with constant-time Bearer validation', () => {
  const secret = 'prod_cron_secret_test_992211';
  process.env.CRON_SECRET = secret;

  // Missing header
  const req1 = new Request('http://localhost:3000/api/cron/check-deadlines');
  assert.strictEqual(verifyCronAuthorization(req1).authorized, false);

  // Wrong Bearer prefix
  const req2 = new Request('http://localhost:3000/api/cron/check-deadlines', {
    headers: { authorization: `Basic ${secret}` },
  });
  assert.strictEqual(verifyCronAuthorization(req2).authorized, false);

  // Wrong secret (different length)
  const req3 = new Request('http://localhost:3000/api/cron/check-deadlines', {
    headers: { authorization: 'Bearer short_secret' },
  });
  assert.strictEqual(verifyCronAuthorization(req3).authorized, false);

  // Wrong secret (same length)
  const req4 = new Request('http://localhost:3000/api/cron/check-deadlines', {
    headers: { authorization: 'Bearer prod_cron_secret_test_000000' },
  });
  assert.strictEqual(verifyCronAuthorization(req4).authorized, false);

  // Valid secret
  const req5 = new Request('http://localhost:3000/api/cron/check-deadlines', {
    headers: { authorization: `Bearer ${secret}` },
  });
  assert.strictEqual(verifyCronAuthorization(req5).authorized, true);

  delete process.env.CRON_SECRET;
});