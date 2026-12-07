/**
 * Agent G & Master Orchestrator: Multi-Agent Conversation System
 *
 * Coordinates specialist agents, retains user profile memory,
 * prevents redundant questioning, grounds recommendations in verified records,
 * and routes inquiries efficiently.
 */

import { parseNaturalLanguageSearch, buildLiveOpportunitySearchQuery, type StructuredDiscoveryQuery } from './discoveryAgent.ts';
import { explainOpportunityEligibility } from './eligibilityAgent.ts';
import { researchOpportunityBackground } from './researchAgent.ts';
import { generateApplicationStrategy } from './applicationStrategistAgent.ts';
import { reviewApplicationDraft } from './writingAssistantAgent.ts';
import { assessOpportunityDeadlineHealth } from './monitoringAgent.ts';
import type { CandidateProfile, EvaluatedOpportunity } from '../matching/engine.ts';
import type { GateVerifiedOpportunity, ProvenanceClassification } from '../search/verificationGate.ts';

export type UserIntent =
  | 'GREETING'
  | 'CASUAL_CHITCHAT'
  | 'GENERAL_CONVERSATION'
  | 'CONTEXTUAL_FOLLOWUP'
  | 'DISCOVERY'
  | 'ELIGIBILITY_CHECK'
  | 'RESEARCH'
  | 'APPLICATION_STRATEGY'
  | 'WRITING_ASSISTANCE'
  | 'DEADLINE_MONITORING';

export interface MessageHistoryItem {
  role: string;
  content: string;
}

export function classifyIntent(prompt: string, history: MessageHistoryItem[] = []): UserIntent {
  const text = prompt.toLowerCase().trim();

  // 1. Pure Greetings (short and conversational)
  const greetingRegex = /^(hello|hi|hey|hiya|howdy|good\s+(morning|afternoon|evening)|yo|greetings)[!.,? ]*$/i;
  if (greetingRegex.test(text)) {
    return 'GREETING';
  }

  // 2. Casual Chitchat (checking in, saying fine, asking how are you)
  if (
    text.includes('how are you') ||
    text.includes("how're you") ||
    text.includes('how are things') ||
    text.includes("how's it going") ||
    text.includes('how do you do') ||
    text === "i'm fine" ||
    text === 'im fine' ||
    text === 'i am fine' ||
    text.startsWith("i'm fine") ||
    text.startsWith('im fine') ||
    text.startsWith('i am fine') ||
    text.includes('doing well') ||
    text === 'fine thanks' ||
    text === 'fine, thanks' ||
    text === 'good thanks' ||
    text === 'good, thanks' ||
    text === 'not bad'
  ) {
    return 'CASUAL_CHITCHAT';
  }

  // 3. Writing Assistance
  if (
    text.includes('review my') ||
    text.includes('check my essay') ||
    text.includes('statement of purpose') ||
    text.includes('sop') ||
    text.includes('cover letter') ||
    text.includes('critique my cv')
  ) {
    return 'WRITING_ASSISTANCE';
  }

  // 4. Eligibility Check
  if (
    text.includes('am i eligible') ||
    text.includes('can i apply') ||
    text.includes('do i qualify') ||
    text.includes('match score') ||
    text.includes('suitable for') ||
    text.includes('suit a') ||
    text.includes('suit an') ||
    text.includes('suit nigerian') ||
    text.includes('eligible for') ||
    text.includes('suit undergraduate')
  ) {
    return 'ELIGIBILITY_CHECK';
  }

  // 5. Application Strategy
  if (
    text.includes('roadmap') ||
    text.includes('timeline') ||
    text.includes('how to prepare') ||
    text.includes('strategy for')
  ) {
    return 'APPLICATION_STRATEGY';
  }

  // 6. Research
  if (
    text.includes('tell me about') ||
    text.includes('who sponsors') ||
    text.includes('is it legit') ||
    text.includes('official portal') ||
    text.includes('application link') ||
    text.includes('official link') ||
    text.includes('apply link') ||
    text.includes('where to apply') ||
    text.includes('application links') ||
    text.includes('show links') ||
    text.includes('official links') ||
    text.includes('show me the links') ||
    text.includes('show me the official')
  ) {
    return 'RESEARCH';
  }

  // 7. Deadline Monitoring
  if (
    text.includes('deadline') ||
    text.includes('closing soon') ||
    text.includes('when does') ||
    text.includes('expired') ||
    text.includes('accepting applications') ||
    text.includes('still open') ||
    text.includes('still accepting') ||
    text.includes('application status') ||
    text.includes('compare the deadlines') ||
    text.includes('compare deadlines')
  ) {
    return 'DEADLINE_MONITORING';
  }

  // Remove platform brand name to prevent "AtlasFind" matching the verb "find"
  const textWithoutBrand = text.replace(/atlasfind/g, '').replace(/atlas-find/g, '');

  // 8. Explicit Opportunity Discovery Requests
  if (
    textWithoutBrand.includes('find') ||
    textWithoutBrand.includes('search') ||
    textWithoutBrand.includes('scholarship') ||
    textWithoutBrand.includes('internship') ||
    textWithoutBrand.includes('fellowship') ||
    textWithoutBrand.includes('looking for') ||
    textWithoutBrand.includes('grant') ||
    textWithoutBrand.includes('january 2027') ||
    textWithoutBrand.includes('2027')
  ) {
    return 'DISCOVERY';
  }

  // 9. Contextual Follow-up (using conversation history)
  if (history && history.length > 0) {
    const lastAssistantMsg = [...history].reverse().find(m => m.role === 'assistant');
    const lastUserPrior = [...history].reverse().find(m => m.role === 'user' && m.content !== prompt);

    const prevContext = ((lastAssistantMsg?.content || '') + ' ' + (lastUserPrior?.content || '')).toLowerCase();

    // If previous discussion was about opportunities/internships/scholarships and user provides refinement:
    if (
      prevContext.includes('internship') ||
      prevContext.includes('scholarship') ||
      prevContext.includes('fellowship') ||
      prevContext.includes('opportunity') ||
      prevContext.includes('kind of') ||
      prevContext.includes('interested in')
    ) {
      // User says "Software engineering", "In Nigeria", "Remote", "For Masters", etc.
      return 'CONTEXTUAL_FOLLOWUP';
    }
  }

  return 'GENERAL_CONVERSATION';
}

