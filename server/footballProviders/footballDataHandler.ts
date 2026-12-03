import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveFootballData, validateFootballRequest } from '../footballData.js';
import { SportsApiError } from '../sportsApi.js';

export function createFootballDataHandler(resolve = resolveFootballData) {
  return async function handler(request: IncomingMessage, response: ServerResponse) {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (request.method !== 'GET') { response.statusCode = 405; response.end(JSON.stringify({ error: 'Method not allowed.' })); return; }
    let query: ReturnType<typeof validateFootballRequest>;
    try {
      query = validateFootballRequest(new URL(request.url || '/', 'https://eliteviptips.com'));
    } catch (error) {
      response.setHeader('Cache-Control', 'no-store');
      response.statusCode = 400;
      response.end(JSON.stringify({ error: error instanceof SportsApiError ? error.message : 'Neispravan sportski zahtev.' }));
      return;
    }
    try {
      const { path, params } = query;
      const payload = await resolve(path, params);
      response.setHeader('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=180');
      response.end(JSON.stringify(payload));
    } catch (error) {
      response.setHeader('Cache-Control', 'no-store');
      const status = error instanceof SportsApiError ? error.status : 502;
      const message = 'Sportski podaci trenutno nisu dostupni.';
      response.statusCode = status;
      response.end(JSON.stringify({ error: message }));
    }
  };
}

export default createFootballDataHandler();
