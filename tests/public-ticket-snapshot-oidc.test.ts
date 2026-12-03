import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  verifyDailyDraftRunnerToken, verifyFootballCollectorToken, verifyPublicTicketSnapshotRunnerToken, verifyResultsRunnerToken,
} from '../server/resultsRunnerAuth.ts';

test('public ticket refresh accepts only the signed, exact main-branch workflow identity and audience', () => {
  // Local-only test signing key; the verifier receives its synthetic JWKS directly.
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'public-ticket-snapshot-unit-key' };
  const now = 1_800_000_000;
  const repository = 'nemanjazivkovic1605-spec/vip-tiketi-elite';
  const claims = {
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://eliteviptips.com/api/daily-results?action=refresh-public-ticket-snapshot',
    repository,
    ref: 'refs/heads/main',
    sub: `repo:${repository}:ref:refs/heads/main`,
    workflow_ref: `${repository}/.github/workflows/public-ticket-snapshot.yml@refs/heads/main`,
    event_name: 'schedule',
    iat: now - 10,
    exp: now + 290,
  };
  const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const issue = (patch: Partial<typeof claims> = {}) => {
    const data = `${base64({ alg: 'RS256', kid: key.kid })}.${base64({ ...claims, ...patch })}`;
    return `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
  };

  assert.equal(verifyPublicTicketSnapshotRunnerToken(issue(), [key], now), true);
  assert.equal(verifyPublicTicketSnapshotRunnerToken(issue({ event_name: 'workflow_dispatch' }), [key], now), true);
  for (const [label, patch] of [
    ['issuer', { iss: 'https://example.test' }],
    ['audience', { aud: 'https://eliteviptips.com/api/daily-results' }],
    ['repository', { repository: 'different-owner/different-repo' }],
    ['branch', { ref: 'refs/heads/preview' }],
    ['subject', { sub: `repo:${repository}:ref:refs/heads/preview` }],
    ['workflow', { workflow_ref: `${repository}/.github/workflows/daily-results.yml@refs/heads/main` }],
    ['event', { event_name: 'push' }],
    ['expiry', { exp: now }],
  ] satisfies Array<[string, Partial<typeof claims>]>) {
    assert.equal(verifyPublicTicketSnapshotRunnerToken(issue(patch), [key], now), false, label);
  }

  const accepted = issue();
  assert.equal(verifyPublicTicketSnapshotRunnerToken(accepted, [], now), false, 'no matching signing key');
  assert.equal(verifyResultsRunnerToken(accepted, [key], now), false, 'not the results runner');
  assert.equal(verifyFootballCollectorToken(accepted, [key], now), false, 'not the football collector');
  assert.equal(verifyDailyDraftRunnerToken(accepted, [key], now), false, 'not the drafts runner');
});
