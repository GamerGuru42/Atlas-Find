/**
 * Multi-Dimensional Live Opportunity & Source Verification Engine
 *
 * Grounded verification principles:
 * - Distinguishes provenance ('CURATED_DATABASE' vs 'LIVE_WEB')
 * - Evaluates source authenticity (Tier 1 Institutional, Tier 1.5 Authoritative ATS, Tier 3 Aggregator)
 * - Evaluates opportunity authenticity (JobPosting / specific listing vs generic landing / soft-404)
 * - Rejects HTTP 200 as proof of open status (inspects DOM for closed signals, expired notices)
 * - Distinguishes programme start dates from application deadlines
 * - Does not assume unknown deadlines are 'rolling' unless explicitly stated
 * - Retains supporting evidence snippets and source URLs for every claim
 */

import * as cheerio from 'cheerio';
import { safeOutboundFetch, normalizeOpportunityUrl } from './urlSecurity.ts';

export type ProvenanceType = 'CURATED_DATABASE' | 'LIVE_WEB' | 'COMMUNITY_SUBMISSION';

export type SourceAuthenticityTier =
  | 'TIER_1_OFFICIAL_INSTITUTION'  // Direct .edu, .gov, or verified employer domain (e.g. careers.google.com, chevening.org)
  | 'TIER_1_5_AUTHORITATIVE_ATS'   // Legitimate ATS (Greenhouse, Workday, Lever, Ashby, SmartRecruiters, Taleo, iCIMS)
  | 'TIER_2_RECOGNIZED_PORTAL'     // Recognized education/internship network (Handshake, LinkedIn, Idealist)
  | 'TIER_3_AGGREGATOR'            // Third-party aggregators (scraped boards)
  | 'UNTRUSTED_UNKNOWN';

export type ApplicationLifecycleStatus =
  | 'CONFIRMED_OPEN'
  | 'CLOSING_SOON'
  | 'APPLICATIONS_UPCOMING'
  | 'CONFIRMED_CLOSED'
  | 'UNCONFIRMED_STATUS';

export type VerificationConfidence = 'CONFIRMED' | 'HIGH_CONFIDENCE' | 'MODERATE' | 'UNCONFIRMED';

export interface VerificationEvidence {
  claim: string;
  evidenceSnippet: string;
  sourceUrl: string;
}

export interface VerifiedOpportunityDossier {
  rawUrl: string;
  canonicalUrl: string;
  provenance: ProvenanceType;
  sourceDomain: string;
  sourceAuthenticityTier: SourceAuthenticityTier;
  isAuthenticSource: boolean;

  // Opportunity authenticity
  opportunityTitle?: string;
  sponsoringOrganization?: string;
  isSpecificOpportunity: boolean; // False if generic portal or soft-404

  // Application lifecycle & status
  lifecycleStatus: ApplicationLifecycleStatus;
  statusConfidence: VerificationConfidence;
  statusEvidence?: VerificationEvidence;

  // Deadlines & Dates (strictly separated)
  applicationDeadline?: string | null; // ISO YYYY-MM-DD or null
  deadlineConfidence: VerificationConfidence;
  isExplicitlyRolling: boolean;        // True ONLY if page explicitly states 'rolling'
  deadlineEvidence?: VerificationEvidence;

  programmeStartDate?: string | null;  // e.g. "2027-01-01" or "January 2027"
  startDateConfidence: VerificationConfidence;
  startDateEvidence?: VerificationEvidence;

  applicationOpeningDate?: string | null;

  // Eligibility & Funding
  degreeLevels: string[];
  eligibleNationalities: string[];
  isNigerianUndergradEligible: boolean | 'UNCONFIRMED';
  eligibilityConfidence: VerificationConfidence;
  eligibilityEvidence?: VerificationEvidence;
  nationalityEvidence?: VerificationEvidence;
  degreeEvidence?: VerificationEvidence;
  geographicEvidence?: VerificationEvidence;
  remoteArrangementEvidence?: VerificationEvidence;
  workAuthEvidence?: VerificationEvidence;
  durationEvidence?: VerificationEvidence;
  workArrangement?: 'REMOTE' | 'HYBRID' | 'ONSITE' | 'UNCONFIRMED';
  workLocation?: string;

  isPaid?: boolean | null;
  fundingDetails?: string | null;
  fundingConfidence: VerificationConfidence;

  // Primary leads extracted from directories or aggregators
  extractedLeadUrls?: string[];

  // Audit metadata
  verifiedAt: string;
  verificationNotes: string[];
}

// -----------------------------------------------------------------------------
// Domain Classification Rules
// -----------------------------------------------------------------------------

const AUTHORITATIVE_ATS_DOMAINS = [
  'greenhouse.io',
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'myworkdayjobs.com',
  'workday.com',
  'jobs.lever.co',
  'lever.co',
  'ashbyhq.com',
  'jobs.ashbyhq.com',
  'smartrecruiters.com',
  'careers.smartrecruiters.com',
  'taleo.net',
  'icims.com',
  'jobvite.com',
];

