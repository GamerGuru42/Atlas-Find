import { test, describe } from 'node:test';
import assert from 'node:assert';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

async function streamChatTurn(
  baseUrl: string,
  messages: ChatMessage[],
  conversationId: string,
  retries = 2
): Promise<{ text: string; model: string | null; status: number }> {
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cookie': 'atlas_guest_profile=%7B%22level%22%3A%22bachelors%22%2C%22fieldOfStudy%22%3A%22Computer%20Science%22%2C%22nationality%22%3A%22Nigeria%22%7D',
        },
        body: JSON.stringify({
          messages,
          conversationId,
        }),
      });

      if (res.status !== 200) {
        const errorText = await res.text();
        return { text: errorText, model: null, status: res.status };
      }

      const model = res.headers.get('x-ai-model');
      const reader = res.body?.getReader();
      if (!reader) {
        throw new Error('Response body is not readable');
      }

      const decoder = new TextDecoder();
      let accumulated = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
      }

      return { text: accumulated.trim(), model, status: 200 };
    } catch (err) {
      if (attempt <= retries) {
        console.warn(`[Network Retry] Attempt ${attempt} failed: ${(err as any)?.message || err}. Retrying in 2s...`);
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Stream failed after retries');
}

describe('Live Production Acceptance Test: Multi-Turn Opportunity Discovery Journey', () => {
  const BASE_URL = 'https://atlas-find.vercel.app';
  const conversationId = `e2e_live_${Date.now()}`;
  const conversationHistory: ChatMessage[] = [];

  test('Page Availability: /chat serves 200 OK', async () => {
    let pageRes: Response | null = null;
    for (let i = 0; i < 3; i++) {
      try {
        pageRes = await fetch(`${BASE_URL}/chat`, { method: 'GET' });
        if (pageRes.status === 200) break;
      } catch (e) {
        if (i === 2) throw e;
        await new Promise(r => setTimeout(r, 2000));
      }
    }
    assert.ok(pageRes, 'Expected response');
    assert.strictEqual(pageRes.status, 200, '/chat should return HTTP 200');
    const html = await pageRes.text();
    assert.ok(html.includes('<!DOCTYPE html>'), 'Must return valid HTML document');
  });

  test('Turn 1: "I\'m looking for software engineering internships starting in January 2027."', async () => {
    const userPrompt = "I'm looking for software engineering internships starting in January 2027.";
    conversationHistory.push({ role: 'user', content: userPrompt });

    console.log(`\n========================================`);
    console.log(`[USER TURN 1]: ${userPrompt}`);
    console.log(`========================================`);

    const { text, model, status } = await streamChatTurn(BASE_URL, conversationHistory, conversationId);
    assert.strictEqual(status, 200, `Turn 1 must succeed with 200 OK, got: ${text}`);

    console.log(`[ATLAS TURN 1] (Model: ${model}):\n${text}\n`);
    conversationHistory.push({ role: 'assistant', content: text });

    // Assertions
    assert.ok(text.length > 50, 'Response must have substantive content');
    const lower = text.toLowerCase();
    assert.ok(
      lower.includes('software') || lower.includes('intern') || lower.includes('engineering') || lower.includes('2027'),
      'Must address software engineering, internships, or 2027 timeframe'
    );
  });

  test('Turn 2: "Preferably international or remote."', async () => {
    const userPrompt = "Preferably international or remote.";
    conversationHistory.push({ role: 'user', content: userPrompt });

    console.log(`\n========================================`);
    console.log(`[USER TURN 2]: ${userPrompt}`);
    console.log(`========================================`);

    const { text, model, status } = await streamChatTurn(BASE_URL, conversationHistory, conversationId);
    assert.strictEqual(status, 200, `Turn 2 must succeed with 200 OK, got: ${text}`);

    console.log(`[ATLAS TURN 2] (Model: ${model}):\n${text}\n`);
    conversationHistory.push({ role: 'assistant', content: text });

    // Assertions
    assert.ok(text.length > 50, 'Response must have substantive content');
    const lower = text.toLowerCase();
    assert.ok(
      lower.includes('remote') || lower.includes('international') || lower.includes('global') || lower.includes('intern'),
      'Must acknowledge international or remote preference while preserving previous criteria'
    );
  });

  test('Turn 3: "Which ones are still accepting applications?"', async () => {
    const userPrompt = "Which ones are still accepting applications?";
    conversationHistory.push({ role: 'user', content: userPrompt });

    console.log(`\n========================================`);
    console.log(`[USER TURN 3]: ${userPrompt}`);
    console.log(`========================================`);

    const { text, model, status } = await streamChatTurn(BASE_URL, conversationHistory, conversationId);
    assert.strictEqual(status, 200, `Turn 3 must succeed with 200 OK, got: ${text}`);

    console.log(`[ATLAS TURN 3] (Model: ${model}):\n${text}\n`);
    conversationHistory.push({ role: 'assistant', content: text });

    // Assertions
    assert.ok(text.length > 50, 'Response must have substantive content');
    const lower = text.toLowerCase();
    assert.ok(
      lower.includes('application') || lower.includes('deadline') || lower.includes('open') || lower.includes('closed') || lower.includes('cycle'),
      'Must assess lifecycle and application status truthfully'
    );
  });

  test('Turn 4: "Show me the official application links."', async () => {
    const userPrompt = "Show me the official application links.";
    conversationHistory.push({ role: 'user', content: userPrompt });

    console.log(`\n========================================`);
    console.log(`[USER TURN 4]: ${userPrompt}`);
    console.log(`========================================`);

    const { text, model, status } = await streamChatTurn(BASE_URL, conversationHistory, conversationId);
    assert.strictEqual(status, 200, `Turn 4 must succeed with 200 OK, got: ${text}`);

    console.log(`[ATLAS TURN 4] (Model: ${model}):\n${text}\n`);
    conversationHistory.push({ role: 'assistant', content: text });

    // Assertions
    assert.ok(text.length > 50, 'Response must have substantive content');
    assert.ok(
      text.includes('http') || text.includes('careers') || text.includes('portal') || text.includes('apply') || text.includes('link'),
      'Must provide or reference official portal links/URLs'
    );
  });

  test('Turn 5: "Which of these would be suitable for a Nigerian undergraduate?"', async () => {
    const userPrompt = "Which of these would be suitable for a Nigerian undergraduate?";
    conversationHistory.push({ role: 'user', content: userPrompt });

    console.log(`\n========================================`);
    console.log(`[USER TURN 5]: ${userPrompt}`);
    console.log(`========================================`);

    const { text, model, status } = await streamChatTurn(BASE_URL, conversationHistory, conversationId);
    assert.strictEqual(status, 200, `Turn 5 must succeed with 200 OK, got: ${text}`);

    console.log(`[ATLAS TURN 5] (Model: ${model}):\n${text}\n`);
    conversationHistory.push({ role: 'assistant', content: text });

    // Assertions
    assert.ok(text.length > 50, 'Response must have substantive content');
    const lower = text.toLowerCase();
    assert.ok(
      lower.includes('nigeria') || lower.includes('undergraduate') || lower.includes('eligible') || lower.includes('suit') || lower.includes('visa'),
      'Must evaluate Nigerian undergraduate eligibility and requirements'
    );
  });

  test('Turn 6: "Compare the deadlines."', async () => {
    const userPrompt = "Compare the deadlines.";
    conversationHistory.push({ role: 'user', content: userPrompt });

    console.log(`\n========================================`);
    console.log(`[USER TURN 6]: ${userPrompt}`);
    console.log(`========================================`);

    const { text, model, status } = await streamChatTurn(BASE_URL, conversationHistory, conversationId);
    assert.strictEqual(status, 200, `Turn 6 must succeed with 200 OK, got: ${text}`);

    console.log(`[ATLAS TURN 6] (Model: ${model}):\n${text}\n`);
    conversationHistory.push({ role: 'assistant', content: text });

    // Assertions
    assert.ok(text.length > 50, 'Response must have substantive content');
    const lower = text.toLowerCase();
    assert.ok(
      lower.includes('deadline') || lower.includes('date') || lower.includes('rolling') || lower.includes('close'),
      'Must compare deadlines side-by-side'
    );
  });
});
