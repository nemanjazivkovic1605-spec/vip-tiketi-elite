import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { isResultsRunnerRequest, verifyDailyDraftRunnerToken, verifyFootballCollectorToken, verifyProductDiagnosticsRunnerToken, verifyResultsRunnerToken } from '../server/resultsRunnerAuth.ts';

test('result scheduler accepts only a signed, unexpired token for the exact production workflow', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key' };
  const now = 1800000000;
  const claims = {
    iss: 'https://token.actions.githubusercontent.com', aud: 'https://eliteviptips.com/api/daily-results',
    repository: 'nemanjazivkovic1605-spec/vip-tiketi-elite', ref: 'refs/heads/main',
    sub: 'repo:nemanjazivkovic1605-spec/vip-tiketi-elite:ref:refs/heads/main',
    workflow_ref: 'nemanjazivkovic1605-spec/vip-tiketi-elite/.github/workflows/daily-results.yml@refs/heads/main',
    event_name: 'schedule', iat: now - 10, exp: now + 290,
  };
  const jwt = (patch = {}) => {
    const data = [Buffer.from(JSON.stringify({ alg: 'RS256', kid: key.kid })).toString('base64url'), Buffer.from(JSON.stringify({ ...claims, ...patch })).toString('base64url')].join('.');
    return `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
  };
  assert.equal(verifyResultsRunnerToken(jwt(), [key], now), true);
  for (const patch of [{ aud: 'wrong' }, { ref: 'refs/heads/feature' }, { repository: 'fork/repo' }, { workflow_ref: 'wrong' }, { event_name: 'pull_request' }, { exp: now - 1 }]) {
    assert.equal(verifyResultsRunnerToken(jwt(patch), [key], now), false);
  }
  assert.equal(verifyResultsRunnerToken(jwt() + 'bad', [key], now), false);
  assert.equal(verifyResultsRunnerToken(jwt(), [], now), false);
});

test('football collector scheduler accepts only its own signed production workflow and dispatch events', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'collector-key' };
  const now = 1800000000;
  const claims = {
    iss: 'https://token.actions.githubusercontent.com', aud: 'https://eliteviptips.com/api/football-analytics',
    repository: 'nemanjazivkovic1605-spec/vip-tiketi-elite', ref: 'refs/heads/main',
    sub: 'repo:nemanjazivkovic1605-spec/vip-tiketi-elite:ref:refs/heads/main',
    workflow_ref: 'nemanjazivkovic1605-spec/vip-tiketi-elite/.github/workflows/football-data-collector.yml@refs/heads/main',
    event_name: 'schedule', iat: now - 10, exp: now + 290,
  };
  const jwt = (patch = {}) => {
    const data = [Buffer.from(JSON.stringify({ alg: 'RS256', kid: key.kid })).toString('base64url'), Buffer.from(JSON.stringify({ ...claims, ...patch })).toString('base64url')].join('.');
    return `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
  };
  assert.equal(verifyFootballCollectorToken(jwt(), [key], now), true);
  assert.equal(verifyFootballCollectorToken(jwt({ event_name: 'workflow_dispatch' }), [key], now), true);
  for (const patch of [{ aud: 'https://eliteviptips.com/api/daily-results' }, { workflow_ref: claims.workflow_ref.replace('football-data-collector', 'daily-results') },
    { repository: 'fork/repo' }, { ref: 'refs/heads/feature' }, { event_name: 'pull_request' }, { exp: now - 1 }])
    assert.equal(verifyFootballCollectorToken(jwt(patch), [key], now), false);
  assert.equal(verifyResultsRunnerToken(jwt(), [key], now), false, 'collector token cannot authorize the result runner');
});

test('malformed and oversized OIDC tokens are rejected before fetching signing keys', async () => {
  const previousFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error('must not fetch JWKS'); }) as typeof fetch;
  try {
    for (const token of ['a.b.c.d', `${'x'.repeat(16 * 1024 + 1)}.payload.signature`]) {
      assert.equal(await isResultsRunnerRequest({ headers: { authorization: `Bearer ${token}` } } as any), false);
    }
    assert.equal(calls, 0);
  } finally { globalThis.fetch = previousFetch; }
});

test('draft runner identity is scoped to its exact main workflow and cannot request result or collector writes', () => {
  const repo = 'nemanjazivkovic1605-spec/vip-tiketi-elite';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'draft-unit-key' };
  const now = 1800000000;
  const payload = { iss: 'https://token.actions.githubusercontent.com', aud: 'https://eliteviptips.com/api/daily-picks?mode=analysis-drafts',
    repository: repo, ref: 'refs/heads/main', sub: `repo:${repo}:ref:refs/heads/main`,
    workflow_ref: `${repo}/.github/workflows/daily-analysis-drafts.yml@refs/heads/main`, event_name: 'schedule', iat: now - 1, exp: now + 300 };
  const issue = (patch: Partial<typeof payload> = {}) => {
    const pair = [Buffer.from(JSON.stringify({ alg: 'RS256', kid: key.kid })).toString('base64url'),
      Buffer.from(JSON.stringify({ ...payload, ...patch })).toString('base64url')].join('.');
    return `${pair}.${sign('RSA-SHA256', Buffer.from(pair), privateKey).toString('base64url')}`;
  };
  assert.ok(verifyDailyDraftRunnerToken(issue(), [key], now));
  assert.ok(verifyDailyDraftRunnerToken(issue({ event_name: 'workflow_dispatch' }), [key], now));
  for (const patch of [{ aud: 'https://eliteviptips.com/api/daily-picks' }, { repository: 'other/repo' },
    { workflow_ref: payload.workflow_ref.replace('daily-analysis-drafts', 'daily-results') }, { event_name: 'push' }, { exp: now }]) {
    assert.equal(verifyDailyDraftRunnerToken(issue(patch), [key], now), false);
  }
  assert.equal(verifyResultsRunnerToken(issue(), [key], now), false);
  assert.equal(verifyFootballCollectorToken(issue(), [key], now), false);
  const scan = { aud: 'https://eliteviptips.com/api/daily-picks?mode=product-diagnostics', event_name: 'push' };
  assert.equal(verifyProductDiagnosticsRunnerToken(issue(scan), [key], now), true);
  assert.equal(verifyProductDiagnosticsRunnerToken(issue({ ...scan, event_name: 'workflow_dispatch' }), [key], now), true);
  assert.equal(verifyProductDiagnosticsRunnerToken(issue({ ...scan, event_name: 'schedule' }), [key], now), false);
  assert.equal(verifyProductDiagnosticsRunnerToken(issue(), [key], now), false);
  assert.equal(verifyProductDiagnosticsRunnerToken(issue({ ...scan, workflow_ref: 'other' }), [key], now), false);
  assert.equal(verifyDailyDraftRunnerToken(issue(scan), [key], now), false);
});