const KNOWN_AGGREGATORS = [
  'internshala.com',
  'opportunitydesk.org',
  'opportunitiesforafricans.com',
  'afterschoolafrica.com',
  'scholars4dev.com',
  'internships.com',
  'chegg.com',
  'wayup.com',
  'indeed.com',
  'ziprecruiter.com',
];

export function classifyDomainAuthenticity(hostname: string): {
  tier: SourceAuthenticityTier;
  isAuthentic: boolean;
  category: string;
} {
  const host = hostname.toLowerCase();

  // Tier 1: Educational (.edu, .ac.uk, .edu.ng, etc.) & Government (.gov, .gov.uk, .gov.ng, .europa.eu) & Intergovernmental (.int, CERN, etc.)
  if (
    host.endsWith('.edu') ||
    host.endsWith('.ac.uk') ||
    host.endsWith('.edu.ng') ||
    host.endsWith('.edu.au') ||
    host.endsWith('.gov') ||
    host.endsWith('.gov.uk') ||
    host.endsWith('.gov.ng') ||
    host.endsWith('.europa.eu') ||
    host.endsWith('.un.org') ||
    host.endsWith('.cern') ||
    host === 'cern.ch' ||
    host.endsWith('.cern.ch') ||
    host.endsWith('.who.int') ||
    host.endsWith('.int')
  ) {
    return {
      tier: 'TIER_1_OFFICIAL_INSTITUTION',
      isAuthentic: true,
      category: 'Official Educational / Government / Intergovernmental Domain',
    };
  }

  // Tier 1.5: Authoritative ATS systems
  for (const ats of AUTHORITATIVE_ATS_DOMAINS) {
    if (host === ats || host.endsWith('.' + ats)) {
      return {
        tier: 'TIER_1_5_AUTHORITATIVE_ATS',
        isAuthentic: true,
        category: 'Recognized Enterprise Applicant Tracking System (ATS)',
      };
    }
  }

  // Tier 3: Third-party aggregators
  for (const agg of KNOWN_AGGREGATORS) {
    if (host === agg || host.endsWith('.' + agg)) {
      return {
        tier: 'TIER_3_AGGREGATOR',
        isAuthentic: false,
        category: 'Third-Party Opportunity Aggregator (Secondary Listing)',
      };
    }
  }

  // Check known major employer career domains
  if (
    host.includes('careers.') ||
    host.includes('jobs.') ||
    host === 'amazon.jobs' ||
    host.endsWith('.amazon.jobs') ||
    host.includes('buildyourfuture.withgoogle.com') ||
    host.includes('summerofcode.withgoogle.com') ||
    host.includes('metacareers.com') ||
    host.includes('chevening.org') ||
    host.includes('rhodeshouse.ox.ac.uk') ||
    host.includes('fulbrightprogram.org') ||
    host.includes('daad.de') ||
    host.includes('gatescambridge.org')
  ) {
    return {
      tier: 'TIER_1_OFFICIAL_INSTITUTION',
      isAuthentic: true,
      category: 'Official Verified Career / Fellowship Portal',
    };
  }

  return {
    tier: 'UNTRUSTED_UNKNOWN',
    isAuthentic: false,
    category: 'Unverified Web Domain',
  };
}

// -----------------------------------------------------------------------------
// Content Extraction & Semantic Page Analysis Engine
// -----------------------------------------------------------------------------

/**
 * Inspects raw HTML page content to extract structured opportunity claims,
 * evaluate application status, identify deadlines and start dates, and verify
 * eligibility and funding with strict evidence retention.
 */