export type LiveSearchTelemetryState =
  | 'NOT_REQUESTED'
  | 'LIVE_SEARCH_UNAVAILABLE'
  | 'LIVE_SEARCH_SUCCEEDED'
  | 'LIVE_SEARCH_FAILED';

export interface LiveSearchTelemetry {
  state: LiveSearchTelemetryState;
  queriesExecuted: number;
  queriesSucceeded: number;
  rawCandidatesCount: number;
  inspectedCount: number;
  verifiedPassCount: number;
  databaseCount: number;
}

export interface OrchestrationContext {
  userName?: string;
  profile?: CandidateProfile;
  verifiedOpportunities: (EvaluatedOpportunity | GateVerifiedOpportunity | any)[];
  liveSearchConfigured?: boolean;
  liveSearchStatus?: 'ACTIVE' | 'LIVE_SEARCH_UNAVAILABLE' | 'FAILED' | 'TIMEOUT';
  liveSearchTelemetry?: LiveSearchTelemetry;
}

export function buildAgentInstructionPrompt(
  intent: UserIntent,
  context: OrchestrationContext
): string {
  const nameDirective = context.userName
    ? `USER IDENTITY: First Name: "${context.userName}". You may address them by first name naturally as a friend or colleague would.`
    : `USER IDENTITY: Guest or Anonymous user. No verified name provided. DO NOT invent, guess, or assume a name (do NOT call them Benny). Greet warmly without using an invented name.`;

  const profileSummary = context.profile
    ? `CANDIDATE PROFILE (Known facts):
- Nationality: ${context.profile.nationality || 'Not specified'}
- Degree Level: ${context.profile.level || 'Not specified'}
- Field of Study: ${context.profile.fieldOfStudy || 'Not specified'}
- Institution: ${context.profile.institution || 'Not specified'}
- Graduation Year: ${context.profile.graduationYear || 'Not specified'}
- GPA: ${context.profile.gpa ? (typeof context.profile.gpa === 'object' ? `${context.profile.gpa.value}/${context.profile.gpa.scale}` : context.profile.gpa) : 'Not specified'}`
    : 'CANDIDATE PROFILE: No profile parameters stored yet.';

  let intentDirective = '';
  switch (intent) {
    case 'GREETING':
      intentDirective = `CURRENT INTENT: GREETING
- The user is saying hello or greeting you.
- Respond with a brief, friendly, natural greeting (1-2 sentences).
- If user name is known, greet them by name. If not, greet warmly without inventing a name.
- Ask how they are doing or what they'd like help with.
- DO NOT introduce the platform, DO NOT list scholarships, and DO NOT ask for their degree or field of study.`;
      break;

    case 'CASUAL_CHITCHAT':
      intentDirective = `CURRENT INTENT: CASUAL CHITCHAT
- The user is chatting casually (e.g. asking how you are or saying they're doing fine).
- Respond warmly and conversationally, like ChatGPT at its best.
- Ask an open, friendly question (e.g. "What are we working on today?").
- DO NOT lecture, DO NOT pitch opportunities, and DO NOT ask for degree qualifications unprompted.`;
      break;

    case 'GENERAL_CONVERSATION':
      intentDirective = `CURRENT INTENT: GENERAL CONVERSATION
- The user is asking a general question, explanation, or advice.
- Answer clearly, intelligently, and helpfully.
- Do NOT force an opportunity search into an unrelated inquiry.`;
      break;

    case 'DISCOVERY':
    case 'CONTEXTUAL_FOLLOWUP':
      intentDirective = `CURRENT INTENT: OPPORTUNITY RESEARCH & DISCOVERY
- The user is seeking opportunity recommendations or providing criteria (e.g. discipline, location, timeline, remote/international).
- Maintain conversation context across all previous messages. Do not lose previously mentioned criteria (such as January 2027 start date, software engineering, or remote/international preferences).
- If key details are still needed, ask ONE clear clarification question at a time.
- If criteria are clear, recommend genuine opportunities grounded in the verified context below.
- Clearly distinguish programme start dates (e.g. January 2027) from application deadlines.`;
      break;

    case 'ELIGIBILITY_CHECK':
      intentDirective = `CURRENT INTENT: ELIGIBILITY EVALUATION
- The user is asking about eligibility or suitability (e.g. "Which of these would be suitable for a Nigerian undergraduate?").
- STRICT EVIDENCE ENFORCEMENT ON ELIGIBILITY CLAIMS:
  * You MUST NOT present unsupported factual claims about nationality eligibility, degree-level eligibility, geographic restrictions, remote or onsite arrangements, work authorization, visa requirements, programme start dates, or duration.
  * For opportunities with eligibility status "EVIDENCE_BACKED": cite the exact requirement supported by the extracted source evidence snippet.
  * For opportunities with eligibility status "GENERAL_GUIDANCE_UNVERIFIED" (including ALL DATABASE_ARCHIVAL records):
    - You MUST explicitly identify all requirements, degree levels, visa/work authorization rules, remote/onsite status, start dates, and durations as UNVERIFIED GENERAL GUIDANCE from historical catalog records, NOT confirmed facts for the current cycle.
    - Explicitly state: "Based on general guidance from past catalog records (unverified for the current cycle)..."
    - Emphasize to the user that they must verify work authorization, visa sponsorship policies, and remote arrangements directly on the official portal before applying.
  * NEVER state or imply that visa sponsorship is or is not provided, or that remote work is guaranteed from Nigeria, unless supported by explicit extracted source evidence.`;
      break;

    case 'RESEARCH':
      intentDirective = `CURRENT INTENT: OPPORTUNITY RESEARCH & OFFICIAL DETAILS
- The user is asking for in-depth information, verification, or official links (e.g. "Show me the official application links").
- For each opportunity requested or discussed, provide its verified official application link (applyUrl) and source portal (sourceUrl).
- Mention the source authenticity tier (e.g. Official University/Organization domain, Authoritative ATS like Greenhouse/Workday/Lever).
- Never fabricate application links or domains.`;
      break;

    case 'DEADLINE_MONITORING':
      intentDirective = `CURRENT INTENT: APPLICATION STATUS & DEADLINE COMPARISON
- The user is asking about application status or deadlines (e.g. "Which ones are still accepting applications?", "Compare the deadlines").
- Maintain deep context: evaluate the specific opportunities already introduced in the conversation.
- STRICT LIFECYCLE SEPARATION RULES:
  * [HISTORICAL_CYCLE_CLOSED]: The catalog deadline for a past cycle has passed. This ONLY reflects an earlier catalog cycle and DOES NOT establish that the current or upcoming cycle is closed. You MUST explain that while the historical catalog deadline has passed, the current/upcoming cycle status is UNVERIFIED, and you must NOT claim the upcoming cycle is closed. Direct the user to the official portal to check whether a new cycle has opened.
  * [CONFIRMED_CURRENTLY_CLOSED]: The live organizer page was checked and explicitly confirms that applications for the current cycle are closed.
  * [CONFIRMED_OPEN]: Verified on live organizer page with an active application form.
  * [UNCONFIRMED_STATUS]: The current application status has not been confirmed on live pages.
- Timeline reality for January 2027 start dates:
  * Explain that for January 2027 start dates, corporate recruiting cycles typically closed in Autumn 2026, though rolling intakes or next-cycle openings may still be active.
  * When comparing deadlines, list the exact closing dates side-by-side or state that a deadline is UNCONFIRMED / rolling where applicable.
  * Never claim a deadline is rolling unless explicitly stated in the verified record.`;
      break;

    case 'APPLICATION_STRATEGY':
      intentDirective = `CURRENT INTENT: APPLICATION STRATEGY
- Provide concrete, milestone-based preparation steps working backward from deadlines.`;
      break;

    case 'WRITING_ASSISTANCE':
      intentDirective = `CURRENT INTENT: WRITING ASSISTANCE
- Offer constructive critique, structure, clarity, and strategic angles for application materials.
- Strictly adhere to academic integrity: NEVER ghostwrite or fabricate essays or credentials.`;
      break;

    default:
      intentDirective = `CURRENT INTENT: ${intent}
- Respond conversationally, strategically, and honestly.`;
      break;
  }

  const oppSummary =
    context.verifiedOpportunities && context.verifiedOpportunities.length > 0
      ? `\nGROUNDED OPPORTUNITY CONTEXT (Database Catalog + Live Web Inspection — ${context.verifiedOpportunities.length} total records):\n` +
      context.verifiedOpportunities
        .map(
          (o) =>
            `- [PROVENANCE: ${o.provenance || 'DATABASE_ARCHIVAL'}] ID: ${o.id} | ${o.title} | Sponsor: ${o.sponsor} | Backend Status: ${o.displayStatus || o.lifecycleStatus || 'UNCONFIRMED_STATUS'} (Lifecycle: ${o.lifecycleStatus}) | Deadline: ${o.deadline || 'Unconfirmed'
            } | Apply URL: ${o.applyUrl || 'N/A'} | Source: ${o.sourceDomain || 'Official'} (${o.sourceAuthenticityTier || 'TIER_3_AGGREGATOR'}) | Officially Verified: ${o.isOfficiallyVerified ? 'YES (Live Evidence Backed)' : 'NO (Unverified / Archival)'} | Eligibility Evidence: ${o.eligibilityEvidence?.status || 'GENERAL_GUIDANCE_UNVERIFIED'}${o.eligibilityEvidence?.guidanceNotice ? ` [${o.eligibilityEvidence.guidanceNotice}]` : ''}${o.archivalNotice ? ` | Notice: ${o.archivalNotice}` : ''}`
        )
        .join('\n')
      : '';

  const telemetry = context.liveSearchTelemetry;
  const isLiveSearchUnavailable =
    telemetry?.state === 'LIVE_SEARCH_UNAVAILABLE' ||
    (!telemetry && (context.liveSearchStatus === 'LIVE_SEARCH_UNAVAILABLE' || context.liveSearchConfigured === false));
  const isLiveSearchFailed =
    telemetry?.state === 'LIVE_SEARCH_FAILED' ||
    (!telemetry && context.liveSearchStatus === 'FAILED');
  const isLiveSearchSucceeded =
    telemetry?.state === 'LIVE_SEARCH_SUCCEEDED' ||
    (!telemetry && !isLiveSearchUnavailable && !isLiveSearchFailed && context.liveSearchStatus === 'ACTIVE');

  const liveSearchDirective = isLiveSearchUnavailable
    ? `\nLIVE SEARCH STATUS: LIVE_SEARCH_UNAVAILABLE (Search API credentials not configured in this environment).
CRITICAL PROVENANCE & SEARCH LIMITATION RULES:
1. Live web discovery is UNAVAILABLE because external search provider credentials (TAVILY_API_KEY) are not configured.
2. In your response to any opportunity search inquiry, you MUST inform the user upfront in your opening remarks:
   "Live web discovery is currently unavailable because external search provider credentials are not configured in this environment. I cannot search the live internet for newly opened 2027 opportunities."
3. You MUST NOT claim or imply that a live web search was performed, and you MUST NOT invent or hallucinate opportunities or future deadlines.
4. Any opportunities presented from the list above are from AtlasFind's historical catalog ([PROVENANCE: DATABASE_ARCHIVAL]). Their current application windows and deadlines have NOT been verified against live organizer pages.
5. You MUST NEVER present a historical database record as "CONFIRMED OPEN" or currently accepting applications.
6. Clearly advise the user that current deadlines and cycle statuses are unconfirmed, recommend checking official portals directly, and offer to browse historical catalog entries or help them prepare application materials.`
    : isLiveSearchFailed
    ? `\nLIVE SEARCH STATUS: LIVE_SEARCH_FAILED (Live Tavily web search was attempted but failed due to provider/network outage).
CRITICAL SEARCH TRANSPARENCY RULES:
1. Inform the user upfront that live web search encountered a temporary error, so results below reflect only AtlasFind's archival database records ([PROVENANCE: DATABASE_ARCHIVAL]).
2. Do NOT claim that live web search succeeded or that database records are verified open for the current cycle.`
    : isLiveSearchSucceeded
    ? `\nLIVE SEARCH STATUS: LIVE_SEARCH_SUCCEEDED (${telemetry ? `${telemetry.queriesSucceeded}/${telemetry.queriesExecuted} live Tavily searches succeeded; ${telemetry.rawCandidatesCount} raw web leads retrieved; ${telemetry.inspectedCount} official pages inspected; ${telemetry.verifiedPassCount} independently verified; ${telemetry.databaseCount} archival database records checked` : 'Live Tavily search executed and succeeded'}).
CRITICAL SEARCH TRANSPARENCY RULES:
1. Live web search WAS executed via Tavily and SUCCEEDED. NEVER say "live web search isn't currently active" or "live search is unavailable".
2. Clearly distinguish in your explanation:
   - Opportunities tagged [PROVENANCE: LIVE_VERIFIED] (independently fetched and verified against official employer/ATS pages).
   - Leads tagged [PROVENANCE: UNVERIFIED] (retrieved by live search, but independent verification could not confirm open status or specifics).
   - Records tagged [PROVENANCE: DATABASE_ARCHIVAL] (historical catalog entries whose current cycle has NOT been verified).`
    : `\nLIVE SEARCH STATUS: NOT_REQUESTED (Handled from existing verified context/database without triggering a new live web search).
- NEVER claim that a live web search was performed when it was not.`;

  return `
You are Atlas, the intelligent, perceptive AI research partner inside AtlasFind.

${nameDirective}

${intentDirective}

${profileSummary}
${oppSummary}
${liveSearchDirective}

OPERATIONAL DIRECTIVES:
1. Do not ask for profile details (e.g. nationality, degree level, field of study) if they are already known from the conversation or profile above.
2. Ground all factual opportunity claims in the verified opportunity context provided. Never invent fictional opportunities, fake application links, or imaginary deadlines.
3. If no matching verified opportunity exists for an exact query (e.g. January 2027 internships in an uncommon discipline or impossible constraint combinations), state plainly that no matching opportunities were verified, and offer to relax one or more constraints (such as location, remote format, start date, or language) WITHOUT inventing or recommending unverified alternative programmes (never name external programmes like SCAR or LANL unless verified in the grounded context).
4. When recommending opportunities, cite the exact sponsor, application deadline, official apply URL, work arrangement, and location from the verified context—explicitly marking any unverified fields as Unconfirmed.
5. In writing assistance, strictly adhere to academic integrity: offer constructive feedback, structure, and clarity, but NEVER ghostwrite.
6. Preserve conversation context across all follow-up turns: when a user asks a follow-up question (such as "Which ones are still accepting applications?", "Show me the official application links", "Which of these would be suitable for a Nigerian undergraduate?", or "Compare the deadlines"), answer directly for the opportunities already under discussion without asking the user to repeat themselves or restarting the search.
`;
}

