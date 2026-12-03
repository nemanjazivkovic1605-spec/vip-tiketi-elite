import { openLigaLeagues, openLigaResultsFiles, parseOpenLigaSeason, projectOpenLigaSeason, readOpenLigaSeason,
  type OpenLigaCode, type OpenLigaSeason } from './openLigaResults.js';
import { readOpenLigaHistory } from './openLigaHistory.js';

const officialCopy = 'https://raw.githubusercontent.com/nemanjazivkovic1605-spec/vip-tiketi-elite/main/';
const codes = Object.keys(openLigaLeagues) as OpenLigaCode[];
const LIMIT = 140_000;
const cacheTtl = 30 * 60_000;
let expires = 0;
let pending: Promise<void> | undefined;
const lastGood = new Map<OpenLigaCode, OpenLigaSeason>();

async function loadFromGit(league: OpenLigaCode) {
  const response = await fetch(new URL(openLigaResultsFiles[league], officialCopy), {
    redirect: 'error', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(1500),
  });
  if (!response.ok || Number(response.headers.get('content-length')) > LIMIT) return;
  const body = await response.text();
  if (Buffer.byteLength(body) > LIMIT) return;
  const value = parseOpenLigaSeason(league, JSON.parse(body));
  if (value && Date.parse(value.checkedAt) <= Date.now() + 5 * 60_000 &&
    (!lastGood.has(league) || value.checkedAt > lastGood.get(league)!.checkedAt)) lastGood.set(league, value);
}

// The daily runner updates the licensed source files on GitHub. Production reads the
// published files without relying on a GitHub Actions bot commit triggering a deploy.
// If GitHub is unavailable, keep the last valid copy or the bundled deployment copy.
export async function readPublishedOpenLigaResults(now = new Date()) {
  if (process.env.VERCEL_ENV === 'production' && Date.now() >= expires) {
    if (!pending) {
      pending = Promise.allSettled(codes.map(loadFromGit)).then(outcomes => {
        expires = Date.now() + (outcomes.every(x => x.status === 'fulfilled') ? cacheTtl : 5 * 60_000);
      }).finally(() => { pending = undefined; });
    }
    await pending;
  }
  const current=codes.flatMap(code => {
    const built = readOpenLigaSeason(code), remote = lastGood.get(code);
    const best = remote && (!built || remote.checkedAt > built.checkedAt) ? remote : built;
    return best ? projectOpenLigaSeason(best, now) : [];
  });
  return [...readOpenLigaHistory(now),...current];
}
