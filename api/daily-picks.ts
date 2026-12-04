import type { IncomingMessage, ServerResponse } from 'node:http';
import { initAdminDb, sendJson } from '../server/worldCupAutomation.js';
import { isAdminRequest, isCronRequest } from '../server/adminAuth.js';
import { loadDailyCandidates } from '../server/dailyPickProvider.js';
import { dailyReservation, publicationSlots, publishDailyCandidates, selectDailyPublicationCandidates } from '../server/dailyPublication.js';
import { addDays, localDate, numberSetting, validDate } from '../server/sportsApi.js';
import { loadAdminDailyProposals } from '../server/dailyProposalProvider.js';
import { saveDailyProposals } from '../server/dailyProposalsStore.js';
import { runProductPublication } from '../server/productAutomation.js';
import { dailyPublicationStatusHandler } from '../server/dailyPublicationStatus.js';
import { attemptPublicationDiagnostics, publicationAttempt, publicationAttemptOutcome, publicationIsDryRun, recordPublicationAttempt, type PublicationAttempt } from '../server/dailyPublicationAttempt.js';
import { isGroundedDailyAnalysis } from '../server/dailyPickSelection.js';
import { dailyDraftRunner } from '../server/ai/dailyDraftRunner.js';
import { isProductDiagnosticsRunnerRequest } from '../server/resultsRunnerAuth.js';
import { isProductionDeployment } from '../server/runtimeEnvironment.js';
import { emptyProductSelectionAudit, loadProductPicks, selectProductPicks } from '../server/productTickets.js';

