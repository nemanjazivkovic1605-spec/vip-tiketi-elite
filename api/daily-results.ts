import type { IncomingMessage, ServerResponse } from 'node:http';
import { initAdminDb, resolveFixtureForResult, sendJson, updateWorldCupResults } from '../server/worldCupAutomation.js';
import { isAdminRequest, isCronRequest } from '../server/adminAuth.js';
import { isResultsRunnerRequest } from '../server/resultsRunnerAuth.js';
import { runProductResults } from '../server/productAutomation.js';

export const maxDuration = 300;

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  response.setHeader('Cache-Control', 'no-store');
  const url = new URL(request.url || '/', 'https://eliteviptips.com');
  const action = url.searchParams.get('action');
  if (action === 'public-ticket-summary' || action === 'public-ticket-archive') {
    return (await import('../server/publicTickets/http.js')).readTicketSnapshotHandler(request,response,url,action);
  }
  if (action === 'refresh-public-ticket-snapshot') {
    return (await import('../server/publicTickets/http.js')).refreshTicketSnapshotHandler(request,response,url);
  }
  if (!['GET', 'POST'].includes(request.method || '')) return sendJson(response, 405, { error: 'Method not allowed.' });
  if (!isCronRequest(request) && !(request.method === 'POST' && (await isResultsRunnerRequest(request) || await isAdminRequest(request)))) return sendJson(response, 403, { error: 'Potrebna je cron ili administratorska autorizacija.' });
  try {
    const deadline = Date.now() + 220000;
    const productsOnly = url.searchParams.get('mode') === 'products';
    const errors: string[] = [];
    const products = await runProductResults(initAdminDb(), lookup => resolveFixtureForResult(lookup, true, true), new Date(), Date.now() + 90000)
      .catch(() => {
        errors.push('Provera Elite/Safe rezultata nije uspela.');
        console.error('Product result refresh failed.');
        return { checked: 0, updated: 0 };
      });
    if (productsOnly) return sendJson(response, errors.length ? 502 : 200, { ...products, ...(errors.length ? { errors } : {}) });
    const daily = await updateWorldCupResults(true, deadline)
      .catch(() => { errors.push('Provera dnevnih rezultata nije uspela.'); return { checked: 0, updated: 0 }; });
    sendJson(response, errors.length ? 502 : 200, { ...daily, checked: daily.checked + products.checked, updated: daily.updated + products.updated, products,
      ...(errors.length ? { errors } : {}) });
  }
  catch { sendJson(response, 502, { error: 'Automatska provera rezultata nije uspela.' }); }
}
