/**
 * Agent G & Master Orchestrator: Multi-Agent Conversation System
 *
 * Coordinates specialist agents, retains user profile memory,
 * prevents redundant questioning, grounds recommendations in verified records,
 * and routes inquiries efficiently.
 */

import { parseNaturalLanguageSearch, type StructuredDiscoveryQuery } from './discoveryAgent.ts';
import { explainOpportunityEligibility } from './eligibilityAgent.ts';
import { researchOpportunityBackground } from './researchAgent.ts';
import { generateApplicationStrategy } from './applicationStrategistAgent.ts';
import { reviewApplicationDraft } from './writingAssistantAgent.ts';
import { assessOpportunityDeadlineHealth } from './monitoringAgent.ts';
import type { CandidateProfile, EvaluatedOpportunity } from '../matching/engine.ts';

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

export interface OrchestrationContext {
  userName?: string;
  profile?: CandidateProfile;
  verifiedOpportunities: (EvaluatedOpportunity & {
    provenance?: string;
    lifecycleStatus?: string;
    sourceAuthenticityTier?: string;
    isNigerianUndergradEligible?: boolean | string;
    sourceDomain?: string;
    degreeLevel?: string | string[];
    eligibleCountries?: string[];
    evidenceSnippet?: string;
  })[];
  liveSearchConfigured?: boolean;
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
- Evaluate the candidate's profile and nationality against the specific opportunities already discussed in the conversation or present in the grounded context.
- For Nigerian undergraduates:
  * Check degree level (bachelor's / undergraduate student).
  * Check geographic eligibility (does the programme accept Nigerian or international students, or is it US/EU domestic only?).
  * Check work authorization / visa sponsorship: if a programme explicitly requires existing US/local work authorization without sponsorship, note that it is unsuitable for an international student residing in Nigeria.
  * Clearly cite the factual requirement or restriction from the opportunity data.
- NEVER assume or hallucinate eligibility; if eligibility is unconfirmed or unspecified, state that transparently.`;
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
- For each opportunity, clearly report its current application status (CONFIRMED_OPEN, UPCOMING, or CONFIRMED_CLOSED) and its deadline.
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
      ? `\nGROUNDED VERIFIED OPPORTUNITIES IN DATABASE (${context.verifiedOpportunities.length} available):\n` +
        context.verifiedOpportunities
          .map(
            (o) =>
              `- [PROVENANCE: ${o.provenance || 'CURATED_DATABASE'}] ID: ${o.id} | ${o.title} (${o.hostCountry || 'Global'}) | Sponsor: ${o.sponsor} | Lifecycle: ${o.lifecycleStatus || 'OPEN'} | Deadline: ${
                o.deadline ? (typeof o.deadline === 'string' ? o.deadline : new Date(o.deadline).toISOString().split('T')[0]) : 'Rolling / Open'
              } | Apply URL: ${o.applyUrl || 'N/A'} | Source: ${o.sourceDomain || 'Official'} | Degree: ${Array.isArray(o.degreeLevel) ? o.degreeLevel.join(', ') : o.degreeLevel || 'All'} | Eligible: ${Array.isArray(o.eligibleCountries) ? o.eligibleCountries.join(', ') : o.eligibleCountries || 'All'}`
          )
          .join('\n')
      : '';

  const liveSearchDirective = context.liveSearchConfigured === false
    ? `\nLIVE SEARCH STATUS: External web search provider (Tavily) is currently not configured with an API key. Ground all recommendations strictly in the verified curated database records above. If the user explicitly asks why live web search was not run, explain transparently that external live web discovery requires configuring TAVILY_API_KEY in environment variables.`
    : `\nLIVE SEARCH STATUS: Live web discovery engine is active. Live discoveries are tagged with [PROVENANCE: LIVE_WEB] and verified for authenticity.`;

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
3. If no matching verified opportunity exists for an exact query (e.g. January 2027 internships in an uncommon discipline), state this truthfully and suggest verified adjacent pathways.
4. When recommending opportunities, cite the exact sponsor, application deadline, and official apply URL from the verified context.
5. In writing assistance, strictly adhere to academic integrity: offer constructive feedback, structure, and clarity, but NEVER ghostwrite.
6. Preserve conversation context across all follow-up turns: when a user asks a follow-up question (such as "Which ones are still accepting applications?", "Show me the official application links", "Which of these would be suitable for a Nigerian undergraduate?", or "Compare the deadlines"), answer directly for the opportunities already under discussion without asking the user to repeat themselves or restarting the search.
`;
}

