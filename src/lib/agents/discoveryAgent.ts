/**
 * Agent A: Discovery Assistant
 *
 * Converts natural-language opportunity search requests into structured query parameters,
 * queries the verified opportunity database, and returns grounded, verified recommendations.
 */

export interface StructuredDiscoveryQuery {
  types?: string[];
  disciplines?: string[];
  hostCountries?: string[];
  eligibleNationality?: string;
  fundingTypes?: string[];
  startDateFrom?: Date;
  startDateTo?: Date;
  deadlineAfter?: Date;
  isPaid?: boolean;
  degreeLevels?: string[];
  rawKeywords?: string[];
  languages?: string[];
  isRemote?: boolean;
  timingLabel?: string;
  primarySubject?: string;
}

/**
 * Parses natural-language search query into structured search filters
 * Supports complex queries including "internships starting in January 2027"
 * and "quantum computing PhD research fellowships in Antarctica starting in February 2027"
 */
export function parseNaturalLanguageSearch(prompt: string): StructuredDiscoveryQuery {
  const text = prompt.toLowerCase();
  const query: StructuredDiscoveryQuery = {
    types: [],
    disciplines: [],
    hostCountries: [],
    fundingTypes: [],
    degreeLevels: [],
    rawKeywords: [],
    languages: [],
    isRemote: false,
  };

  // 1. Opportunity Types (STRICT: preserve fellowships, scholarships, grants, and internships)
  if (text.includes('fellowship') || text.includes('fellow')) {
    query.types!.push('FELLOWSHIP');
  }
  if (text.includes('scholarship') || text.includes('scholar')) {
    query.types!.push('SCHOLARSHIP');
  }
  if (text.includes('internship') || text.includes('intern')) {
    query.types!.push('INTERNSHIP');
  }
  if (text.includes('grant')) {
    query.types!.push('GRANT');
  }
  if (text.includes('research')) {
    query.types!.push('RESEARCH');
  }

  // 2. Timing / Intake Constraints (supports specific months + year, e.g. February 2027, January 2027)
  const monthMap: Record<string, { startMonth: number; endDay: number }> = {
    january: { startMonth: 0, endDay: 31 },
    february: { startMonth: 1, endDay: 28 },
    march: { startMonth: 2, endDay: 31 },
    april: { startMonth: 3, endDay: 30 },
    may: { startMonth: 4, endDay: 31 },
    june: { startMonth: 5, endDay: 30 },
    july: { startMonth: 6, endDay: 31 },
    august: { startMonth: 7, endDay: 31 },
    september: { startMonth: 8, endDay: 30 },
    october: { startMonth: 9, endDay: 31 },
    november: { startMonth: 10, endDay: 30 },
    december: { startMonth: 11, endDay: 31 },
  };

  const monthRegex = /(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})/i;
  const monthMatch = text.match(monthRegex);

  const seasonRegex = /(winter|spring|summer|fall|autumn)\s+(\d{4})/i;
  const seasonMatch = text.match(seasonRegex);

  if (monthMatch) {
    const monthName = monthMatch[1].toLowerCase();
    const year = parseInt(monthMatch[2], 10);
    const mInfo = monthMap[monthName];
    if (mInfo) {
      const startIso = `${year}-${String(mInfo.startMonth + 1).padStart(2, '0')}-01T00:00:00.000Z`;
      const endIso = `${year}-${String(mInfo.startMonth + 1).padStart(2, '0')}-${String(mInfo.endDay).padStart(2, '0')}T23:59:59.000Z`;
      query.startDateFrom = new Date(startIso);
      query.startDateTo = new Date(endIso);
      query.timingLabel = `${monthName.charAt(0).toUpperCase() + monthName.slice(1)} ${year}`;
    }
  } else if (seasonMatch) {
    const seasonName = seasonMatch[1].charAt(0).toUpperCase() + seasonMatch[1].slice(1).toLowerCase();
    const year = parseInt(seasonMatch[2], 10);
    query.startDateFrom = new Date(`${year}-01-01T00:00:00.000Z`);
    query.startDateTo = new Date(`${year}-12-31T23:59:59.000Z`);
    query.timingLabel = `${seasonName} ${year}`;
  } else if (text.includes('2027')) {
    query.startDateFrom = new Date('2027-01-01T00:00:00.000Z');
    query.startDateTo = new Date('2027-12-31T23:59:59.000Z');
    query.timingLabel = '2027';
  }

  // 3. Disciplines & Specialized Technical Subjects (ordered from most specific to broadest)
  const disciplineMap: Record<string, string[]> = {
    'quantum computing': ['Quantum Computing', 'Physics', 'STEM'],
    'quantum': ['Quantum Computing', 'Physics', 'STEM'],
    'artificial intelligence': ['Artificial Intelligence', 'Computer Science', 'STEM'],
    'machine learning': ['Machine Learning', 'Computer Science', 'STEM'],
    'cybersecurity': ['Cybersecurity', 'Computer Science', 'STEM'],
    'data science': ['Data Science', 'Computer Science', 'STEM'],
    'software engineering': ['Software Engineering', 'Computer Science', 'STEM'],
    'computer science': ['Computer Science', 'Software Engineering', 'STEM'],
    'robotics': ['Robotics', 'Engineering', 'STEM'],
    'bioinformatics': ['Bioinformatics', 'STEM'],
    'biotechnology': ['Biotechnology', 'STEM'],
    'physics': ['Physics', 'STEM'],
    'mathematics': ['Mathematics', 'STEM'],
    'engineering': ['Engineering', 'STEM'],
    'public health': ['Public Health', 'Medicine'],
    'economics': ['Economics', 'Business'],
    'business': ['Business', 'Economics', 'MBA'],
    'public policy': ['Public Policy', 'International Relations'],
    'environmental': ['Environmental Science', 'Climate Change'],
    'climate': ['Environmental Science', 'Climate Change'],
  };

  for (const [key, values] of Object.entries(disciplineMap)) {
    if (text.includes(key)) {
      if (!query.primarySubject) {
        query.primarySubject = values[0];
      }
      for (const val of values) {
        if (!query.disciplines!.includes(val)) {
          query.disciplines!.push(val);
        }
      }
    }
  }

  // Fallback: extract specific topic preceding fellowship/internship/research if not matched above
  if (!query.primarySubject) {
    const topicMatch = text.match(/(?:in|for|of)\s+([a-z\s]+?)\s+(?:phd|fellowship|internship|research|grant|scholarship)/i);
    if (topicMatch && topicMatch[1].trim().length > 2) {
      query.primarySubject = topicMatch[1].trim();
      query.disciplines!.push(query.primarySubject);
    }
  }

  // 4. Target Countries, Continents, and Extreme Geographic Regions
  const geographicList: Record<string, string> = {
    'antarctica': 'Antarctica',
    'germany': 'Germany',
    'united kingdom': 'United Kingdom',
    'uk': 'United Kingdom',
    'united states': 'United States',
    'usa': 'United States',
    'canada': 'Canada',
    'australia': 'Australia',
    'france': 'France',
    'netherlands': 'Netherlands',
    'switzerland': 'Switzerland',
    'japan': 'Japan',
    'singapore': 'Singapore',
    'sweden': 'Sweden',
    'norway': 'Norway',
    'south korea': 'South Korea',
    'china': 'China',
    'nigeria': 'Nigeria',
    'ghana': 'Ghana',
    'kenya': 'Kenya',
    'south africa': 'South Africa',
    'india': 'India',
    'brazil': 'Brazil',
    'europe': 'Europe',
    'africa': 'Africa',
    'asia': 'Asia',
  };

  for (const [geoKey, canonical] of Object.entries(geographicList)) {
    if (text.includes(geoKey)) {
      if (!query.hostCountries!.includes(canonical)) {
        query.hostCountries!.push(canonical);
      }
    }
  }

  // 5. Nationality Constraints
  if (text.includes('nigerian') || text.includes('nigeria')) {
    query.eligibleNationality = 'Nigeria';
  } else if (text.includes('ghanaian') || text.includes('ghana')) {
    query.eligibleNationality = 'Ghana';
  } else if (text.includes('kenyan') || text.includes('kenya')) {
    query.eligibleNationality = 'Kenya';
  } else if (text.includes('indian') || text.includes('india')) {
    query.eligibleNationality = 'India';
  }

  // 6. Degree Levels
  if (text.includes('phd') || text.includes('doctoral') || text.includes('doctorate')) {
    query.degreeLevels!.push('phd');
  }
  if (text.includes('master') || text.includes('msc') || text.includes('postgraduate')) {
    query.degreeLevels!.push('masters');
  }
  if (text.includes('undergraduate') || text.includes('bachelor') || text.includes('bsc')) {
    query.degreeLevels!.push('bachelors');
  }

  // 7. Remote & Work Format
  if (text.includes('remote') || text.includes('remotely') || text.includes('virtual') || text.includes('from home') || text.includes('work from anywhere')) {
    query.isRemote = true;
  }

  // 8. Specific Languages
  const languageList = ['esperanto', 'french', 'german', 'spanish', 'mandarin', 'japanese', 'arabic', 'portuguese', 'italian', 'russian'];
  for (const lang of languageList) {
    if (text.includes(lang)) {
      query.languages!.push(lang.charAt(0).toUpperCase() + lang.slice(1));
    }
  }

  // 9. Funding and Paid Requirements
  if (text.includes('paid') || text.includes('funded') || text.includes('stipend')) {
    query.isPaid = true;
    query.fundingTypes!.push('fully_funded');
  }

  return query;
}

