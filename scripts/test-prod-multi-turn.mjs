import https from 'node:https';

const PROD_URL = 'https://atlas-find.vercel.app/api/chat';

function sendChat(messages, conversationId = 'prod-live-verification-turn') {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({ messages, conversationId });
    const url = new URL(PROD_URL);

    const options = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
        'User-Agent': 'AtlasFind-Production-Acceptance-Verifier/1.0',
      },
      timeout: 100000,
    };

    const req = https.request(options, (res) => {
      let rawData = '';
      const chunks = [];
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        rawData += chunk;
        chunks.push(chunk);
      });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: rawData,
          chunkCount: chunks.length,
        });
      });
    });

    req.on('error', (e) => {
      reject(e);
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });

    req.write(postData);
    req.end();
  });
}

// Full conversation history starting with verified Turn 1
const turn1User = "Find international or remote software engineering internships starting in January 2027 that Nigerian undergraduate students can apply for.";
const turn1Assistant = `Hey there! Let's dive right into what you're looking for. 

When it comes to software engineering internships starting in January 2027, it's helpful to keep in mind how tech recruitment timelines work: while the **program start date** is in early 2027, the actual **application windows and deadlines** typically open and close several months in advance (often during Autumn 2026). 

Looking through our current database, we have a few major tech internship programs and curated directories that frequently list remote and international software engineering roles. However, please note that these entries are currently sourced from our historical/archival catalog and unverified live directories, meaning their exact eligibility terms and current cycle dates for 2027 need to be double-checked directly on their official portals:

1. **Microsoft Explore Internship**
   * **Sponsor:** Microsoft
   * **Overview:** Designed specifically for early-university students (typically first and second year) to gain hands-on software engineering experience.
   * **Deadline Note:** Our historical catalog lists a past deadline of October 15, 2026, which only reflects an earlier cycle. The current or upcoming cycle status is unverified, so you'll want to check their career portal for live updates.
   * **Apply URL:** [Microsoft Careers - Explore Microsoft](https://careers.microsoft.com/v2/global/en/exploremicrosoft)

2. **Google Summer of Code (GSoC)**
   * **Sponsor:** Google
   * **Overview:** A global, remote-friendly program focused on bringing student developers into open-source software development. It's an incredible option for international undergraduates (including Nigerian students) who want flexible, remote technical experience.
   * **Deadline Note:** Past catalog records point to an April 2027 window, but you should confirm the exact timeline for the upcoming cohort on their official site.
   * **Apply URL:** [Google Summer of Code](https://summerofcode.withgoogle.com/)

3. **Remote Software Engineering Internships (Curated Directories)**
   * If you're looking for broader, real-time listings of remote opportunities specifically tagged for 2027 tech roles, there are active aggregators and community-maintained repositories tracking open positions daily:
   * **UTern Remote Listings:** [UTern Software Engineering Remote](https://utern.ai/internships/software-engineering-remote)
   * **GitHub 2027 SWE College Jobs Repository:** [GitHub - speedyapply/2027-SWE-College-Jobs](https://github.com/speedyapply/2027-SWE-College-Jobs)`;

const followUpTurns = [
  { turnNum: 2, prompt: "Which of these are still accepting applications?" },
  { turnNum: 3, prompt: "Which ones can I apply for as a Nigerian undergraduate?" },
  { turnNum: 4, prompt: "Show me their official application links." },
  { turnNum: 5, prompt: "Compare their deadlines." }
];

async function runFollowUps() {
  const messages = [
    { role: 'user', content: turn1User },
    { role: 'assistant', content: turn1Assistant },
  ];

  for (const step of followUpTurns) {
    console.log(`\n========================================`);
    console.log(`TURN ${step.turnNum}: "${step.prompt}"`);
    console.log(`========================================`);

    messages.push({ role: 'user', content: step.prompt });
    const t0 = Date.now();

    let attempt = 0;
    let success = false;
    while (attempt < 2 && !success) {
      attempt++;
      try {
        const res = await sendChat(messages, 'multi-turn-eval-prod-2');
        const elapsed = Date.now() - t0;
        console.log(`HTTP ${res.statusCode} in ${elapsed}ms (chunks: ${res.chunkCount}, length: ${res.body.length})`);
        console.log(`AI Model: ${res.headers['x-ai-model'] || 'default'}`);

        if (res.statusCode === 200) {
          console.log(`\n--- Response Text ---`);
          console.log(res.body);
          console.log(`---------------------\n`);
          messages.push({ role: 'assistant', content: res.body });
          success = true;
        } else if (res.statusCode === 503) {
          console.warn(`Attempt ${attempt} returned 503. Retrying in 4s...`);
          await new Promise(r => setTimeout(r, 4000));
        } else {
          console.error(`Unexpected status ${res.statusCode}:`, res.body);
          break;
        }
      } catch (err) {
        console.error(`Attempt ${attempt} failed:`, err);
        await new Promise(r => setTimeout(r, 3000));
      }
    }

    // Delay between turns
    await new Promise(r => setTimeout(r, 2000));
  }
}

runFollowUps();
