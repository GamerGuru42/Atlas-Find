import https from 'node:https';

const PROD_URL = 'https://atlas-find.vercel.app/api/chat';

async function sendChat(messages) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({ messages });
    const url = new URL(PROD_URL);

    const options = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
        'User-Agent': 'AtlasFind-Production-Verifier/1.0',
      },
      timeout: 90000,
    };

    const req = https.request(options, (res) => {
      let rawData = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        rawData += chunk;
      });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: rawData,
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

async function run() {
  console.log('=== Turn 1: Initial Discovery Request ===');
  const t0 = Date.now();
  const messages = [
    {
      role: 'user',
      content: 'Find international or remote software engineering internships starting in January 2027 that Nigerian undergraduate students can apply for.'
    }
  ];

  try {
    const res = await sendChat(messages);
    const elapsed = Date.now() - t0;
    console.log(`Status: ${res.statusCode} (${elapsed}ms)`);
    console.log('--- Response Body ---');
    console.log(res.body);
    console.log('---------------------');
  } catch (err) {
    console.error('Error in Turn 1:', err);
  }
}

run();
