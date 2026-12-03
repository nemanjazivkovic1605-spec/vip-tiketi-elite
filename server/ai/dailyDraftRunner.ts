import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DailyProposal } from '../../src/types.js';
import { loadDailyCandidates } from '../dailyPickProvider.js';
import { isGroundedDailyAnalysis, selectDailyPicks, type Candidate } from '../dailyPickSelection.js';
import { proposalMatchKey, saveDailyProposals } from '../dailyProposalsStore.js';
import { isFreshOddsTimestamp } from '../oddsPolicy.js';
import { isDailyDraftRunnerRequest } from '../resultsRunnerAuth.js';
import { localDate } from '../sportsApi.js';
import { initAdminDb, sendJson } from '../worldCupAutomation.js';
import { writeFreeDailyDraft } from './freeDailyDraftWriter.js';

const slots = ['FREE', 'VIP', 'VIP'] as const;
type DraftInput = Pick<Awaited<ReturnType<typeof loadDailyCandidates>>, 'candidates' | 'upcoming' | 'fixturesWithOdds' | 'sourceIssues'>;
const fresh = (item: Candidate, date: string, now: Date) => item.date === date && item.odds > 1
  && !!item.prediction && Date.parse(item.kickoffAt || '') > now.getTime() + 30 * 60_000
  && isFreshOddsTimestamp(item.oddsUpdatedAt, now) && isGroundedDailyAnalysis(item);

async function existingDraftKeys(date: string) {
  const db = initAdminDb();
  const query = (name: 'dailyProposals' | 'dailyAnalyses') => db.collection(name).where('date', '==', date).limit(100).get();
  const [drafts, published] = await Promise.all([query('dailyProposals'), query('dailyAnalyses')]);
  return new Set([
    ...drafts.docs.flatMap(row => {
      const draft = row.data() as DailyProposal;
      return draft.analysis ? [proposalMatchKey(draft.analysis)] : [];
    }),
    ...published.docs.map(row => proposalMatchKey(row.data() as DailyProposal['analysis'])),
  ]);
}

type Dependencies = {
  authorize: (request: IncomingMessage) => Promise<boolean>;
  load: (date: string, now: Date, deadline: number, slots: number) => Promise<DraftInput>;
  existing: (date: string) => Promise<Set<string>>;
  write: typeof writeFreeDailyDraft;
  save: (date: string, proposals: DailyProposal[]) => Promise<{ saved: number; existing: number }>;
  now: () => Date;
  environment: () => string | undefined;
};

const defaults: Dependencies = {
  authorize: isDailyDraftRunnerRequest,
  load: loadDailyCandidates,
  existing: existingDraftKeys,
  write: writeFreeDailyDraft,
  save: (date, proposals) => saveDailyProposals(initAdminDb(), date, proposals),
  now: () => new Date(),
  environment: () => process.env.VERCEL_ENV,
};

export function createDailyDraftRunner(overrides: Partial<Dependencies> = {}) {
  const deps = { ...defaults, ...overrides };
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    response.setHeader('Cache-Control', 'private, no-store');
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, { error: 'Method not allowed.' });
    }
    if (!await deps.authorize(request)) return sendJson(response, 403, { error: 'Potrebna je autorizacija automatizacije.' });
    if (url.searchParams.has('date') || url.searchParams.getAll('dryRun').length > 1
      || ![null, 'true'].includes(url.searchParams.get('dryRun'))) {
      return sendJson(response, 400, { error: 'Provera je dostupna samo za danas.' });
    }
    if (deps.environment() !== 'production') return sendJson(response, 403, { error: 'Automatizacija nije dostupna u ovom okruženju.' });
    const dryRun = url.searchParams.get('dryRun') === 'true';
    const now = deps.now();
    const date = localDate(now);
    try {
      const [data, existing] = await Promise.all([deps.load(date, now, now.getTime() + 60_000, slots.length), deps.existing(date)]);
      const candidates = data.candidates.filter(item => fresh(item, date, deps.now()) && !existing.has(proposalMatchKey(item)));
      const picks = selectDailyPicks(candidates, [...slots]);
      const counts = { dryRun, date, upcoming: data.upcoming, withOdds: data.fixturesWithOdds, eligible: picks.length };
      if (dryRun || !picks.length) return sendJson(response, 200, { ...counts, saved: 0, aiPrepared: 0,
        outcome: picks.length ? 'dry_run' : data.sourceIssues.length ? 'source_unavailable_or_incomplete' : 'no_eligible_new_drafts' });
      const output = await Promise.all(picks.map(async (pick): Promise<{ proposal: DailyProposal; gemma: boolean }> => {
        const edited = await deps.write({ access: pick.access, homeTeam: pick.homeTeam, awayTeam: pick.awayTeam,
          market: pick.prediction, groundedReasoning: pick.reasoning });
        const gemma = edited.source === 'gemma' && Boolean(edited.text.trim());
        const text = edited.text.trim() || pick.reasoning;
        const proposal: DailyProposal = {
          id: `draft-${pick.id}`, date, createdAt: deps.now().toISOString(),
          reviewNote: gemma ? 'Gemma je uredila nacrt na osnovu proverljivih podataka. Proverite pre objave.'
            : 'Proverljivo obrazloženje iz statističkog izvora. Proverite pre objave.',
          analysis: { ...pick, enabled: false, hidden: true, reasoning: text, analysis: text,
            ...(pick.access === 'FREE' ? { freeAnalysis: text } : { vipAnalysis: text }) },
        };
        return { proposal, gemma };
      }));
      const verified = output.filter(({ proposal }) => localDate(deps.now()) === date
        && fresh(proposal.analysis as Candidate, date, deps.now()));
      const { saved } = await deps.save(date, verified.map(row => row.proposal));
      return sendJson(response, 200, { ...counts, saved, aiPrepared: verified.filter(row => row.gemma).length,
        outcome: saved ? 'saved' : 'no_eligible_new_drafts' });
    } catch {
      console.error('Private daily analysis draft preparation failed.');
      return sendJson(response, 503, { error: 'Priprema privatnih nacrta nije dostupna.' });
    }
  };
}

export const dailyDraftRunner = createDailyDraftRunner();