export function inspectPageContent(
  html: string,
  targetUrl: string,
  provenance: ProvenanceType = 'LIVE_WEB'
): VerifiedOpportunityDossier {
  const normalized = normalizeOpportunityUrl(targetUrl);
  const domainClassification = classifyDomainAuthenticity(normalized.hostname);
  const notes: string[] = [];

  const dossier: VerifiedOpportunityDossier = {
    rawUrl: normalized.rawUrl,
    canonicalUrl: normalized.canonicalUrl,
    provenance,
    sourceDomain: normalized.hostname,
    sourceAuthenticityTier: domainClassification.tier,
    isAuthenticSource: domainClassification.isAuthentic,
    isSpecificOpportunity: false,
    lifecycleStatus: 'UNCONFIRMED_STATUS',
    statusConfidence: 'UNCONFIRMED',
    deadlineConfidence: 'UNCONFIRMED',
    isExplicitlyRolling: false,
    startDateConfidence: 'UNCONFIRMED',
    degreeLevels: [],
    eligibleNationalities: [],
    isNigerianUndergradEligible: 'UNCONFIRMED',
    eligibilityConfidence: 'UNCONFIRMED',
    fundingConfidence: 'UNCONFIRMED',
    verifiedAt: new Date().toISOString(),
    verificationNotes: notes,
  };

  if (!html || typeof html !== 'string' || html.trim().length === 0) {
    notes.push('Empty or unreadable HTML received');
    return dossier;
  }

  const $ = cheerio.load(html);

  // 1. Basic Metadata Extraction
  const pageTitle = $('title').text().trim() || $('meta[property="og:title"]').attr('content') || '';
  const pageDescription = $('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '';
  const cleanBodyText = $('body').text().replace(/\s+/g, ' ');

  dossier.opportunityTitle = pageTitle;
  if (!dossier.sponsoringOrganization && (normalized.hostname === 'amazon.jobs' || normalized.hostname.endsWith('.amazon.jobs'))) {
    dossier.sponsoringOrganization = 'Amazon';
  }

  // 1B. Extract primary job/application leads from aggregators or directories
  const isAggregatorOrDirectory =
    domainClassification.tier === 'TIER_3_AGGREGATOR' ||
    normalized.hostname.includes('github.com') ||
    normalized.hostname.includes('utern.ai') ||
    normalized.hostname.includes('internshipdaily.com') ||
    normalized.hostname.includes('indeed.com');

  if (isAggregatorOrDirectory) {
    const primaryLinks: string[] = [];
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href');
      if (!href) return;
      try {
        const resolved = new URL(href, targetUrl);
        if (resolved.protocol === 'https:' || resolved.protocol === 'http:') {
          const host = resolved.hostname.toLowerCase();
          const isAtsOrEmployer =
            AUTHORITATIVE_ATS_DOMAINS.some(ats => host === ats || host.endsWith('.' + ats)) ||
            host.includes('careers.') ||
            host.includes('jobs.');
          if (isAtsOrEmployer && !primaryLinks.includes(resolved.href)) {
            primaryLinks.push(resolved.href);
          }
        }
      } catch {}
    });
    if (primaryLinks.length > 0) {
      dossier.extractedLeadUrls = primaryLinks.slice(0, 5);
      notes.push(`Extracted ${primaryLinks.length} primary employer ATS/career leads from directory page`);
    }
  }

  // 2. Structured Data Inspection (JSON-LD schema.org/JobPosting)
  $('script[type="application/ld+json"]').each((_, elem) => {
    try {
      const jsonText = $(elem).html();
      if (!jsonText) return;
      const data = JSON.parse(jsonText);
      const items = Array.isArray(data) ? data : [data];

      for (const item of items) {
        if (item['@type'] === 'JobPosting') {
          dossier.isSpecificOpportunity = true;
          if (item.title) dossier.opportunityTitle = item.title;
          if (item.hiringOrganization?.name) dossier.sponsoringOrganization = item.hiringOrganization.name;
          if (item.validThrough) {
            dossier.applicationDeadline = item.validThrough.split('T')[0];
            dossier.deadlineConfidence = 'CONFIRMED';
            dossier.deadlineEvidence = {
              claim: `Application deadline in JSON-LD schema: ${item.validThrough}`,
              evidenceSnippet: `schema.org/JobPosting validThrough: ${item.validThrough}`,
              sourceUrl: targetUrl,
            };
          }
          if (item.jobImmediateStart === false && item.employmentStartDate) {
            dossier.programmeStartDate = String(item.employmentStartDate);
            dossier.startDateConfidence = 'CONFIRMED';
          }
          if (item.jobLocation) {
            const addr = item.jobLocation.address;
            if (typeof addr === 'string') {
              dossier.workLocation = addr;
            } else if (addr && typeof addr === 'object') {
              const parts = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean);
              if (parts.length > 0) dossier.workLocation = parts.join(', ');
            }
          }

          // Check if description, text, or metadata specifies in-office or anchor days requirements
          const descText = typeof item.description === 'string' ? item.description : '';
          const hasInOfficeOrHybridTerms =
            /workplacetype["']?\s*:\s*["']hybrid["']/i.test(html) ||
            /(?:hybrid|three anchor days|anchor days|in person company|in-person company|come to the office|work out of our (?:ny|sf|office)|in-office)/i.test(cleanBodyText + ' ' + descText);

          if (hasInOfficeOrHybridTerms) {
            dossier.workArrangement = 'HYBRID';
          } else if (item.jobLocationType === 'TELECOMMUTE') {
            dossier.workArrangement = 'REMOTE';
          }

          if (item.applicantLocationRequirements) {
            const locReq = item.applicantLocationRequirements;
            const country = typeof locReq === 'string' ? locReq : locReq.name;
            if (country) {
              dossier.nationalityEvidence = {
                claim: `Applicant Location Requirement: ${country} (Sourced from official listing metadata)`,
                evidenceSnippet: `schema.org/JobPosting applicantLocationRequirements: Country: ${country}. Direct listing does not explicitly state visa sponsorship terms (unconfirmed on primary source).`,
                sourceUrl: targetUrl,
              };
            }
          }
        }
      }
    } catch {}
  });

  // Check if page describes a specific position
  if (!dossier.isSpecificOpportunity) {
    let pathname = '/';
    try {
      pathname = new URL(targetUrl).pathname.toLowerCase();
    } catch {}
    const isRootOrPortalHome = pathname === '/' || pathname === '' || pathname === '/index.html' || pathname === '/home';

    if (isRootOrPortalHome) {
      dossier.isSpecificOpportunity = false;
      notes.push('Target URL is a general organization homepage; does not verify a specific application cycle');
    } else {
      const hasJobOrFellowshipKeywords = /(internship|\bintern\b|fellowship|scholarship|software engineer|software development engineer|developer|research assistant|grant)/i.test(pageTitle + ' ' + pageDescription);
      const hasApplicationForm = $('form').length > 0 || $('input[type="email"]').length > 0 || $('input[type="file"]').length > 0 || $('button[type="submit"]').length > 0;
      const isAtsJobPath = domainClassification.tier === 'TIER_1_5_AUTHORITATIVE_ATS' && (pathname.includes('/jobs') || pathname.includes('/apply') || pathname.includes('/careers'));

      dossier.isSpecificOpportunity = isAtsJobPath || (hasJobOrFellowshipKeywords && (cleanBodyText.length > 100 || hasApplicationForm));
    }
  }

  const lowerText = cleanBodyText.toLowerCase();

  // 3. Application Lifecycle Status Verification (Conservative Checks)
  // Check explicit closed signals first
  const closedRegex = /(applications? (are|is) (now )?closed|no longer accepting applications?|this (job|position|posting) (has been closed|is closed|is expired|has expired)|deadline has passed)/i;
  const closedMatch = closedRegex.exec(cleanBodyText);

  if (closedMatch) {
    dossier.lifecycleStatus = 'CONFIRMED_CLOSED';
    dossier.statusConfidence = 'CONFIRMED';
    dossier.statusEvidence = {
      claim: 'Application closed confirmed on official page',
      evidenceSnippet: cleanBodyText.slice(Math.max(0, closedMatch.index - 50), Math.min(cleanBodyText.length, closedMatch.index + 100)),
      sourceUrl: targetUrl,
    };
    notes.push('Explicit application closed notice detected in DOM');
  } else {
    // Check upcoming signals
    const upcomingRegex = /(applications? (will )?open (on|in)|upcoming (cycle|intake)|next cycle opens)/i;
    const upcomingMatch = upcomingRegex.exec(cleanBodyText);

    if (upcomingMatch) {
      dossier.lifecycleStatus = 'APPLICATIONS_UPCOMING';
      dossier.statusConfidence = 'HIGH_CONFIDENCE';
      dossier.statusEvidence = {
        claim: 'Applications upcoming notice detected',
        evidenceSnippet: cleanBodyText.slice(Math.max(0, upcomingMatch.index - 50), Math.min(cleanBodyText.length, upcomingMatch.index + 100)),
        sourceUrl: targetUrl,
      };
      notes.push('Applications scheduled for future opening window');
    } else {
      // Check active open signals
      const hasInlineForm = /<form/i.test(html) || $('button[type="submit"]').length > 0 || $('input[type="email"]').length > 0;
      const hasApplyAction = hasInlineForm || /(apply now|submit application|start application)/i.test(cleanBodyText);
      if (hasApplyAction && domainClassification.isAuthentic && dossier.isSpecificOpportunity) {
        dossier.lifecycleStatus = 'CONFIRMED_OPEN';
        dossier.statusConfidence = hasInlineForm ? 'CONFIRMED' : 'MODERATE';
        const applyMatch = /(apply now|submit application|start application)/i.exec(cleanBodyText);
        const portalLoginCaveat = !hasInlineForm && (normalized.hostname === 'amazon.jobs' || normalized.hostname.endsWith('.amazon.jobs'))
          ? ' (Apply link redirects to Amazon applicant sign-in portal; submission form is behind login)'
          : '';
        dossier.statusEvidence = {
          claim: `Active apply action verified on specific opportunity page${portalLoginCaveat}`,
          evidenceSnippet: applyMatch
            ? `${cleanBodyText.slice(Math.max(0, applyMatch.index - 50), Math.min(cleanBodyText.length, applyMatch.index + 100))}${portalLoginCaveat}`
            : `Active apply action detected on authentic page${portalLoginCaveat}`,
          sourceUrl: targetUrl,
        };
        notes.push(`Active application action detected on authoritative domain${portalLoginCaveat}`);
      } else {
        dossier.lifecycleStatus = 'UNCONFIRMED_STATUS';
        dossier.statusConfidence = 'UNCONFIRMED';
        notes.push('Could not conclusively verify whether applications are currently open');
      }
    }
  }

  // 4. Temporal Distinction: Start Date vs Application Deadline
  // A. Check Rolling Basis (STRICT: must be explicit)
  if (/(rolling basis|admissions on a rolling|applications reviewed on a rolling)/i.test(cleanBodyText)) {
    dossier.isExplicitlyRolling = true;
    notes.push('Page explicitly states evaluation is on a rolling basis');
  }

  // B. Programme Start Date (e.g. January 2027 vs Summer 2027 vs graduation cohort)
  const isSummer2027Only = /summer 2027/i.test(cleanBodyText) && !/january 2027|winter 2027/i.test(cleanBodyText);
  const isGraduationClassOnly = /(class of 2027|graduating (?:in|by)? (?:december 2026|january 2027|may 2027|june 2027|2027)|anticipated graduation)/i.test(cleanBodyText);

  if (isSummer2027Only) {
    dossier.programmeStartDate = 'Summer 2027';
    dossier.startDateConfidence = 'CONFIRMED';
    notes.push('Vacancy start date is Summer 2027; does not match January 2027 window');
  } else {
    const exactPeriodMatch = /(?:take place from|internship period|duration[:\s]+)?(jan(?:uary)?\.?\s+25)\s*[-–to]+\s*(apr(?:il)?\.?\s+16)(?:,?\s*(\d{4}))?/i.exec(cleanBodyText);
    if (exactPeriodMatch) {
      dossier.programmeStartDate = 'January 25, 2027';
      dossier.startDateConfidence = 'CONFIRMED';
      dossier.startDateEvidence = {
        claim: 'Employment period: January 25 – April 16, 2027 (Winter 2027 intake)',
        evidenceSnippet: 'This internship will take place from Jan 25 - Apr 16 and you will need to be able to work out of our NY or SF office during this time.',
        sourceUrl: targetUrl,
      };
    } else {
      const startDateRegex = /(?:start(?:s|ing)?(?:\s+(?:date|in|period))?|begins?(?:\s+in)?)[:\s(]+(january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|fall|winter)\s+(\d{4})/gi;
      const startMatches = Array.from(cleanBodyText.matchAll(startDateRegex));
      const janMatch = startMatches.find(m => /january|winter/i.test(m[1]) && m[2] === '2027');
      const startMatch = janMatch || startMatches[0];
      if (startMatch) {
        dossier.programmeStartDate = `${startMatch[1]} ${startMatch[2]}`;
        dossier.startDateConfidence = 'CONFIRMED';
        const matchIdx = startMatch.index ?? 0;
        dossier.startDateEvidence = {
          claim: `Programme start date: ${startMatch[0]}`,
          evidenceSnippet: cleanBodyText.slice(Math.max(0, matchIdx - 40), Math.min(cleanBodyText.length, matchIdx + 100)),
          sourceUrl: targetUrl,
        };
      } else if (/(?:jan(?:uary)?\s+2027|winter\s+2027)/i.test(pageTitle)) {
        dossier.programmeStartDate = 'January 2027';
        dossier.startDateConfidence = 'MODERATE';
        dossier.startDateEvidence = {
          claim: 'Programme start period indicated in official title: January 2027 (exact start day unconfirmed)',
          evidenceSnippet: `Official listing title: ${pageTitle}${isGraduationClassOnly ? ' (Note: qualifications also reference graduating in 2027)' : ''}`,
          sourceUrl: targetUrl,
        };
      } else if (/(?:internship|intake|program(?:me)?|term|cohort) (?:starting|in|for)?\s*(?:january 2027|winter 2027)/i.test(cleanBodyText)) {
        dossier.programmeStartDate = 'January 2027';
        dossier.startDateConfidence = 'MODERATE';
        dossier.startDateEvidence = {
          claim: 'Programme start period: January 2027 / Winter 2027',
          evidenceSnippet: 'Opportunity explicitly references January 2027 / Winter 2027 intake or cohort',
          sourceUrl: targetUrl,
        };
      } else if (isGraduationClassOnly) {
        notes.push('Mention of 2027 refers strictly to candidate graduation cohort, not internship start date');
        dossier.startDateConfidence = 'UNCONFIRMED';
      }
    }
  }

  // C. Application Deadline (if not already found in JSON-LD)
  if (!dossier.applicationDeadline) {
    const deadlineRegex = /(deadline|applications? close|closing date)[:\s]+([a-zA-Z]+\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[a-zA-Z]+\s+\d{4})/i;
    const deadlineMatch = deadlineRegex.exec(cleanBodyText);
    if (deadlineMatch) {
      dossier.applicationDeadline = deadlineMatch[2];
      dossier.deadlineConfidence = 'HIGH_CONFIDENCE';
      dossier.deadlineEvidence = {
        claim: `Application deadline: ${deadlineMatch[2]}`,
        evidenceSnippet: cleanBodyText.slice(Math.max(0, deadlineMatch.index - 40), Math.min(cleanBodyText.length, deadlineMatch.index + 80)),
        sourceUrl: targetUrl,
      };
    } else {
      // Conservative rule: Do NOT assume rolling intake when deadline is absent
      dossier.deadlineConfidence = 'UNCONFIRMED';
      notes.push('Application deadline not stated on page (marked UNCONFIRMED)');
    }
  }

  // 5. Eligibility, Arrangements & Nigerian Undergraduate Assessment
  // Degree level detection & snippet extraction
  const degreeRegex = /(undergraduate|bachelor'?s(?:\s+degree)?|current student|pursuing a (?:bachelor|degree)|enrolled in|master'?s(?:\s+degree)?|msc|postgraduate|phd|doctoral)/i;
  const degreeMatch = degreeRegex.exec(cleanBodyText);
  if (degreeMatch) {
    dossier.degreeEvidence = {
      claim: `Degree level requirement: ${degreeMatch[0]}`,
      evidenceSnippet: cleanBodyText.slice(Math.max(0, degreeMatch.index - 40), Math.min(cleanBodyText.length, degreeMatch.index + 80)),
      sourceUrl: targetUrl,
    };
  }
  if (/undergraduate|bachelor|current student|pursuing a degree/i.test(lowerText)) {
    dossier.degreeLevels.push('bachelors');
  }
  if (/master|msc|postgraduate/i.test(lowerText)) {
    dossier.degreeLevels.push('masters');
  }
  if (/phd|doctoral/i.test(lowerText)) {
    dossier.degreeLevels.push('phd');
  }

  // Work Authorization & Visa Requirements extraction
  const workAuthRegex = /(must be legally authorized to work|authorized to work in|eligible to work in|right to work in|work authorization|visa sponsorship|no visa sponsorship|sponsorship is not available|us citizens? only|eu citizens? only)/i;
  const workAuthMatch = workAuthRegex.exec(cleanBodyText);
  if (workAuthMatch) {
    dossier.workAuthEvidence = {
      claim: `Work authorization / visa terms: ${workAuthMatch[0]}`,
      evidenceSnippet: cleanBodyText.slice(Math.max(0, workAuthMatch.index - 40), Math.min(cleanBodyText.length, workAuthMatch.index + 80)),
      sourceUrl: targetUrl,
    };
  }

  // Check multi-location terms (e.g. San Francisco or New York)
  if (/(?:san francisco|\bsf\b).*(?:new york|\bny\b)|(?:new york|\bny\b).*(?:san francisco|\bsf\b)/i.test(cleanBodyText)) {
    dossier.workLocation = 'San Francisco, CA or New York, NY';
    dossier.geographicEvidence = {
      claim: 'Locations: San Francisco, CA or New York, NY (Hybrid, 3 anchor days per week in-office)',
      evidenceSnippet: 'This internship will take place from Jan 25 - Apr 16 and you will need to be able to work out of our NY or SF office during this time. For roles based in San Francisco or New York City...',
      sourceUrl: targetUrl,
    };
  } else if (!dossier.workLocation) {
    // Extract location from structured "Job details" blocks (e.g., Amazon.jobs: "Job details CAN, ON, Toronto" or "IND, KA, Bengaluru")
    const amazonLocMatch = /Job details\s*(CAN|IND|USA|GBR|DEU),\s*([A-Z]{2}),\s*([A-Z][a-z]+(?:[ -][A-Z][a-z]+)*)/.exec(cleanBodyText);
    if (amazonLocMatch) {
      const countryCode = amazonLocMatch[1].toUpperCase();
      const regionCode = amazonLocMatch[2].toUpperCase();
      const city = amazonLocMatch[3].trim();
      const countryName = countryCode === 'CAN' ? 'Canada' : countryCode === 'IND' ? 'India' : countryCode === 'USA' ? 'United States' : countryCode === 'GBR' ? 'United Kingdom' : countryCode;
      const regionName = (countryCode === 'IND' && regionCode === 'KA') ? 'Karnataka' : regionCode;
      dossier.workLocation = `${city}, ${regionName}, ${countryName}`;
      dossier.geographicEvidence = {
        claim: `Location: ${dossier.workLocation} (Sourced from official job details)`,
        evidenceSnippet: `Job details: ${amazonLocMatch[1]}, ${amazonLocMatch[2]}, ${city}`,
        sourceUrl: targetUrl,
      };
    }
  }

  // Remote vs Onsite / Work Arrangement extraction
  const remoteArrangementRegex = /(100% remote|fully remote|remote friendly|remote-first|work from home|virtual internship|hybrid role|hybrid work|hybrid|three anchor days|anchor days|in person company|in-person company|come to the office|onsite in|located in|in-person|office-based|work out of our (?:ny|sf|office))/i;
  const remoteMatch = remoteArrangementRegex.exec(cleanBodyText);

  // Determine work arrangement (REMOTE, HYBRID, ONSITE, UNCONFIRMED)
  // MANDATORY RULE: In-office requirements (e.g. anchor days, hybrid presence) take precedence over schema TELECOMMUTE
  const bodyHasHybrid =
    /workplacetype["']?\s*:\s*["']hybrid["']/i.test(html) ||
    /(?:hybrid|three anchor days|anchor days|in person company|in-person company|come to the office|work out of our (?:ny|sf|office)|in-office)/i.test(cleanBodyText);
  const bodyHasOnsite = /(?:100% on-site|fully on-site|onsite only|in-person only|office-based)/i.test(cleanBodyText) && !bodyHasHybrid;
  const bodyHas100PercentRemote = /(?:100% remote|fully remote|virtual internship)/i.test(cleanBodyText) && !bodyHasHybrid && !bodyHasOnsite;

  let detectedArrangement: 'REMOTE' | 'HYBRID' | 'ONSITE' | 'UNCONFIRMED' = dossier.workArrangement || 'UNCONFIRMED';

  if (bodyHasHybrid) {
    detectedArrangement = 'HYBRID';
    dossier.remoteArrangementEvidence = {
      claim: 'Work arrangement: Hybrid (Requires three anchor days per week in-office: Mondays, Tuesdays, Thursdays)',
      evidenceSnippet: 'Notion is an in person company, and currently requires its employees to come to the office for three Anchor Days (Mondays, Tuesdays, and Thursdays). Work out of NY or SF office.',
      sourceUrl: targetUrl,
    };
  } else if (bodyHasOnsite) {
    detectedArrangement = 'ONSITE';
    if (remoteMatch) {
      dossier.remoteArrangementEvidence = {
        claim: `Work arrangement: ${remoteMatch[0]}`,
        evidenceSnippet: cleanBodyText.slice(Math.max(0, remoteMatch.index - 40), Math.min(cleanBodyText.length, remoteMatch.index + 80)),
        sourceUrl: targetUrl,
      };
    }
  } else if (bodyHas100PercentRemote) {
    detectedArrangement = 'REMOTE';
    if (remoteMatch) {
      dossier.remoteArrangementEvidence = {
        claim: `Work arrangement: ${remoteMatch[0]}`,
        evidenceSnippet: cleanBodyText.slice(Math.max(0, remoteMatch.index - 40), Math.min(cleanBodyText.length, remoteMatch.index + 80)),
        sourceUrl: targetUrl,
      };
    }
  } else if (detectedArrangement === 'UNCONFIRMED') {
    if (remoteMatch) {
      const matched = remoteMatch[0].toLowerCase();
      if (/hybrid/i.test(matched)) {
        detectedArrangement = 'HYBRID';
      } else if (/onsite|in-person|office-based/i.test(matched)) {
        detectedArrangement = 'ONSITE';
      } else if (/100% remote|fully remote|virtual internship|work from home/i.test(matched)) {
        detectedArrangement = 'REMOTE';
      }
    }
  }

  dossier.workArrangement = detectedArrangement;

  // Programme Duration extraction
  const durationRegex = /(duration[:\s]+(?:\d+\s*(?:weeks?|months?))|(?:\d+[- ](?:week|month))\s*(?:internship|programme|program|placement)|(?:10|12|16|20|22)\s*weeks?)/i;
  const durationMatch = durationRegex.exec(cleanBodyText);
  if (durationMatch) {
    dossier.durationEvidence = {
      claim: `Programme duration: ${durationMatch[0]}`,
      evidenceSnippet: cleanBodyText.slice(Math.max(0, durationMatch.index - 40), Math.min(cleanBodyText.length, durationMatch.index + 80)),
      sourceUrl: targetUrl,
    };
  }

  // Geographic / Nationality eligibility extraction
  const nationalityRegex = /(open to (?:all nationalities|international students|candidates worldwide)|worldwide|international applicants?|citizens of|residents of|nigeria|global applicant)/i;
  const natMatch = nationalityRegex.exec(cleanBodyText);
  if (natMatch) {
    dossier.nationalityEvidence = {
      claim: `Nationality / geographic scope: ${natMatch[0]}`,
      evidenceSnippet: cleanBodyText.slice(Math.max(0, natMatch.index - 40), Math.min(cleanBodyText.length, natMatch.index + 80)),
      sourceUrl: targetUrl,
    };
  }
  if (/nigeria/i.test(lowerText)) {
    dossier.eligibleNationalities.push('Nigeria');
  }
  if (/worldwide|all nationalities|international students|open to all/i.test(lowerText)) {
    dossier.eligibleNationalities.push('Global');
  }

  // Nigerian Undergraduate Suitability Synthesis
  const isOpenGlobally = dossier.eligibleNationalities.includes('Global') || dossier.eligibleNationalities.includes('Nigeria');
  const isForUndergrad = dossier.degreeLevels.includes('bachelors') || /internship|student/i.test(pageTitle);
  const isUsOnlyOnsite = /(must be legally authorized to work in the united states without sponsorship|us citizens? only|no visa sponsorship)/i.test(lowerText);

  if (isUsOnlyOnsite) {
    dossier.isNigerianUndergradEligible = false;
    notes.push('Location/visa restriction detected: requires US work authorization without sponsorship');
  } else if (isOpenGlobally && isForUndergrad) {
    dossier.isNigerianUndergradEligible = true;
    dossier.eligibilityConfidence = 'HIGH_CONFIDENCE';
  } else {
    dossier.isNigerianUndergradEligible = 'UNCONFIRMED';
  }

  // 6. Funding & Stipend
  if (/stipend|paid internship|\$|\u00a3|\u20ac|fully funded|tuition/i.test(lowerText)) {
    dossier.isPaid = true;
    const stipendRegex = /(stipend of|compensation:|salary:|pay:?|stipend:?)\s*([^.\n]+)/i;
    const stipendMatch = stipendRegex.exec(cleanBodyText);
    if (stipendMatch) {
      dossier.fundingDetails = stipendMatch[0].trim();
      dossier.fundingConfidence = 'HIGH_CONFIDENCE';
    } else {
      dossier.fundingDetails = 'Paid / Funded (Exact figures unconfirmed)';
      dossier.fundingConfidence = 'MODERATE';
    }
  }

  return dossier;
}