/**
 * Builds an optimized query string for external live search engines (Tavily).
 * Faithfully incorporates the user's requested subject, opportunity type, timing,
 * location, degree level, and specialized constraints (e.g. language/remote).
 */
export function buildLiveOpportunitySearchQuery(
  prompt: string,
  structuredQuery?: StructuredDiscoveryQuery
): string {
  const query = structuredQuery || parseNaturalLanguageSearch(prompt);
  const text = prompt.toLowerCase();
  const terms: string[] = [];

  // 1. Subject / Discipline (STRICT: never default to software engineering)
  if (query.primarySubject) {
    terms.push(`"${query.primarySubject}"`);
  } else if (query.disciplines && query.disciplines.length > 0) {
    terms.push(`"${query.disciplines[0]}"`);
  }

  // 2. Opportunity Type (fellowship, scholarship, internship, etc.)
  if (query.types && query.types.length > 0) {
    const primaryType = query.types[0].toLowerCase();
    terms.push(primaryType);
  } else if (text.includes('fellowship')) {
    terms.push('fellowship');
  } else if (text.includes('internship') || text.includes('intern')) {
    terms.push('internship');
  } else if (text.includes('scholarship')) {
    terms.push('scholarship');
  }

  // 3. Target Location / Host Region
  if (query.hostCountries && query.hostCountries.length > 0) {
    terms.push(`"${query.hostCountries[0]}"`);
  }

  // 4. Remote Requirement
  if (query.isRemote) {
    terms.push('remote');
  }

  // 5. Timing / Commencement Period
  if (query.timingLabel) {
    terms.push(query.timingLabel.includes(' ') ? `"${query.timingLabel}"` : query.timingLabel);
  }

  // 6. Degree Level
  if (query.degreeLevels?.includes('phd')) {
    terms.push('PhD');
  } else if (query.degreeLevels?.includes('bachelors')) {
    terms.push('undergraduate');
  }

  // 7. Specialized Language Constraints
  if (query.languages && query.languages.length > 0) {
    terms.push(`"${query.languages[0]}"`);
  }

  // 8. Action keywords
  terms.push('apply');

  return terms.join(' ');
}