export const maxDuration = 300;

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  response.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST'].includes(request.method || '')) return sendJson(response, 405, { error: 'Method not allowed.' });
  const url = new URL(request.url || '/', 'https://eliteviptips.com');
  const modes = url.searchParams.getAll('mode');
  if (modes.includes('analysis-drafts')) {
    if (modes.length !== 1) return sendJson(response, 400, { error: 'Izaberite samo jedan režim.' });
    return dailyDraftRunner(request, response, url);
  }
  if (modes.includes('product-diagnostics')) {
    if (request.method !== 'POST') return sendJson(response, 405, { error: 'Method not allowed.' });
    if (!isProductionDeployment() || !(await isProductDiagnosticsRunnerRequest(request) || await isAdminRequest(request)))
      return sendJson(response, 403, { error: 'Potrebna je autorizacija za dijagnostiku proizvoda.' });
    const dates = url.searchParams.getAll('date');
    const now = new Date();
    const today = localDate(now);
    const date = dates[0] ?? today;
    if (modes.length !== 1 || dates.length > 1 || !validDate(date) || date < today || date > addDays(today, 2)
      || [...url.searchParams.keys()].some(key => key !== 'mode' && key !== 'date'))
      return sendJson(response, 400, { error: 'Izaberite jedan datum, od danas do prekosutra.' });
    try {
      const data = await loadProductPicks(date, now, Date.now() + 100_000);
      const selection = emptyProductSelectionAudit();
      const picks = selectProductPicks(data.picks, 'safe_pick', date, new Date(), selection);
      return sendJson(response, 200, { date, dryRun: true, sources: data.sources, selection, wouldGenerate: picks.length === 2 });
    } catch {
      console.warn('Safe Pick diagnostics provider scan failed.');
      return sendJson(response, 502, { error: 'Provera izvora za Safe Pick trenutno nije dostupna.' });
    }
  }
  // Status has a separate gate; it cannot reach cron, providers, or writes.
  if (modes.includes('publication-status')) {
    if (modes.length !== 1) return sendJson(response, 400, { error: 'Izaberite samo jedan režim.' });
    return dailyPublicationStatusHandler(request, response);
  }
  const cronRequest = isCronRequest(request);
  const adminRequest = request.method === 'POST' && await isAdminRequest(request);
  if (!cronRequest && !adminRequest) {
    return sendJson(response, 403, { error: 'Potrebna je cron ili administratorska autorizacija.' });
  }
  if (url.searchParams.get('mode') === 'proposals' && !adminRequest) return sendJson(response, 403, { error: 'Predloge moze povuci samo administrator.' });
  const requestedDate = url.searchParams.get('date');
  const today = localDate();
  if (requestedDate && (!validDate(requestedDate) || requestedDate < today || requestedDate > addDays(today, 2))) {
    return sendJson(response, 400, { error: 'Objavljivanje je dostupno za danas, sutra i prekosutra.' });
  }
  const dates = requestedDate ? [requestedDate] : Array.from({ length: numberSetting('DAILY_LOOKAHEAD_DAYS', 3, 1, 3) }, (_, index) => addDays(today, index));
  const results: Array<Record<string, unknown>> = [];
  const deadline = Date.now() + 220_000;
  const dryRun = publicationIsDryRun(url.searchParams.get('dryRun') === 'true', process.env.VERCEL_ENV);
  try {
    if (url.searchParams.get('mode') === 'proposals') {
      if (!requestedDate) return sendJson(response, 400, { error: 'Izaberite dan za predloge.' });
      const data = await loadAdminDailyProposals(requestedDate);
      const stored = dryRun ? { saved: 0, existing: 0 } : await saveDailyProposals(initAdminDb(), requestedDate, data.proposals);
      return sendJson(response, 200, { dryRun, ...stored, fetched: data.proposals.length, failed: 0, skippedManualOverride: 0,
        ...(dryRun ? { proposals: data.proposals } : {}),
        results: [{ date: requestedDate, fixtures: data.fixtures, priced: data.priced, leaguesChecked: data.leaguesChecked,
          warnings: data.warnings, message: `${data.proposals.length} predloga za pregled (${data.priced} sa proverenom kvotom). Nijedan predlog nije automatski objavljen.` }],
      });
    }
    const db = initAdminDb();
    const products = await runProductPublication(db, requestedDate || today, dryRun, new Date(), Math.min(deadline, Date.now() + 120000))
      .catch(() => {
        console.error('Product publication failed.');
        return { date: requestedDate || today, saved: 0, failed: 1, error: 'Elite/Safe objava trenutno nije dostupna. Provera singlova se nastavlja.' };
      });
    if ('warnings' in products && products.warnings?.length) console.warn('Product publication warnings:', products.warnings.join(' '));
    const productFailures = 'failed' in products ? products.failed || 0 : 0;
    if (url.searchParams.get('mode') === 'products') return sendJson(response, productFailures ? 502 : 200, products);
    // Share the settings read, but attribute an unavailable settings document to each date.
    const siteSettings = await db.collection('settings').doc('site').get().catch(() => null);
    const dailyFreeLimit = siteSettings?.data()?.dailyFreeLimit;
    const trackAttempt = async (date: string, attempt: PublicationAttempt) => {
      if (dryRun) return;
      await Promise.all([
        attemptPublicationDiagnostics(() => recordPublicationAttempt(db, date, attempt),
          () => console.warn('Daily publication attempt summary could not be saved.')),
        attemptPublicationDiagnostics(() => db.collection('automationLogs').add({ action: 'daily-seed', date, ...attempt,
          createdAt: attempt.at, saved: attempt.savedFree + attempt.savedVip }),
          () => console.warn('Daily publication audit log could not be saved.')),
      ]);
    };
    for (const date of dates) {
      if (Date.now() >= deadline - 5000) {
        results.push({ date, saved: 0, failed: 1, error: 'Dostignut je vremenski budzet. Preostala dnevna mesta ostaju slobodna za sledece pokretanje.' });
        await trackAttempt(date, publicationAttempt(new Date(), 'budget'));
        continue;
      }
      const counts: Partial<PublicationAttempt> = {};
      let scanCompleted = false;
      let sourceIssues: PublicationAttempt['sourceIssues'] = [];
      try {
        if (!siteSettings) throw new Error('Podešavanja dnevne objave nisu dostupna.');
        const [existing, manifest] = await Promise.all([
          db.collection('dailyAnalyses').where('date', '==', date).limit(50).get(), db.collection('dailyAutomation').doc(date).get(),
        ]);
        const reserved = new Map<string, ReturnType<typeof dailyReservation>>();
        const manifestRows = manifest.data()?.published as ReturnType<typeof dailyReservation>[] | undefined;
        for (const item of manifestRows || []) reserved.set(item.id, item);
        existing.docs.forEach(doc => reserved.set(doc.id, dailyReservation(doc.id, doc.data() as Parameters<typeof dailyReservation>[1])));
        const slots = publicationSlots([...reserved.values()], dailyFreeLimit);
        const openFree = slots.filter(slot => slot === 'FREE').length;
        const openVip = slots.length - openFree;
        Object.assign(counts, { openFree, openVip });
        if (!slots.length) {
          results.push({ date, saved: 0, fetched: 0, skippedManualOverride: existing.docs.filter((doc) => doc.data().manualOverride).length, message: 'Dnevna mesta su već popunjena.' });
          await trackAttempt(date, publicationAttempt(new Date(), 'no_slots', counts));
          continue;
        }
        const data = await loadDailyCandidates(date, new Date(), deadline, slots.length);
        scanCompleted = data.scanCompleted;
        sourceIssues = data.sourceIssues;
        Object.assign(counts, {
          fixtures: data.fixtures, upcoming: data.upcoming, withOdds: data.fixturesWithOdds,
          predictionsChecked: data.predictionAttempts, candidates: data.candidateFixtures,
          groundedCandidates: new Set(data.candidates.filter(isGroundedDailyAnalysis).map(item => item.fixtureId ?? item.id)).size,
        });
        if (dryRun) {
          const picks = selectDailyPublicationCandidates(date, data.candidates, [...reserved.values()], new Date(), dailyFreeLimit);
          results.push({ date, saved: 0, fixtures: data.fixtures, upcoming: data.upcoming, oddsPages: data.oddsPages,
            warnings: data.warnings, picks, plannedWrites: picks.length ? picks.length * 4 + 2 : 0 });
          continue;
        }
        const published = await publishDailyCandidates(db, date, data.candidates);
        const outcome = publicationAttemptOutcome(published, data.budgetExhausted || Date.now() >= deadline - 5000);
        const result = { date, ...published, outcome, fixtures: data.fixtures, upcoming: data.upcoming,
          oddsPages: data.oddsPages, oddsPagesTotal: data.oddsPagesTotal, warnings: data.warnings };
        results.push(result);
        await trackAttempt(date, publicationAttempt(new Date(), outcome, { ...counts, ...published }, scanCompleted, sourceIssues));
      } catch {
        console.error('Daily picks processing failed.');
        results.push({ date, saved: 0, fetched: 0, failed: 1, error: 'Obrada dnevnih tipova nije uspela.' });
        await trackAttempt(date, publicationAttempt(new Date(), 'error', counts, scanCompleted, sourceIssues));
      }
    }
    const sum = (key: string) => results.reduce((total, result) => total + (Number(result[key]) || 0), 0);
    if (dryRun) return sendJson(response, results.every(result => result.failed) ? 502 : 200,
      { dryRun: true, saved: 0, failed: sum('failed') + productFailures, plannedWrites: sum('plannedWrites') + ('plannedWrites' in products ? Number(products.plannedWrites || 0) : 0), products, results });
    sendJson(response, results.every((result) => result.failed) ? 502 : 200, {
      saved: sum('saved') + products.saved, fetched: sum('fetched'), skippedManualOverride: sum('skippedManualOverride'), failed: sum('failed') + productFailures, products, results,
    });
  } catch { sendJson(response, 503, { error: 'Automatska objava nije dostupna. Proverite serversku Firebase konfiguraciju.' }); }
}
