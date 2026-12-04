import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { readBearerToken } from './http/bearerToken.js';

const ISSUER = 'https://token.actions.githubusercontent.com';
const REPOSITORY = 'nemanjazivkovic1605-spec/vip-tiketi-elite';
const AUDIENCE = 'https://eliteviptips.com/api/daily-results';
const COLLECTOR_AUDIENCE = 'https://eliteviptips.com/api/football-analytics';
const COLLECTOR_WORKFLOW = `${REPOSITORY}/.github/workflows/football-data-collector.yml@refs/heads/main`;
const DRAFT_AUDIENCE = 'https://eliteviptips.com/api/daily-picks?mode=analysis-drafts';
const DRAFT_WORKFLOW = `${REPOSITORY}/.github/workflows/daily-analysis-drafts.yml@refs/heads/main`;
const PRODUCT_DIAGNOSTICS_AUDIENCE = 'https://eliteviptips.com/api/daily-picks?mode=product-diagnostics';
const PUBLIC_TICKET_AUDIENCE = 'https://eliteviptips.com/api/daily-results?action=refresh-public-ticket-snapshot';
const PUBLIC_TICKET_WORKFLOW = `${REPOSITORY}/.github/workflows/public-ticket-snapshot.yml@refs/heads/main`;
type SigningKey = JsonWebKey & { kid?: string };
let cachedKeys: { expiresAt: number; keys: SigningKey[] } | undefined;

function verifyRunnerToken(token: string, keys: SigningKey[], audience: string, workflowRef: string, events: string[], now: number) {
  try {
    if (token.length > 20000) return false;
    const [headerPart, payloadPart, signaturePart, extra] = token.split('.');
    if (!headerPart || !payloadPart || !signaturePart || extra) return false;
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString());
    const claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString());
    if (header.alg !== 'RS256' || typeof header.kid !== 'string'
      || claims.iss !== ISSUER || claims.aud !== audience || claims.repository !== REPOSITORY
      || claims.ref !== 'refs/heads/main' || claims.sub !== `repo:${REPOSITORY}:ref:refs/heads/main`
      || claims.workflow_ref !== workflowRef
      || !events.includes(claims.event_name)
      || !Number.isFinite(claims.exp) || claims.exp <= now || !Number.isFinite(claims.iat) || claims.iat > now + 30
      || claims.exp - claims.iat > 600 || claims.nbf && claims.nbf > now + 30) return false;
    const key = keys.find((value) => value.kid === header.kid && value.kty === 'RSA');
    return Boolean(key && verify('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(signaturePart, 'base64url')));
  } catch { return false; }
}

export function verifyResultsRunnerToken(token: string, keys: SigningKey[], now = Math.floor(Date.now() / 1000)) {
  return verifyRunnerToken(token, keys, AUDIENCE, `${REPOSITORY}/.github/workflows/daily-results.yml@refs/heads/main`, ['schedule', 'workflow_dispatch', 'push'], now);
}

export function verifyFootballCollectorToken(token: string, keys: SigningKey[], now = Math.floor(Date.now() / 1000)) {
  return verifyRunnerToken(token, keys, COLLECTOR_AUDIENCE, COLLECTOR_WORKFLOW, ['schedule', 'workflow_dispatch'], now);
}

export function verifyDailyDraftRunnerToken(token: string, keys: SigningKey[], now = Math.floor(Date.now() / 1000)) {
  return verifyRunnerToken(token, keys, DRAFT_AUDIENCE, DRAFT_WORKFLOW, ['schedule', 'workflow_dispatch'], now);
}

export function verifyPublicTicketSnapshotRunnerToken(token: string, keys: SigningKey[], now = Math.floor(Date.now() / 1000)) {
  return verifyRunnerToken(token, keys, PUBLIC_TICKET_AUDIENCE, PUBLIC_TICKET_WORKFLOW, ['schedule', 'workflow_dispatch'], now);
}

async function isRunnerRequest(request: IncomingMessage, verifyToken: (token: string, keys: SigningKey[]) => boolean) {
  const token = readBearerToken(request.headers.authorization);
  if (!token || !token.includes('.')) return false;
  try {
    const segments = token.split('.');
    if (segments.length !== 3 || segments.some(segment => !segment)) return false;
    const payload = JSON.parse(Buffer.from(segments[1], 'base64url').toString());
    if (payload.iss !== ISSUER) return false;
    if (!cachedKeys || cachedKeys.expiresAt < Date.now()) {
      const response = await fetch(`${ISSUER}/.well-known/jwks`, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) return false;
      const result = await response.json() as { keys: SigningKey[] };
      cachedKeys = { keys: result.keys || [], expiresAt: Date.now() + 10 * 60000 };
    }
    return verifyToken(token, cachedKeys.keys);
  } catch { return false; }
}

export const isResultsRunnerRequest = (request: IncomingMessage) =>
  isRunnerRequest(request, (token, keys) => verifyResultsRunnerToken(token, keys));

export const isFootballCollectorRequest = (request: IncomingMessage) =>
  isRunnerRequest(request, (token, keys) => verifyFootballCollectorToken(token, keys));

export const isDailyDraftRunnerRequest = (request: IncomingMessage) =>
  isRunnerRequest(request, (token, keys) => verifyDailyDraftRunnerToken(token, keys));

export function verifyProductDiagnosticsRunnerToken(token: string, keys: SigningKey[], now = Math.floor(Date.now() / 1000)) {
  return verifyRunnerToken(token, keys, PRODUCT_DIAGNOSTICS_AUDIENCE, DRAFT_WORKFLOW, ['push', 'workflow_dispatch'], now);
}

export const isProductDiagnosticsRunnerRequest = (request: IncomingMessage) =>
  isRunnerRequest(request, verifyProductDiagnosticsRunnerToken);

export const isPublicTicketSnapshotRunnerRequest = (request: IncomingMessage) =>
  isRunnerRequest(request, (token, keys) => verifyPublicTicketSnapshotRunnerToken(token, keys));