export interface TargetedSearchSpec {
  strategy: 'ATS_PRIMARY' | 'EMPLOYER_CAREERS' | 'RESEARCH_PROGRAMME' | 'DIRECT_DISCOVERY';
  query: string;
  includeDomains?: string[];
  maxResults?: number;
}

/**
 * Builds multiple targeted search specifications to discover genuine vacancies and opportunities.
 * Adapts search strategies based on opportunity type:
 * - Academic / Research Fellowships / Scholarships: targets research institutes, universities, foundations.
 * - Corporate / Industry Internships: targets enterprise ATS and verified career portals.
 * - Faithfully preserves requested subjects, locations, languages, and commencement windows.
 */
export function buildTargetedLiveSearchQueries(
  prompt: string,
  structuredQuery?: StructuredDiscoveryQuery
): TargetedSearchSpec[] {
  const query = structuredQuery || parseNaturalLanguageSearch(prompt);
  const text = prompt.toLowerCase();
  const specs: TargetedSearchSpec[] = [];

  const isFellowship = query.types?.includes('FELLOWSHIP') || text.includes('fellowship');
  const isScholarship = query.types?.includes('SCHOLARSHIP') || text.includes('scholarship');
  const isResearch = query.types?.includes('RESEARCH') || text.includes('research');
  const isAcademic = isFellowship || isScholarship || isResearch;

  // Determine subject (STRICT: only use software engineering if requested)
  const subject = query.primarySubject || (query.disciplines && query.disciplines.length > 0 ? query.disciplines[0] : null);
  const subjectTerm = subject ? `"${subject}"` : '';

  // Determine primary opportunity type
  const typeTerm = isFellowship ? 'fellowship' : isScholarship ? 'scholarship' : isResearch ? 'research fellowship' : 'internship';

  // Determine timing
  const timingTerm = query.timingLabel
    ? (query.timingLabel.includes(' ') ? `"${query.timingLabel}"` : query.timingLabel)
    : '2027';

  // Location term (e.g. "Antarctica")
  const locationTerm = (query.hostCountries && query.hostCountries.length > 0)
    ? `"${query.hostCountries[0]}"`
    : '';

  // Degree term
  const degreeTerm = query.degreeLevels?.includes('phd')
    ? '(PhD OR doctoral)'
    : query.degreeLevels?.includes('bachelors')
    ? '(undergraduate OR bachelor OR student)'
    : '';

  // Language term
  const languageTerm = (query.languages && query.languages.length > 0)
    ? `"${query.languages[0]}"`
    : '';

  // Remote term
  const remoteTerm = query.isRemote ? 'remote' : '';

  if (isAcademic) {
    // Academic / Research Fellowship Strategies:
    // 1. Academic & Research Programme Strategy (targeted research institutions and universities)
    const q1Parts = [subjectTerm, typeTerm, locationTerm, degreeTerm, timingTerm, languageTerm, '(apply OR admissions OR call)'].filter(Boolean);
    specs.push({
      strategy: 'RESEARCH_PROGRAMME',
      query: q1Parts.join(' '),
      includeDomains: [
        'nature.com',
        'researchgate.net',
        'jobs.ac.uk',
        'scholarships.com',
        'profellow.com',
        'cern.ch',
        'esa.int',
      ],
      maxResults: 4,
    });

    // 2. International Research Fellowship Strategy
    const q2Parts = [subjectTerm, `(${typeTerm} OR research)`, locationTerm, timingTerm, remoteTerm, languageTerm, 'careers apply'].filter(Boolean);
    specs.push({
      strategy: 'RESEARCH_PROGRAMME',
      query: q2Parts.join(' '),
      maxResults: 4,
    });

    // 3. Direct Discovery (Full constraint preservation)
    specs.push({
      strategy: 'DIRECT_DISCOVERY',
      query: buildLiveOpportunitySearchQuery(prompt, query),
      maxResults: 5,
    });
  } else {
    // Corporate / Industry Internship Strategies:
    const role = subject || 'Software Engineering';
    const timingVariants = timingTerm.includes('January 2027')
      ? '"January 2027" OR "Winter 2027" OR "Jan 2027"'
      : timingTerm;

    // 1. Primary Enterprise ATS Search (Greenhouse, Lever, Workday, Ashby, SmartRecruiters)
    const atsParts = [`"${role}"`, 'internship', `(${timingVariants})`, degreeTerm || '(apply OR student OR undergraduate)', remoteTerm].filter(Boolean);
    specs.push({
      strategy: 'ATS_PRIMARY',
      query: atsParts.join(' '),
      includeDomains: [
        'boards.greenhouse.io',
        'jobs.lever.co',
        'myworkdayjobs.com',
        'jobs.ashbyhq.com',
        'careers.smartrecruiters.com',
      ],
      maxResults: 4,
    });

    // 2. Official Technology Employer Portals (Tier 1 Verified Careers)
    const empParts = [`"${role}"`, '("internship" OR "intern")', `(${timingVariants})`, 'careers', remoteTerm, '(apply OR undergraduate)'].filter(Boolean);
    specs.push({
      strategy: 'EMPLOYER_CAREERS',
      query: empParts.join(' '),
      includeDomains: [
        'careers.microsoft.com',
        'careers.google.com',
        'metacareers.com',
        'amazon.jobs',
        'apple.com',
        'bloomberg.com',
      ],
      maxResults: 4,
    });

    // 3. Direct Live Web Discovery (broader candidate discovery)
    specs.push({
      strategy: 'DIRECT_DISCOVERY',
      query: buildLiveOpportunitySearchQuery(prompt, query),
      maxResults: 5,
    });
  }

  return specs;
}


