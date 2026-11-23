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
}

/**
 * Parses natural-language search query into structured search filters
 * Supports complex queries including "internships starting in January 2027"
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
  };

  // 1. Opportunity Types
  if (text.includes('internship') || text.includes('intern')) {
    query.types!.push('INTERNSHIP');
  }
  if (text.includes('scholarship') || text.includes('scholar')) {
    query.types!.push('SCHOLARSHIP');
  }
  if (text.includes('fellowship') || text.includes('fellow')) {
    query.types!.push('FELLOWSHIP');
  }
  if (text.includes('grant')) {
    query.types!.push('GRANT');
  }
  if (text.includes('research')) {
    query.types!.push('RESEARCH');
  }

  // 2. January 2027 and Date Constraints
  if (
    text.includes('january 2027') ||
    text.includes('jan 2027') ||
    text.includes('starting in january 2027') ||
    text.includes('start in january 2027') ||
    text.includes('2027 winter') ||
    text.includes('winter 2027')
  ) {
    query.startDateFrom = new Date('2027-01-01T00:00:00.000Z');
    query.startDateTo = new Date('2027-01-31T23:59:59.000Z');
  } else if (text.includes('2027')) {
    query.startDateFrom = new Date('2027-01-01T00:00:00.000Z');
    query.startDateTo = new Date('2027-12-31T23:59:59.000Z');
  }

  // 3. Disciplines
  const disciplineMap: Record<string, string[]> = {
    'computer science': ['Computer Science', 'Software Engineering', 'STEM'],
    'software engineering': ['Software Engineering', 'Computer Science', 'STEM'],
    'data science': ['Data Science', 'Computer Science', 'STEM'],
    'engineering': ['Engineering', 'STEM'],
    'public health': ['Public Health', 'Medicine'],
    'business': ['Business', 'Economics', 'MBA'],
    'economics': ['Economics', 'Business'],
    'public policy': ['Public Policy', 'International Relations'],
    'environmental': ['Environmental Science', 'Climate Change'],
    'biotechnology': ['Biotechnology', 'STEM'],
  };

  for (const [key, values] of Object.entries(disciplineMap)) {
    if (text.includes(key)) {
      query.disciplines!.push(...values);
    }
  }

  // 4. Target Countries
  const countryList = [
    'germany', 'united kingdom', 'uk', 'united states', 'usa', 'canada',
    'australia', 'france', 'netherlands', 'switzerland', 'japan', 'singapore',
    'sweden', 'norway', 'south korea', 'china'
  ];

  for (const country of countryList) {
    if (text.includes(`in ${country}`) || text.includes(`to ${country}`) || text.includes(country)) {
      const canonical = country === 'uk' ? 'United Kingdom' : country === 'usa' ? 'United States' : country.charAt(0).toUpperCase() + country.slice(1);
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
  if (text.includes('undergraduate') || text.includes('bachelor') || text.includes('bsc')) {
    query.degreeLevels!.push('bachelors');
  }
  if (text.includes('master') || text.includes('msc') || text.includes('postgraduate')) {
    query.degreeLevels!.push('masters');
  }
  if (text.includes('phd') || text.includes('doctoral')) {
    query.degreeLevels!.push('phd');
  }

  // 7. Funding and Paid Requirements
  if (text.includes('paid') || text.includes('funded') || text.includes('stipend')) {
    query.isPaid = true;
    query.fundingTypes!.push('fully_funded');
  }

  return query;
}

/**
 * Builds an optimized query string for external live search engines (Tavily).
 * Removes conversational stop words, targets authoritative ATS/careers portals,
 * and incorporates timing constraints (e.g. "January 2027").
 */
export function buildLiveOpportunitySearchQuery(
  prompt: string,
  structuredQuery?: StructuredDiscoveryQuery
): string {
  const query = structuredQuery || parseNaturalLanguageSearch(prompt);
  const text = prompt.toLowerCase();

  const terms: string[] = [];

  // 1. Roles / Disciplines
  if (query.disciplines && query.disciplines.length > 0) {
    terms.push(`"${query.disciplines[0]}"`);
  } else if (text.includes('software engineering') || text.includes('swe')) {
    terms.push('"software engineering"');
  } else if (text.includes('computer science')) {
    terms.push('"computer science"');
  } else if (text.includes('data science')) {
    terms.push('"data science"');
  }

  // 2. Opportunity Type
  if (query.types && query.types.length > 0) {
    terms.push(query.types[0].toLowerCase());
  } else if (text.includes('internship') || text.includes('intern')) {
    terms.push('internship');
  } else if (text.includes('fellowship')) {
    terms.push('fellowship');
  } else if (text.includes('scholarship')) {
    terms.push('scholarship');
  }

  // 3. Timing / Intake constraints
  if (text.includes('january 2027') || text.includes('jan 2027')) {
    terms.push('"January 2027"');
  } else if (text.includes('winter 2027')) {
    terms.push('"Winter 2027"');
  } else if (text.includes('2027')) {
    terms.push('2027');
  }

  // 4. Remote / Location constraints
  if (text.includes('remote')) {
    terms.push('remote');
  } else if (text.includes('international')) {
    terms.push('international');
  } else if (query.hostCountries && query.hostCountries.length > 0) {
    terms.push(`"${query.hostCountries[0]}"`);
  }

  // 5. Undergraduate / student target
  if (text.includes('undergraduate') || text.includes('bachelor') || text.includes('student')) {
    terms.push('undergraduate');
  }

  // 6. Action keywords
  terms.push('careers apply');

  return terms.join(' ');
}

export interface TargetedSearchSpec {
  strategy: 'ATS_PRIMARY' | 'EMPLOYER_CAREERS' | 'RESEARCH_PROGRAMME' | 'DIRECT_DISCOVERY';
  query: string;
  includeDomains?: string[];
  maxResults?: number;
}

/**
 * Builds multiple targeted search specifications to discover individual employer vacancies,
 * ATS listings, and primary research/university programmes rather than relying solely on a single broad query.
 */
export function buildTargetedLiveSearchQueries(
  prompt: string,
  structuredQuery?: StructuredDiscoveryQuery
): TargetedSearchSpec[] {
  const query = structuredQuery || parseNaturalLanguageSearch(prompt);
  const text = prompt.toLowerCase();
  const specs: TargetedSearchSpec[] = [];

  const role = (query.disciplines && query.disciplines.length > 0)
    ? query.disciplines[0]
    : 'Software Engineering';

  const isJan2027 = text.includes('january 2027') || text.includes('jan 2027') || text.includes('winter 2027') || text.includes('start in january 2027') || text.includes('starting in january 2027');
  const timingTerms = isJan2027 ? '"January 2027" OR "Winter 2027" OR "Jan 2027"' : '2027';

  // 1. Primary Enterprise ATS Search (Greenhouse, Lever, Workday, Ashby, SmartRecruiters)
  specs.push({
    strategy: 'ATS_PRIMARY',
    query: `"${role}" internship (${timingTerms}) (apply OR student OR undergraduate)`,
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
  specs.push({
    strategy: 'EMPLOYER_CAREERS',
    query: `"${role}" ("internship" OR "intern") (${timingTerms}) careers (apply OR undergraduate)`,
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

  return specs;
}


