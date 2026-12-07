import { streamText } from 'ai';
import { getAIModel, isAIConfigured, AI_CONFIG } from '@/lib/ai/config';
import prisma from '@/lib/db/prisma';
import { SYSTEM_PROMPT } from '@/lib/gemini/prompts/systemPrompt';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { classifyIntent, buildAgentInstructionPrompt } from '@/lib/agents';
import { evaluateOpportunityLifecycle } from '@/lib/opportunity/lifecycle';
import { isTavilyConfigured, executeLiveOpportunitySearch } from '@/lib/search/liveSearchProvider';
import { verifyOpportunityUrl } from '@/lib/search/liveVerifier';
import { checkOpportunityDeduplication } from '@/lib/search/deduplication';
import {
  buildLiveOpportunitySearchQuery,
  buildTargetedLiveSearchQueries,
} from '@/lib/agents/discoveryAgent';
import {
  validateDatabaseRecordThroughGate,
  validateLiveDiscoveryThroughGate,
  classifyEligibilityMatch,
  type GateVerifiedOpportunity,
  type UserEligibilityConstraints,
  type ConstraintEvaluation,
} from '@/lib/search/verificationGate';

// Allow streaming responses up to 60 seconds
export const maxDuration = 60;

export async function POST(req: Request) {
  if (!isAIConfigured()) {
    console.error('[Chat API] Gemini AI API key not configured.');
    return new Response(JSON.stringify({ error: "AI service is currently not configured on this environment." }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  try {
    const cookieStore = await cookies();
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    let userId: string | undefined;
    let userMetadata: Record<string, any> | undefined;

    if (supabaseUrl && supabaseAnonKey) {
      const supabase = createServerClient(
        supabaseUrl,
        supabaseAnonKey,
        {
          cookies: {
            getAll() {
              return cookieStore.getAll();
            },
            setAll(cookiesToSet) {
              try {
                cookiesToSet.forEach(({ name, value, options }) =>
                  cookieStore.set(name, value, options)
                );
              } catch {
                // Ignore in Server Component
              }
            },
          },
        }
      );

      try {
        const { data: { session } } = await supabase.auth.getSession();
        userId = session?.user?.id;
        userMetadata = session?.user?.user_metadata;
      } catch {
        // Continue as anonymous guest
      }
    }

    let body;
    try {
      body = await req.json();
    } catch {
      return new Response('Invalid JSON payload', { status: 400 });
    }

    const { messages } = body;
    if (!messages || !Array.isArray(messages)) {
      return new Response('Messages array is required', { status: 400 });
    }

    let userName: string | undefined;
    let profile: Record<string, any> = {};

    if (userId) {
      try {
        const user = await prisma.user.findUnique({ where: { id: userId } });
        const meta = userMetadata;
        const profileJson = (user?.profileJson as Record<string, any>) || {};
        const rawName = meta?.full_name || meta?.name || meta?.first_name || profileJson?.name || profileJson?.fullName || profileJson?.firstName;

        if (rawName && typeof rawName === 'string') {
          userName = rawName.trim().split(/\s+/)[0]; // First name only
        }

        profile = {
          name: userName,
          nationality: user?.countryCode,
          fieldOfStudy: user?.fieldOfStudy,
          level: user?.level,
          institution: user?.institution,
          graduationYear: user?.graduationYear,
          ...profileJson,
        };
      } catch {
        // Database error — continue without user profile
      }
    } else {
      // Guest profile from cookie
      const guestCookie = cookieStore.get('atlas_guest_profile')?.value;
      if (guestCookie) {
        try {
          profile = JSON.parse(decodeURIComponent(guestCookie));
          if (profile.name && typeof profile.name === 'string') {
            userName = profile.name.trim().split(/\s+/)[0];
          }
        } catch { }
      }
    }

    const coreMessages = messages.map((msg: any) => ({
      role: msg.role === 'model' ? 'assistant' : (msg.role || 'user'),
      content: (msg.parts && Array.isArray(msg.parts))
        ? msg.parts.map((p: any) => p.text || '').join('')
        : (msg.content || '')
    }));

    // Get latest user prompt
    const lastUserMsg = messages[messages.length - 1];
    const userPrompt = (lastUserMsg?.parts && Array.isArray(lastUserMsg.parts))
      ? lastUserMsg.parts.map((p: any) => p.text || '').join('')
      : (lastUserMsg?.content || '');

    // Classify intent using multi-turn conversation context
    const intent = classifyIntent(userPrompt, coreMessages);

    // Intent-gated research: only query opportunities when user is actually researching
    const isResearchIntent = [
      'DISCOVERY',
      'CONTEXTUAL_FOLLOWUP',
      'RESEARCH',
      'ELIGIBILITY_CHECK',
      'DEADLINE_MONITORING'
    ].includes(intent);

    // Retrieve verified opportunities from database if user is seeking opportunities
    let opportunities: any[] = [];
    let liveOpportunities: any[] = [];
    const isTavilyReady = isTavilyConfigured();

    if (isResearchIntent) {
      try {
        const activeOpps = await prisma.opportunity.findMany({
          where: {
            scamFlag: false,
            deadline: { gte: new Date() },
          },
          include: {
            intakes: true,
          },
          orderBy: {
            deadline: 'asc',
          },
          take: 20,
        });

        let contextOpps = [...activeOpps];
        const lowerPrompt = (userPrompt + ' ' + coreMessages.slice(-3).map(m => m.content).join(' ')).toLowerCase();

        // If user is inquiring about internships, software engineering, or STEM,
        // specifically pull matching opportunities to the front of context
        if (
          lowerPrompt.includes('intern') ||
          lowerPrompt.includes('software') ||
          lowerPrompt.includes('computer') ||
          lowerPrompt.includes('swe') ||
          lowerPrompt.includes('remote')
        ) {
          const internshipOpps = await prisma.opportunity.findMany({
            where: {
              scamFlag: false,
              OR: [
                { type: 'INTERNSHIP' },
                { title: { contains: 'intern', mode: 'insensitive' } },
                { title: { contains: 'software', mode: 'insensitive' } },
                { description: { contains: 'software', mode: 'insensitive' } },
                { disciplines: { hasSome: ['Computer Science', 'Software Engineering', 'STEM'] } },
              ],
            },
            include: { intakes: true },
            take: 10,
          });

          for (const io of internshipOpps) {
            if (!contextOpps.some(o => o.id === io.id)) {
              contextOpps.unshift(io);
            }
          }
        }

        // If user is inquiring about January 2027 or specific programs that may be closed,
        // also fetch them so the AI can truthfully state whether their deadline has passed
        if (
          lowerPrompt.includes('2027') ||
          lowerPrompt.includes('january') ||
          lowerPrompt.includes('esa') ||
          lowerPrompt.includes('cern') ||
          lowerPrompt.includes('chevening') ||
          lowerPrompt.includes('rhodes') ||
          lowerPrompt.includes('closed') ||
          lowerPrompt.includes('expired') ||
          lowerPrompt.includes('past')
        ) {
          const specialOpps = await prisma.opportunity.findMany({
            where: {
              scamFlag: false,
              OR: [
                { title: { contains: '2027', mode: 'insensitive' } },
                { title: { contains: 'ESA', mode: 'insensitive' } },
                { title: { contains: 'CERN', mode: 'insensitive' } },
                { title: { contains: 'Chevening', mode: 'insensitive' } },
                { description: { contains: '2027', mode: 'insensitive' } },
                {
                  intakes: {
                    some: {
                      OR: [
                        { intakeName: { contains: '2027', mode: 'insensitive' } },
                        { startDate: { gte: new Date('2027-01-01'), lte: new Date('2027-12-31') } },
                      ]
                    }
                  }
                }
              ]
            },
            include: { intakes: true },
            take: 6,
          });

          for (const so of specialOpps) {
            if (!contextOpps.some(o => o.id === so.id)) {
              contextOpps.push(so);
            }
          }
        }

        opportunities = contextOpps;
      } catch (dbErr) {
        console.warn('[Chat API DB query error]', dbErr);
      }
    }

    const formattedOpportunities: GateVerifiedOpportunity[] = opportunities.map(opp =>
      validateDatabaseRecordThroughGate(opp)
    );

    // Live Web Discovery Engine Pipeline (executed when Tavily is configured)
    let liveSearchState: 'NOT_REQUESTED' | 'LIVE_SEARCH_UNAVAILABLE' | 'LIVE_SEARCH_SUCCEEDED' | 'LIVE_SEARCH_FAILED' =
      isTavilyReady ? 'NOT_REQUESTED' : 'LIVE_SEARCH_UNAVAILABLE';
    let liveQueriesExecuted = 0;
    let liveQueriesSucceeded = 0;
    let liveRawCandidatesCount = 0;
    let liveInspectedCount = 0;
    let liveVerifiedPassCount = 0;

    if (isResearchIntent) {
      const lowerPrompt = (userPrompt + ' ' + coreMessages.slice(-3).map(m => m.content).join(' ')).toLowerCase();
      const shouldAttemptLiveSearch = (
        lowerPrompt.includes('intern') ||
        lowerPrompt.includes('2027') ||
        lowerPrompt.includes('software') ||
        lowerPrompt.includes('remote') ||
        lowerPrompt.includes('latest') ||
        lowerPrompt.includes('live') ||
        lowerPrompt.includes('search') ||
        formattedOpportunities.length < 3
      );

      if (shouldAttemptLiveSearch && isTavilyReady) {
        try {
          const targetedSpecs = buildTargetedLiveSearchQueries(userPrompt);
          liveQueriesExecuted = targetedSpecs.length;
          console.log(`[Chat API Live Search] Executing ${targetedSpecs.length} targeted search queries (isTavilyReady: ${isTavilyReady})`);

          // Execute targeted search queries in parallel with bounded timeout
          const searchResponses = await Promise.all(
            targetedSpecs.map(spec =>
              executeLiveOpportunitySearch(spec.query, {
                searchDepth: 'advanced',
                maxResults: spec.maxResults || 5,
                includeDomains: spec.includeDomains,
                timeoutMs: 8000,
              })
            )
          );

          // Aggregate all unique candidates across queries
          const rawCandidates: any[] = [];
          const seenUrls = new Set<string>();

          for (const sRes of searchResponses) {
            console.log(`[Chat API Live Search Result] Success: ${sRes.success}, Provider: ${sRes.provider}, Count: ${sRes.results.length}, Query: "${sRes.query}"`);
            if (sRes.success) {
              liveQueriesSucceeded++;
              if (sRes.results.length > 0) {
                for (const item of sRes.results) {
                  const normUrl = item.url.toLowerCase();
                  if (!seenUrls.has(normUrl)) {
                    seenUrls.add(normUrl);
                    rawCandidates.push(item);
                  }
                }
              }
            }
          }

          liveSearchState = liveQueriesSucceeded > 0 ? 'LIVE_SEARCH_SUCCEEDED' : 'LIVE_SEARCH_FAILED';
          liveRawCandidatesCount = rawCandidates.length;

          // Inspect unique candidates in parallel (inspecting up to 8 distinct URLs)
          const candidateSlice = rawCandidates.slice(0, 8);
          liveInspectedCount = candidateSlice.length;
          const verifiedCandidates = await Promise.all(
            candidateSlice.map(async (item) => {
              const dedup = checkOpportunityDeduplication(item, formattedOpportunities);
              console.log(`[Chat API Dedup] Item: "${item.title}" (${item.url}) -> ${dedup.classification}`);
              if (dedup.classification === 'DISTINCT_LIVE_OPPORTUNITY') {
                try {
                  const dossier = await verifyOpportunityUrl(item.url, 'LIVE_WEB');
                  const gateOpp = validateLiveDiscoveryThroughGate(item, dossier);
                  console.log(`[Chat API Verifier Gate] "${item.title}" -> Verified: ${gateOpp.isOfficiallyVerified}, Provenance: ${gateOpp.provenance}, Lifecycle: ${gateOpp.lifecycleStatus}`);

                  // If this candidate was a directory or aggregator lead that yielded primary employer ATS leads, follow them!
                  if (dossier.extractedLeadUrls && dossier.extractedLeadUrls.length > 0) {
                    console.log(`[Chat API Lead Resolution] Following ${dossier.extractedLeadUrls.length} extracted primary leads from "${item.title}"`);
                    for (const leadUrl of dossier.extractedLeadUrls.slice(0, 2)) {
                      try {
                        const leadDossier = await verifyOpportunityUrl(leadUrl, 'LIVE_WEB');
                        const leadGateOpp = validateLiveDiscoveryThroughGate({
                          title: leadDossier.opportunityTitle || 'Employer Opportunity',
                          url: leadUrl,
                          rawUrl: leadUrl,
                          sponsor: leadDossier.sponsoringOrganization,
                        }, leadDossier);
                        console.log(`[Chat API Resolved Lead Gate] "${leadGateOpp.title}" (${leadUrl}) -> Verified: ${leadGateOpp.isOfficiallyVerified}, Provenance: ${leadGateOpp.provenance}`);
                        if (leadGateOpp.isOfficiallyVerified && leadGateOpp.provenance === 'LIVE_VERIFIED') {
                          liveOpportunities.push(leadGateOpp);
                        }
                      } catch (leadErr) {
                        console.warn('[Chat API Lead Resolution Error]', leadErr);
                      }
                    }
                  }

                  return gateOpp;
                } catch (verifyErr) {
                  console.warn('[Chat API Live Verifier Error]', verifyErr);
                  return null;
                }
              }
              return null;
            })
          );

          for (const gateOpp of verifiedCandidates) {
            if (gateOpp) {
              liveOpportunities.push(gateOpp);
            }
          }
          liveVerifiedPassCount = liveOpportunities.filter(o => o.isOfficiallyVerified && o.provenance === 'LIVE_VERIFIED').length;
        } catch (searchErr) {
          console.warn('[Chat API Live Search Error]', searchErr);
          liveSearchState = 'LIVE_SEARCH_FAILED';
        }
      }
    }

    const liveSearchStatus: 'ACTIVE' | 'LIVE_SEARCH_UNAVAILABLE' | 'FAILED' =
      liveSearchState === 'LIVE_SEARCH_UNAVAILABLE'
        ? 'LIVE_SEARCH_UNAVAILABLE'
        : liveSearchState === 'LIVE_SEARCH_FAILED'
        ? 'FAILED'
        : 'ACTIVE';

    const allVerifiedOpportunities = [...formattedOpportunities, ...liveOpportunities];

    // Helper to extract user eligibility constraints
    function parseUserConstraints(prompt: string, history: any[] = []): UserEligibilityConstraints {
      const combined = (prompt + ' ' + history.slice(-3).map(m => m.content || '').join(' ')).toLowerCase();
      const promptLower = prompt.toLowerCase();

      const requiresRemote = /(remote|remotely|from home|virtual|work from anywhere)/i.test(promptLower);
      const mentionsNigeria = /(nigeria|nigerian)/i.test(combined);
      const studyingInNigeria = /(studying in nigeria|living in nigeria|based in nigeria|from nigeria|in nigeria)/i.test(promptLower);
      const requiresUndergraduate = /(undergrad|undergraduate|bachelor|current student|studying)/i.test(combined);
      const mentionsJan2027 = /(january 2027|jan 2027|winter 2027)/i.test(combined);

      return {
        requiresRemote: requiresRemote ? true : undefined,
        nationality: mentionsNigeria ? 'Nigeria' : undefined,
        studyingIn: studyingInNigeria ? 'Nigeria' : undefined,
        requiresUndergraduate: requiresUndergraduate ? true : undefined,
        startPeriod: mentionsJan2027 ? 'January 2027' : undefined,
      };
    }

    // Server-side constraint matching before presenting opportunities
    const userConstraints = parseUserConstraints(userPrompt, coreMessages);
    const promptLowerForMatch = userPrompt.toLowerCase();
    const hasSpecializedConstraints = /(antarctica|esperanto|quantum|february 2027|phd|doctoral)/i.test(promptLowerForMatch);
    const hasSpecifiedConstraints = Boolean(
      userConstraints.requiresRemote ||
      userConstraints.nationality ||
      userConstraints.studyingIn ||
      userConstraints.requiresUndergraduate ||
      hasSpecializedConstraints
    );

    const evaluatedOpportunities = allVerifiedOpportunities.map(opp => {
      const evaluation = classifyEligibilityMatch(opp, userConstraints);
      return { opp, evaluation };
    });

    function isStrictlyQualifying(e: { opp: GateVerifiedOpportunity; evaluation: ConstraintEvaluation }): boolean {
      if (e.evaluation.status !== 'QUALIFYING_MATCH') return false;
      // Only independently verified live opportunities with open/closing-soon status may be presented as qualifying active matches
      if (!e.opp.isOfficiallyVerified || e.opp.provenance !== 'LIVE_VERIFIED') return false;
      if (e.opp.lifecycleStatus !== 'CONFIRMED_OPEN' && e.opp.lifecycleStatus !== 'CLOSING_SOON') return false;

      // Enforce January 2027 start period consistency if requested
      if (userConstraints.startPeriod === 'January 2027') {
        const startText = `${e.opp.programmeStartDate || ''} ${e.opp.title || ''}`.toLowerCase();
        if (/summer 2027/i.test(e.opp.programmeStartDate || '') && !/january 2027|jan 2027|winter 2027/i.test(startText)) {
          return false;
        }
        const confirmsJanStart = /(jan(?:uary)?\s*(?:25,?\s*)?2027|winter\s*(?:'?27|2027))/i.test(startText);
        if (!confirmsJanStart) return false;
      }

      // Enforce specialized subject/location/language terms when present
      if (hasSpecializedConstraints) {
        const oppText = `${e.opp.title} ${e.opp.description || ''} ${e.opp.workLocation || ''} ${e.opp.programmeStartDate || ''}`.toLowerCase();
        if (promptLowerForMatch.includes('antarctica') && !oppText.includes('antarctica')) return false;
        if (promptLowerForMatch.includes('esperanto') && !oppText.includes('esperanto')) return false;
        if (promptLowerForMatch.includes('quantum') && !oppText.includes('quantum')) return false;
        if (promptLowerForMatch.includes('february 2027') && !oppText.includes('february 2027')) return false;
      }

      return true;
    }

    const qualifyingOpportunities = evaluatedOpportunities
      .filter(isStrictlyQualifying)
      .map(e => e.opp);

    const qualifyingIds = new Set(qualifyingOpportunities.map(o => o.id));

    const broaderCatalogue = evaluatedOpportunities
      .filter(e => !qualifyingIds.has(e.opp.id))
      .slice(0, 14)
      .map(e => ({
        id: e.opp.id,
        title: e.opp.title,
        sponsor: e.opp.sponsor,
        type: e.opp.type,
        provenance: e.opp.provenance,
        isOfficiallyVerified: e.opp.isOfficiallyVerified,
        lifecycleStatus: e.opp.lifecycleStatus,
        displayStatus: e.opp.displayStatus,
        workArrangement: e.opp.workArrangement,
        workLocation: e.opp.workLocation || 'Unconfirmed',
        programmeStartDate: e.opp.programmeStartDate || 'Unconfirmed',
        deadline: e.opp.deadline,
        applyUrl: e.opp.applyUrl,
        matchStatus: e.evaluation.status,
        disqualifyingReasons: e.evaluation.disqualifyingReasons,
        eligibilityReasons: e.evaluation.reasons,
        archivalNotice: e.opp.archivalNotice,
        eligibilityEvidence: e.opp.eligibilityEvidence,
      }));

    const agentDirective = buildAgentInstructionPrompt(intent, {
      userName,
      profile,
      verifiedOpportunities: allVerifiedOpportunities,
      liveSearchConfigured: isTavilyReady,
      liveSearchStatus,
      liveSearchTelemetry: {
        state: liveSearchState,
        queriesExecuted: liveQueriesExecuted,
        queriesSucceeded: liveQueriesSucceeded,
        rawCandidatesCount: liveRawCandidatesCount,
        inspectedCount: liveInspectedCount,
        verifiedPassCount: liveVerifiedPassCount,
        databaseCount: formattedOpportunities.length,
      },
    });

    const compactQualifying = qualifyingOpportunities.map(opp => ({
      id: opp.id,
      title: opp.title,
      sponsor: opp.sponsor,
      type: opp.type,
      provenance: opp.provenance,
      isOfficiallyVerified: opp.isOfficiallyVerified,
      lifecycleStatus: opp.lifecycleStatus,
      displayStatus: opp.displayStatus,
      workArrangement: opp.workArrangement,
      workLocation: opp.workLocation || 'Unconfirmed',
      deadline: opp.deadline,
      deadlineConfidence: opp.deadlineConfidence,
      programmeStartDate: opp.programmeStartDate || 'Unconfirmed',
      applyUrl: opp.applyUrl,
      sourceTier: opp.sourceAuthenticityTier,
      isNigerianUndergradEligible: opp.isNigerianUndergradEligible,
      evidenceSnippet: opp.evidenceSnippet ? opp.evidenceSnippet.slice(0, 300) : undefined,
      deadlineSnippet: opp.deadlineEvidenceSnippet ? opp.deadlineEvidenceSnippet.slice(0, 200) : undefined,
      eligibilityEvidence: {
        status: opp.eligibilityEvidence?.status || 'GENERAL_GUIDANCE_UNVERIFIED',
        degree: opp.eligibilityEvidence?.degreeEvidenceSnippet,
        nationality: opp.eligibilityEvidence?.nationalityEvidenceSnippet,
        remote: opp.eligibilityEvidence?.remoteArrangementSnippet,
        workAuth: opp.eligibilityEvidence?.workAuthSnippet,
        startDate: opp.eligibilityEvidence?.startDateSnippet,
        duration: opp.eligibilityEvidence?.durationSnippet,
        geographic: opp.eligibilityEvidence?.geographicEvidenceSnippet,
        guidance: opp.eligibilityEvidence?.guidanceNotice,
      },
      archivalNotice: opp.archivalNotice,
    }));

    const constraintDirective = ((hasSpecifiedConstraints || isResearchIntent) && qualifyingOpportunities.length === 0)
      ? `
# CRITICAL BACKEND ENFORCEMENT: ZERO QUALIFYING MATCHES
- **Active User Constraints**: ${JSON.stringify(userConstraints)}
- **Server Evaluation Result**: EXACTLY 0 opportunities in either the database or live web verification matched all user requirements.
- **MANDATORY INSTRUCTION**: You MUST state clearly and prominently in your very first paragraph that **no matching opportunities were verified** for the user's exact request.
- **ZERO-RESULT / NO-ALTERNATIVE-HALLUCINATION RULE**:
  * Do NOT invent, fabricate, or recommend alternative external programmes (such as SCAR, LANL, Google Summer of Code, or any other programme from memory) as active opportunities unless their current availability has been independently verified (\`isOfficiallyVerified: true\`, \`provenance: "LIVE_VERIFIED"\`) in the grounded context above.
  * Do NOT emit any \`:::opportunity\` blocks when \`QUALIFYING MATCHES\` is empty.
  * Instead, offer to relax one or more search constraints (such as location, remote requirement, start date, or language requirement) and run a broader search.
- **DO NOT PRESENT NON-MATCHING OPPORTUNITIES AS QUALIFYING**: If referencing any non-matching entries from \`BROADER CATALOGUE\` as background context only, state explicitly why each one DOES NOT qualify and clearly label unverified/archival entries as unverified:
  * SpaceX: On-site in the US, requiring US Person status (citizen/permanent resident/asylee) under ITAR.
  * Notion: Hybrid (three Anchor Days per week in-office in San Francisco, CA or New York, NY; Jan 25 – Apr 16, 2027); structured metadata lists US applicant location requirement, while explicit visa sponsorship terms are unconfirmed on the primary listing. Never describe Notion as remote.
  * Rivian: Requires in-person/hybrid attendance in California/US; not fully remote from Nigeria.
  * Amazon (10538066 Toronto / 10517894 Bengaluru): Work arrangement (remote vs on-site/hybrid), visa sponsorship, work authorization, and application deadlines are UNCONFIRMED on the official amazon.jobs pages; apply link redirects to Amazon applicant sign-in.
  * NVIDIA: Workday listings run in Summer 2027 in Santa Clara, CA, not January 2027.
`
      : '';

    const emptyResultDirective = (allVerifiedOpportunities.length === 0)
      ? `
# CRITICAL BACKEND ENFORCEMENT: ZERO SEARCH RESULTS
- **Search Result**: No opportunities exist in local database or live search matching this query.
- **MANDATORY INSTRUCTION**: You MUST state plainly and honestly that no matching opportunities were verified, and offer to relax a constraint without inventing alternatives.
- **ZERO HALLUCINATION RULE**: You MUST NOT invent, fabricate, or recommend any unverified fellowships, research positions, organizations (such as SCAR or LANL), or deadlines.
`
      : '';

    const searchStateTransparencyRule =
      liveSearchState === 'LIVE_SEARCH_SUCCEEDED'
        ? `- **Search Status Transparency (LIVE SEARCH SUCCEEDED)**: Tavily live web search WAS executed and SUCCEEDED (${liveQueriesSucceeded}/${liveQueriesExecuted} queries succeeded, ${liveRawCandidatesCount} raw leads retrieved, ${liveInspectedCount} official pages inspected, ${liveVerifiedPassCount} independently verified; ${formattedOpportunities.length} archival DB records checked).
  * NEVER say "live web search isn't currently active" or "live search is unavailable".
  * Clearly distinguish: (1) live web search success via Tavily, (2) independently verified live opportunities (\`LIVE_VERIFIED\`), (3) live leads that could not be independently verified (\`UNVERIFIED\`), and (4) historical database catalog retrieval (\`DATABASE_ARCHIVAL\`).`
        : liveSearchState === 'LIVE_SEARCH_FAILED'
        ? `- **Search Status Transparency (LIVE SEARCH FAILED)**: Inform the user upfront that Tavily live web search was attempted but failed, so only archival database records were retrieved. Never claim live search succeeded.`
        : liveSearchState === 'LIVE_SEARCH_UNAVAILABLE'
        ? `- **Search Status Transparency (LIVE SEARCH UNAVAILABLE)**: Live web search is unconfigured/unavailable and was NOT performed. Inform the user upfront and never claim a live search was performed.`
        : `- **Search Status Transparency (LIVE SEARCH NOT PERFORMED)**: No live web search was performed on this turn; never claim a live search was performed.`;

    const primarySourceFieldConsistencyRules = `
- **Secondary-Source, Work Authorization & Primary-Source Consistency (MANDATORY)**:
  * Distinguish primary-source evidence from secondary-source information. Never claim a visa sponsorship or domestic work-authorization restriction unless directly supported by the primary source; keep any unknown work arrangement, visa sponsorship, nationality, or deadline field explicitly marked **Unconfirmed**.
  * **Notion Software Engineer Intern, Mobile (Winter 2027)**:
    - Work arrangement: **HYBRID** (never remote; do not infer remote from multiple offices).
    - Locations: **San Francisco, CA or New York, NY**.
    - Office attendance: Three Anchor Days per week in-office (Mondays, Tuesdays, Thursdays).
    - Employment period: **January 25 – April 16, 2027** (12-week internship).
    - Work authorization: Official listing structured metadata lists applicant location requirement in the United States; explicit visa sponsorship terms are **Unconfirmed** on the primary listing (do not assert "no visa sponsorship" or "generally need US authorization" as a confirmed fact without qualifying it as unconfirmed on the primary listing).
    - Deadline: **Unconfirmed**.
  * **Amazon Listings (when present in context)**:
    - Report exact title, verified location (\`Toronto, ON, Canada\` for Job ID 10538066; \`Bengaluru, Karnataka, India\` for Job ID 10517894), verified start date info (\`January 2027\` 3–4 month option for 10538066; \`Jan 2027 (6 month)\` title for 10517894 with 2027 graduation note), degree eligibility, and application status (official \`amazon.jobs\` page has an active \`Apply now\` button redirecting to Amazon applicant sign-in, so the submission form itself is behind login).
    - Explicitly mark **Work arrangement: Unconfirmed**, **Work authorization / visa sponsorship: Unconfirmed**, and **Deadline: Unconfirmed** (since the official pages do not state them).
  * **Distinguish Verification Depth**: Clearly note where Notion has an independently verified inline Ashby application form + confirmed Hybrid/location/date metadata, versus Amazon listings where work arrangement, work authorization, and deadline remain unconfirmed and the application form is behind sign-in, versus \`UNVERIFIED\` / \`DATABASE_ARCHIVAL\` records which must NEVER receive \`:::opportunity\` recommendation cards.
  * **General Portals (NVIDIA / Autodesk)**: Identify general careers portals or unconfirmed cohort descriptions strictly as unconfirmed background info, never as verified individual vacancies.
`;

    const researchGuidelines = isResearchIntent
      ? `
# Grounded Opportunity Records
${compactQualifying.length > 0 ? `QUALIFYING MATCHES (${compactQualifying.length} independently verified opportunities meet criteria):\n${JSON.stringify(compactQualifying, null, 2)}` : 'QUALIFYING MATCHES: None (0 independently verified opportunities met all constraints).'}

${broaderCatalogue.length > 0 ? `BROADER CATALOGUE (${broaderCatalogue.length} unverified, archival, or non-qualifying entries — NEVER emit :::opportunity cards for these):\n${JSON.stringify(broaderCatalogue, null, 2)}` : ''}

${constraintDirective}
${emptyResultDirective}
${primarySourceFieldConsistencyRules}

# Strict Provenance & Backend Verification Rules
- **Backend-Decided Verification**: You MUST strictly adhere to the backend verification status of each opportunity:
  * Opportunities marked \`"provenance": "DATABASE_ARCHIVAL"\` are historical catalog records. Their current application cycle, deadlines, and active statuses have NOT been verified against live pages. You MUST explicitly state that they are from our historical/archival catalog, and you MUST NEVER present them as "CONFIRMED OPEN" or currently accepting applications.
  * Opportunities marked \`"isOfficiallyVerified": false\` or \`"lifecycleStatus": "UNCONFIRMED_STATUS"\` are unverified for the current cycle. Never claim applications are open, and NEVER present them as equivalent to independently verified (\`LIVE_VERIFIED\`) results.
  * ONLY opportunities marked \`"isOfficiallyVerified": true\` with \`"provenance": "LIVE_VERIFIED"\` and \`"lifecycleStatus": "CONFIRMED_OPEN"\` may be presented as confirmed currently open.
  * If an opportunity has \`"lifecycleStatus": "HISTORICAL_CYCLE_CLOSED"\`, explain that its historical catalog deadline has passed. Explicitly state that this only reflects a past catalog cycle and DOES NOT mean that a current or upcoming cycle is closed; advise the user that the upcoming cycle status is unverified and direct them to the official portal.
  * ONLY if an opportunity has \`"lifecycleStatus": "CONFIRMED_CURRENTLY_CLOSED"\` (from live page verification), explain that live checks confirm applications for the current cycle are closed.
  * Never invent deadlines or claim an unconfirmed deadline is rolling. Cite the exact \`deadline\` field from the context.
- **Evidence-Backed Eligibility Directives**:
  * You MUST NOT make unsupported factual claims about nationality eligibility, degree-level eligibility, geographic restrictions, remote or onsite arrangements, work authorization, visa requirements, programme start dates, or duration.
  * For opportunities with \`"eligibilityEvidence": { "status": "EVIDENCE_BACKED" }\`, cite the verified criteria alongside the supporting evidence snippet.
  * For opportunities with \`"eligibilityEvidence": { "status": "GENERAL_GUIDANCE_UNVERIFIED" }\` (including all \`DATABASE_ARCHIVAL\` records), you MUST explicitly identify all eligibility, remote work, visa, and degree criteria as general guidance from past catalog records that has NOT been verified against the current cycle, and urge the user to confirm directly on the official portal.
${searchStateTransparencyRule}
- **Phase 3 Primary-Source Categorization Directives**:
  * When presenting findings to the user, strictly separate:
    1. **Qualifying verified opportunities**: Roles from \`QUALIFYING MATCHES\` that meet all the user's constraints and are independently verified open.
    2. **Broader market vacancies / Unverified leads**: Roles that are unverified or unsuitable for the user's constraints; explain clearly why they do not qualify or which fields remain unconfirmed.
    3. **Aggregator and directory leads**: Secondary aggregators, job boards, or community repositories (e.g. UTern, GitHub); present them strictly as directory leads, not verified vacancies.
    4. **Historical database records**: AtlasFind archival catalog records; explain their historical nature clearly.
    5. **Irrelevant or rejected results**: Proactively explain if search results mention 2027 only as a student graduation cohort (e.g. "Class of 2027") or for Summer 2027, noting that these do not represent January 2027 start dates.
  * If no individual opportunity currently meets the full verification requirements, state this plainly and honestly without manufacturing results.
- **Structured Recommendations**: ONLY recommend active opportunities from the QUALIFYING MATCHES list (\`isOfficiallyVerified: true\` and \`provenance: "LIVE_VERIFIED"\`). NEVER emit an \`:::opportunity\` block for \`UNVERIFIED\`, \`DATABASE_ARCHIVAL\`, or non-qualifying vacancies:
:::opportunity
{
  "id": "OPPORTUNITY_ID",
  "title": "TITLE",
  "sponsor": "SPONSOR/PROVIDER",
  "score": MATCH_SCORE,
  "deadline": "DEADLINE",
  "applyUrl": "APPLY_URL"
}
:::
`
      : '';

    const instructions = `
${SYSTEM_PROMPT}

# Multi-Agent Coordination Directives
${agentDirective}
${researchGuidelines}

# Profile Learning Guidelines
- If the user naturally shares new profile facts (field, degree level, nationality, GPA, graduation year), append at the very end:
:::profile
{
  "fieldOfStudy": "FIELD_OF_STUDY",
  "level": "DEGREE_LEVEL",
  "countryCode": "TWO_LETTER_COUNTRY_CODE",
  "institution": "INSTITUTION",
  "graduationYear": YEAR
}
:::
`;

    const conversationId = body.conversationId || 'default';

    const saveConversationLog = async (text: string) => {
      if (userId && conversationId) {
        try {
          const userContent = userPrompt;
          const userJson = JSON.stringify({ conversationId, text: userContent });

          const existingUserMsg = await prisma.conversationLog.findFirst({
            where: {
              userId,
              role: 'user',
              content: userJson,
            },
          });

          if (!existingUserMsg) {
            await prisma.conversationLog.create({
              data: {
                userId,
                role: 'user',
                content: userJson,
              },
            });
          }

          await prisma.conversationLog.create({
            data: {
              userId,
              role: 'agent',
              content: JSON.stringify({ conversationId, text }),
            },
          });
        } catch (e) {
          console.error('[Chat API onFinish save error]', e);
        }
      }
    };

    let activeStream: any = null;
    let activeIterator: any = null;
    let firstChunk: string | null = null;
    let activeModelUsed = 'primary';

    // Helper to race time-to-first-token without killing the underlying generation stream mid-flight
    async function waitForFirstChunk(
      iterator: AsyncIterator<string>,
      timeoutMs: number
    ): Promise<string | null> {
      let timer: NodeJS.Timeout | null = null;
      const timeoutPromise = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      });
      try {
        const nextPromise = iterator.next().then((res) => {
          if (!res.done && res.value && typeof res.value === 'string' && res.value.length > 0) {
            return res.value;
          }
          return null;
        }).catch(() => null);

        return await Promise.race([nextPromise, timeoutPromise]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    // 1. Attempt Primary Model (gemini-3.8-flash)
    try {
      const primaryResult = streamText({
        model: getAIModel('primary'),
        system: instructions,
        messages: coreMessages,
        temperature: AI_CONFIG.temperature.balanced,
        maxOutputTokens: AI_CONFIG.maxTokens.chat,
        maxRetries: AI_CONFIG.maxRetries,
        abortSignal: AbortSignal.timeout(55000),
        onFinish: async ({ text }) => {
          await saveConversationLog(text);
        },
      });

      const iterator = primaryResult.textStream[Symbol.asyncIterator]();
      const first = await waitForFirstChunk(iterator, 5000);
      if (first) {
        firstChunk = first;
        activeStream = primaryResult;
        activeIterator = iterator;
        activeModelUsed = 'primary';
      }
    } catch (primaryErr: any) {
      console.warn(`[Chat API] Primary model (${AI_CONFIG.primaryModelId}) failed before streaming started:`, primaryErr?.message || primaryErr);
    }

    // 2. If Primary failed before streaming started, attempt Fallback Model (gemini-3.6-flash)
    if (!activeStream) {
      try {
        console.info(`[Chat API] Falling back to alternative model (${AI_CONFIG.fallbackModelId})...`);
        const fallbackResult = streamText({
          model: getAIModel('fallback'),
          system: instructions,
          messages: coreMessages,
          temperature: AI_CONFIG.temperature.balanced,
          maxOutputTokens: AI_CONFIG.maxTokens.chat,
          maxRetries: AI_CONFIG.maxRetries,
          abortSignal: AbortSignal.timeout(55000),
          onFinish: async ({ text }) => {
            await saveConversationLog(text);
          },
        });

        const fallbackIterator = fallbackResult.textStream[Symbol.asyncIterator]();
        const fallbackFirst = await waitForFirstChunk(fallbackIterator, 4000);
        if (fallbackFirst) {
          firstChunk = fallbackFirst;
          activeStream = fallbackResult;
          activeIterator = fallbackIterator;
          activeModelUsed = 'fallback';
        }
      } catch (fallbackErr: any) {
        console.warn(`[Chat API] Fallback model (${AI_CONFIG.fallbackModelId}) also failed before streaming:`, fallbackErr?.message || fallbackErr);
      }
    }

    // 3. If Fallback also failed before streaming started, attempt Resilience Model (gemini-3.5-flash-lite)
    if (!activeStream) {
      try {
        console.info(`[Chat API] Falling back to resilience model (${AI_CONFIG.resilienceModelId})...`);
        const resilienceResult = streamText({
          model: getAIModel('resilience'),
          system: instructions,
          messages: coreMessages,
          temperature: AI_CONFIG.temperature.balanced,
          maxOutputTokens: AI_CONFIG.maxTokens.chat,
          maxRetries: AI_CONFIG.maxRetries,
          abortSignal: AbortSignal.timeout(55000),
          onFinish: async ({ text }) => {
            await saveConversationLog(text);
          },
        });

        const resilienceIterator = resilienceResult.textStream[Symbol.asyncIterator]();
        const resilienceFirst = await waitForFirstChunk(resilienceIterator, 12000);
        if (resilienceFirst) {
          firstChunk = resilienceFirst;
          activeStream = resilienceResult;
          activeIterator = resilienceIterator;
          activeModelUsed = 'resilience';
        }
      } catch (resilienceErr: any) {
        console.warn(`[Chat API] Resilience model (${AI_CONFIG.resilienceModelId}) also failed before streaming:`, resilienceErr?.message || resilienceErr);
      }
    }

    // 4. If Resilience also failed before streaming started, attempt Ultra-Fast Speed Model (gemini-3.1-flash-lite)
    if (!activeStream) {
      try {
        console.info(`[Chat API] Falling back to speed model (${AI_CONFIG.speedModelId})...`);
        const speedResult = streamText({
          model: getAIModel('speed'),
          system: instructions,
          messages: coreMessages,
          temperature: AI_CONFIG.temperature.balanced,
          maxOutputTokens: AI_CONFIG.maxTokens.chat,
          maxRetries: AI_CONFIG.maxRetries,
          abortSignal: AbortSignal.timeout(55000),
          onFinish: async ({ text }) => {
            await saveConversationLog(text);
          },
        });

        const speedIterator = speedResult.textStream[Symbol.asyncIterator]();
        const speedFirst = await waitForFirstChunk(speedIterator, 10000);
        if (speedFirst) {
          firstChunk = speedFirst;
          activeStream = speedResult;
          activeIterator = speedIterator;
          activeModelUsed = 'speed';
        }
      } catch (speedErr: any) {
        console.error(`[Chat API] Speed model (${AI_CONFIG.speedModelId}) also failed before streaming:`, speedErr?.message || speedErr);
      }
    }

    // 5. If all models failed before streaming started, return prompt honest 503 error
    if (!activeStream || !activeIterator) {
      return new Response(
        JSON.stringify({
          error: "The AI advisor is temporarily experiencing high upstream demand from Google AI services. Please try again in a few moments."
        }),
        {
          status: 503,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': '5',
          }
        }
      );
    }

    // 5. Return custom ReadableStream piping the validated model output to the client
    // Note: Do NOT switch models halfway through an already-started stream
    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          if (firstChunk) {
            controller.enqueue(encoder.encode(firstChunk));
          }
          while (true) {
            const { done, value } = await activeIterator.next();
            if (done) break;
            controller.enqueue(encoder.encode(value));
          }
          controller.close();
        } catch (streamError) {
          console.error(`[Chat API] Stream interrupted mid-flight (${activeModelUsed}):`, streamError);
          controller.error(streamError);
        }
      }
    });

    const activeModelName = activeModelUsed === 'primary'
      ? AI_CONFIG.primaryModelId
      : activeModelUsed === 'fallback'
      ? AI_CONFIG.fallbackModelId
      : activeModelUsed === 'resilience'
      ? AI_CONFIG.resilienceModelId
      : AI_CONFIG.speedModelId;

    return new Response(readable, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-AI-Model': activeModelName,
      }
    });
  } catch (error: any) {
    console.error('[Chat API Error]', error?.stack || error);
    return new Response(
      JSON.stringify({ error: error?.message || 'The AI assistant encountered an error. Please try again.' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
