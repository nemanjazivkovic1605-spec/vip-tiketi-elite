import assert from 'node:assert/strict';
import test from 'node:test';
import { FREE_DAILY_DRAFT_MODEL, resolveFreeDraftKey, writeFreeDailyDraft } from '../server/ai/freeDailyDraftWriter.js';

const input = {
  access: 'VIP' as const, homeTeam: 'Synthetic North', awayTeam: 'Synthetic South', market: 'Over 2.5',
  groundedReasoning: 'Za mec Synthetic North - Synthetic South izdvojen je tip Over 2.5, uz modelsku procenu 63%. Procena koristi raspolozive proseke datih i primljenih golova oba tima, uz modelsku procenu tempa golova (2.72). Dostupna kvota iznosi 1.82. Procena modela ne garantuje ishod; kvota se moze promeniti do pocetka utakmice.',
};
const fallback = { text: input.groundedReasoning, source: 'grounded-template' };
const mock = (text = '{"opening":"market","emphasis":"evidence"}', reason = 'STOP') =>
  new Response(JSON.stringify({ candidates: [{ finishReason: reason, content: { parts: [{ text }] } }] }));

test('supports a dedicated key, existing server key, or a complete opt-out without changing the model', () => {
  assert.equal(resolveFreeDraftKey({ GEMMA_DRAFT_API_KEY: ' preferred ', GEMINI_API_KEY: 'existing' }), 'preferred');
  assert.equal(resolveFreeDraftKey({ GEMINI_API_KEY: 'existing', GEMINI_PRIMARY_MODEL: 'not-a-free-model' }), 'existing');
  assert.equal(resolveFreeDraftKey({ GEMINI_API_KEY: 'existing', GEMMA_DRAFT_ENABLED: 'false' }), '');
  assert.equal(resolveFreeDraftKey({}), '');
});

test('writer calls only free-only fixed Gemma model and sends minimal categorical context', async () => {
  let requests = 0;
  const result = await writeFreeDailyDraft(input, { key: 'synthetic-opt-in-key', fetch: async (url, init) => {
    requests++;
    assert.equal(String(url), `https://generativelanguage.googleapis.com/v1beta/models/${FREE_DAILY_DRAFT_MODEL}:generateContent`);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal instanceof AbortSignal);
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'synthetic-opt-in-key');
    const serialized = String(init?.body);
    assert.doesNotMatch(serialized, /synthetic-opt-in-key|Synthetic North|1\.82|GEMINI_API_KEY|tools/i);
    const parsed = JSON.parse(serialized);
    assert.deepEqual(JSON.parse(parsed.contents[0].parts[0].text), {
      audience: 'VIP', evidenceKind: 'goals', opening: ['match', 'market'], emphasis: ['evidence', 'odds'],
    });
    return mock();
  } });
  assert.equal(result.source, 'gemma');
  assert.equal(requests, 1);
  assert.match(result.text, /^Tip za meč Synthetic North - Synthetic South je Over 2\.5\./);
  assert.match(result.text, /63%/);
  assert.match(result.text, /2\.72/);
  assert.match(result.text, /1\.82/);
  assert.match(result.text, /ne garantuje ishod/);
  assert.match(result.text, /\n\n/);
});

test('no opt-in or unsupported evidence do not contact any provider', async () => {
  let requests = 0;
  const fetcher: typeof fetch = async () => { requests++; return mock(); };
  assert.deepEqual(await writeFreeDailyDraft(input, { key: '', fetch: fetcher }), fallback);
  const unsupported = { ...input, groundedReasoning: input.groundedReasoning.replace('(2.72)', '(2.72 i tajni broj)') };
  assert.deepEqual(await writeFreeDailyDraft(unsupported, { key: 'test', fetch: fetcher }), {
    text: unsupported.groundedReasoning, source: 'grounded-template',
  });
  assert.deepEqual(await writeFreeDailyDraft({ ...input, groundedReasoning: '' }, { key: 'test', fetch: fetcher }),
    { text: '', source: 'grounded-template' });
  assert.equal(requests, 0);
});

test('FREE stays in one paragraph and first-half or provider data are rendered without made-up figures', async () => {
  const basis = 'Procena koristi raspolozive proseke datih i primljenih golova oba tima, uz modelsku procenu tempa golova (2.72).';
  const cases = [
    ['Procena koristi stvarnu raspodelu golova u prvom poluvremenu oba tima.', /stvarnu raspodelu golova oba tima u prvom poluvremenu/],
    ['Procena je zasnovana na prognozi sportskog modela.', /prognozu sportskog modela/],
  ] as const;
  for (const [replacement, expected] of cases) {
    const result = await writeFreeDailyDraft({ ...input, access: 'FREE', groundedReasoning: input.groundedReasoning.replace(basis, replacement) },
      { key: 'test', fetch: async () => mock('{"opening":"match","emphasis":"odds"}') });
    assert.equal(result.source, 'gemma');
    assert.match(result.text, expected);
    assert.match(result.text, /^Za meč/);
    assert.doesNotMatch(result.text, /\n|2\.72/);
  }
});

test('invalid model output, unlisted claim, blocked and rate-limited responses use existing template', async () => {
  const responses = [
    () => mock('Domaćin ima xG 7.66.'),
    () => mock('{"opening":"match","emphasis":"odds","claim":"H2H 9:0"}'),
    () => mock('{"opening":"other","emphasis":"odds"}'),
    () => mock(undefined, 'MAX_TOKENS'),
    () => new Response('{"promptFeedback":{"blockReason":"OTHER"}}'),
    () => new Response('echoed synthetic key', { status: 429 }),
    () => new Response('x'.repeat(12_001)),
  ];
  for (const response of responses) {
    assert.deepEqual(await writeFreeDailyDraft(input, { key: 'test', fetch: async () => response() }), fallback);
  }
});

test('timeout aborts the request and returns the grounded template without retry', async () => {
  let requests = 0;
  let signal: AbortSignal | undefined;
  const result = await writeFreeDailyDraft(input, { key: 'test', timeoutMs: 5, fetch: (_url, init) => {
    requests++;
    signal = init?.signal ?? undefined;
    // Simulate a stalled provider that does not respect cancellation.
    return new Promise(() => {});
  } });
  assert.equal(requests, 1);
  assert.equal(signal?.aborted, true);
  assert.deepEqual(result, fallback);
});