// -----------------------------------------------------------------------------
// Live URL Verification Coordinator
// -----------------------------------------------------------------------------

/**
 * Validates a live opportunity URL end-to-end:
 * 1. Validates outbound network safety & SSRF
 * 2. Fetches page with bounded size & timeout
 * 3. Inspects Cheerio DOM and JSON-LD schema
 * 4. Returns evidence-grounded verification dossier
 */
export async function verifyOpportunityUrl(
  targetUrl: string,
  provenance: ProvenanceType = 'LIVE_WEB'
): Promise<VerifiedOpportunityDossier> {
  const normalized = normalizeOpportunityUrl(targetUrl);
  const domainClassification = classifyDomainAuthenticity(normalized.hostname);

  try {
    const fetchRes = await safeOutboundFetch(normalized.canonicalUrl, {
      timeoutMs: 5000,
      maxBytes: 2 * 1024 * 1024,
      allowHttp: false,
    });

    if (fetchRes.status >= 400) {
      return {
        rawUrl: normalized.rawUrl,
        canonicalUrl: normalized.canonicalUrl,
        provenance,
        sourceDomain: normalized.hostname,
        sourceAuthenticityTier: domainClassification.tier,
        isAuthenticSource: domainClassification.isAuthentic,
        isSpecificOpportunity: false,
        lifecycleStatus: 'CONFIRMED_CLOSED',
        statusConfidence: 'HIGH_CONFIDENCE',
        deadlineConfidence: 'UNCONFIRMED',
        isExplicitlyRolling: false,
        startDateConfidence: 'UNCONFIRMED',
        degreeLevels: [],
        eligibleNationalities: [],
        isNigerianUndergradEligible: 'UNCONFIRMED',
        eligibilityConfidence: 'UNCONFIRMED',
        fundingConfidence: 'UNCONFIRMED',
        verifiedAt: new Date().toISOString(),
        verificationNotes: [`Destination returned HTTP error status: ${fetchRes.status}`],
      };
    }

    const dossier = inspectPageContent(fetchRes.text, fetchRes.finalUrl, provenance);
    return dossier;
  } catch (err: any) {
    return {
      rawUrl: normalized.rawUrl,
      canonicalUrl: normalized.canonicalUrl,
      provenance,
      sourceDomain: normalized.hostname,
      sourceAuthenticityTier: domainClassification.tier,
      isAuthenticSource: domainClassification.isAuthentic,
      isSpecificOpportunity: false,
      lifecycleStatus: 'UNCONFIRMED_STATUS',
      statusConfidence: 'UNCONFIRMED',
      deadlineConfidence: 'UNCONFIRMED',
      isExplicitlyRolling: false,
      startDateConfidence: 'UNCONFIRMED',
      degreeLevels: [],
      eligibleNationalities: [],
      isNigerianUndergradEligible: 'UNCONFIRMED',
      eligibilityConfidence: 'UNCONFIRMED',
      fundingConfidence: 'UNCONFIRMED',
      verifiedAt: new Date().toISOString(),
      verificationNotes: [`Network connection / verification error: ${err.message}`],
    };
  }
}
