import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiDispatcher } from '../server/http/apiDispatcher.ts';
import { createPitchMatchesHandler } from '../server/footballProviders/pitchMatchesHandler.ts';
import { loadPublicDayFallback } from '../server/footballProviders/publicDayFeeds.ts';
import { loadPublishedOpenLigaDay } from '../server/footballProviders/openLigaPublicDay.ts';
import type { PublicMatch } from '../src/types/publicFootball.ts';

let fixtureFallback: typeof fetch | undefined;
let germanFixture: PublicMatch | undefined;
const handler = createApiDispatcher({
  endpoint: '/api/football-providers', aliases: { '/api/pitch-matches': 'pitch-matches' },
  handlers: { 'pitch-matches': async () => ({ default: createPitchMatchesHandler(date => {
    if (!fixtureFallback) return Promise.reject(new Error('offline_fixture'));
    return loadPublicDayFallback(date, async (url, headers) => (await fixtureFallback!(url, { headers })).json());
  }, date => loadPublishedOpenLigaDay(date,new Date('2026-12-04T00:00:00Z'),async () => germanFixture ? [germanFixture] : [])) }) },
});

const call = async (url: string, method = 'GET') => {
  const response = {
    statusCode: 200, headers: {} as Record<string, string>, body: '',
    setHeader(key: string, value: string) { this.headers[key.toLowerCase()] = value; },
    end(body: string) { this.body = body; },
  };
  await handler({ method, url } as any, response as any);
  return { ...response, json: JSON.parse(response.body) };
};

const withProvider = async (fetcher: typeof fetch, run: () => Promise<void>, key: string | null = 'pk_live_synthetic', fallback?: typeof fetch) => {
  const beforeFetch = globalThis.fetch, beforeKey = process.env.PITCHAPI_API_KEY, beforeAlias = process.env.PITCHAPI_KEY;
  delete process.env.PITCHAPI_KEY;
  if (key === null) delete process.env.PITCHAPI_API_KEY;
  else process.env.PITCHAPI_API_KEY = key;
  globalThis.fetch = fetcher;
  fixtureFallback = fallback;
  try { await run(); }
  finally {
    fixtureFallback = undefined;
    globalThis.fetch = beforeFetch;
    if (beforeKey === undefined) delete process.env.PITCHAPI_API_KEY;
    else process.env.PITCHAPI_API_KEY = beforeKey;
    if (beforeAlias === undefined) delete process.env.PITCHAPI_KEY;
    else process.env.PITCHAPI_KEY = beforeAlias;
  }
};

const rawMatch = (id: string, time: string) => ({
  id, time_utc: time, status: 'not_started', score_home: null, score_away: null,
  home_team: { name: 'Home' }, away_team: { name: 'Away' }, league: { name: 'Championship' },
});

test('date endpoint requests upcoming and played fixtures, including the previous UTC day', async () => {
  const calls: string[] = [];
  await withProvider((async (input, options) => {
    const url = new URL(String(input));
    calls.push(String(url));
    assert.equal(url.origin, 'https://api.pitchapi.dev');
    assert.equal(url.searchParams.get('status'), 'all');
    assert.equal((options?.headers as Record<string, string>)['X-API-KEY'], 'pk_live_synthetic');
    return Response.json({ data: { matches: url.pathname.endsWith('2026-11-11')
      ? [rawMatch('m_Night1', '2026-11-11T23:30:00Z')]
      : [rawMatch('m_Next12', '2026-11-12T20:00:00Z'), rawMatch('m_Other1', '2026-11-12T23:30:00Z')] } });
  }) as typeof fetch, async () => {
    const first = await call('/api/pitch-matches?date=2026-11-12');
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json.matches.map((m: any) => m.pitchMatchId), ['m_Night1', 'm_Next12']);
    assert.equal(first.json.matches[0].time, '00:30');
    assert.equal(first.json.matches[1].status, 'SCHEDULED');
    assert.equal(first.json.matches[1].score, undefined);
    assert.equal(first.body.includes('pk_live_synthetic'), false);
    assert.equal(calls.length, 2);
    await call('/api/pitch-matches?date=2026-11-12');
    assert.equal(calls.length, 2, 'repeated requests reuse the server cache');
  });
});

test('missing key and invalid input fail without calling an upstream provider', async () => {
  await withProvider((async () => { throw new Error('must not call upstream'); }) as typeof fetch, async () => {
    assert.equal((await call('/api/pitch-matches?date=2026-11-12')).statusCode, 503);
    assert.equal((await call('/api/pitch-matches?date=2026-02-30')).statusCode, 400);
    assert.equal((await call('/api/pitch-matches?date=2026-11-12&matchId=m_Next12')).statusCode, 400);
    assert.equal((await call('/api/pitch-matches?matchId=https://example.com')).statusCode, 400);
    assert.equal((await call('/api/pitch-matches?date=2026-11-12', 'POST')).statusCode, 405);
  }, null);
});

test('malformed successful responses are not reported as an empty available feed', async () => {
  await withProvider((async () => Response.json({ data: { unrelated: [] } })) as typeof fetch, async () => {
    const response = await call('/api/pitch-matches?date=2026-12-02');
    assert.equal(response.statusCode, 502);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.json.matches, undefined);
  });
});

test('xG is fetched on demand, preserves a real zero and returns null for unavailable values', async () => {
  await withProvider((async input => {
    const path = new URL(String(input)).pathname;
    assert.match(path, /^\/v1\/matches\/m_[A-Za-z0-9]{6}\/stats$/);
    return Response.json({ data: { periods: [{ period: 'All', groups: [{ items: [{
      key: 'expected_goals', home: path.includes('m_XgZero') ? '0.00' : '  ', away: '1.25',
    }] }] }] } });
  }) as typeof fetch, async () => {
    assert.deepEqual((await call('/api/pitch-matches?matchId=m_XgZero')).json.xg, { home: 0, away: 1.25 });
    assert.equal((await call('/api/pitch-matches?matchId=m_XgMiss')).json.xg, null);
  });
});

test('provider failures remain errors and are not cached as valid fixture data', async () => {
  let calls = 0;
  await withProvider((async () => { calls++; return new Response('', { status: 429 }); }) as typeof fetch, async () => {
    const response = await call('/api/pitch-matches?date=2026-12-04');
    assert.equal(response.statusCode, 502);
    assert.equal(response.headers['cache-control'], 'no-store');
    await call('/api/pitch-matches?date=2026-12-04');
    assert.equal(calls, 2, 'rate-limited account is temporarily backed off');
  }, 'pk_live_rate_limited');
});

test('existing alternate credential name works without changing the primary credential precedence', async () => {
  const used: string[] = [];
  await withProvider((async (_input, options) => {
    used.push((options!.headers as Record<string, string>)['X-API-KEY']);
    return Response.json({ data: { matches: [] } });
  }) as typeof fetch, async () => {
    process.env.PITCHAPI_KEY = 'pk_live_alternate';
    assert.equal((await call('/api/pitch-matches?date=2027-01-02')).statusCode, 200);
    process.env.PITCHAPI_API_KEY = 'pk_live_primary';
    assert.equal((await call('/api/pitch-matches?date=2027-01-02')).statusCode, 200);
    assert.deepEqual(used, ['pk_live_alternate', 'pk_live_alternate', 'pk_live_primary', 'pk_live_primary']);
  }, null);
});

test('a malformed 200 response is evicted so the corrected upstream response can recover immediately', async () => {
  let broken = true, calls = 0;
  await withProvider((async () => {
    calls++;
    return Response.json(broken ? { error: { code: 'unavailable' } } : { data: { matches: [] } });
  }) as typeof fetch, async () => {
    assert.equal((await call('/api/pitch-matches?date=2027-02-02')).statusCode, 502);
    broken = false;
    assert.equal((await call('/api/pitch-matches?date=2027-02-02')).statusCode, 200);
    assert.equal(calls, 4);
  });
});

test('partial upstream failures never become a cached successful empty fixture feed', async () => {
  await withProvider((async input => new URL(String(input)).pathname.endsWith('2027-03-02')
    ? new Response('', { status: 503 }) : Response.json({ data: { matches: [] } })) as typeof fetch, async () => {
    const response = await call('/api/pitch-matches?date=2027-03-02');
    assert.equal(response.statusCode, 502);
    assert.equal(response.headers['cache-control'], 'no-store');
  });
});

test('partial real results are usable but not CDN cached as a complete feed', async () => {
  await withProvider((async input => new URL(String(input)).pathname.endsWith('2027-04-01')
    ? new Response('', { status: 503 }) : Response.json({ data: { matches: [rawMatch('m_Real12', '2027-04-02T19:00:00Z')] } })) as typeof fetch, async () => {
    const response = await call('/api/pitch-matches?date=2027-04-02');
    assert.equal(response.statusCode, 200);
    assert.equal(response.json.matches.length, 1);
    assert.equal(response.headers['cache-control'], 'no-store');
  });
});

test('test credentials and explicitly labeled demo data cannot enter the real public fixtures feed', async () => {
  await withProvider((async () => { throw new Error('test key must not call upstream'); }) as typeof fetch, async () => {
    assert.equal((await call('/api/pitch-matches?date=2027-05-02')).statusCode, 503);
  }, 'pk_test_synthetic');
  await withProvider((async () => Response.json({ environment: 'test', data: { matches: [] } })) as typeof fetch, async () => {
    assert.equal((await call('/api/pitch-matches?date=2027-06-02')).statusCode, 502);
  });
});

const finishedFallback = { strSport: 'Soccer', idEvent: 'test-public-42', idLeague: '4328',
  strLeague: 'English Premier League', strHomeTeam: 'Verified FC', strAwayTeam: 'Guest FC',
  strTimestamp: '2026-10-24T19:00:00Z', strStatus: 'Match Finished', intHomeScore: '0', intAwayScore: '2' };

test('missing or sandbox Pitch credentials use verified fallback, not an unnecessary 503', async () => {
  await withProvider((async () => { assert.fail('must not call the sandbox key'); }) as typeof fetch, async () => {
    const result = await call('/api/pitch-matches?date=2026-10-24');
    assert.equal(result.statusCode, 200);
    assert.equal(result.json.source, 'fallback');
    assert.equal(result.json.pitchAvailable, false);
    assert.equal(result.json.matches.length, 2);
    assert.equal(result.json.matches[0].time, '00:30');
    assert.equal(result.json.matches[0].status, 'LIVE');
    assert.equal(result.json.matches[1].league, 'Premier League');
    assert.deepEqual(result.json.matches[1].score, { home: 0, away: 2 });
    assert.equal((await call('/api/pitch-matches?matchId=m_XgMiss')).statusCode, 404);
  }, 'pk_test_sandbox', (async input => {
    const url = new URL(String(input));
    if (url.hostname !== 'www.thesportsdb.com') throw new Error('unsupported');
    if (url.searchParams.get('d') === '2026-10-23') {
      return Response.json({ events: [{ ...finishedFallback, idEvent: 'midnight-fixture',
        strTimestamp: '2026-10-23T22:30:00Z', strStatus: '2H', strHomeTeam: 'Night team FC' }] });
    }
    assert.equal(url.searchParams.get('d'), '2026-10-24');
    return Response.json({ events: [finishedFallback, null, {
      ...finishedFallback, idEvent: 'test-not-ft', strStatus: '', strHomeTeam: 'Unknown status',
    }] });
  }) as typeof fetch);
});

test('the documented live alias is selected when the primary is a sandbox key', async () => {
  const used: string[] = [];
  await withProvider((async (_input, options) => {
    used.push((options?.headers as Record<string, string>)['X-API-KEY']);
    return Response.json({ data: { matches: [] } });
  }) as typeof fetch, async () => {
    process.env.PITCHAPI_KEY = 'pk_live_other_alias';
    assert.equal((await call('/api/pitch-matches?date=2027-11-01')).statusCode, 200);
    assert.deepEqual(used, ['pk_live_other_alias', 'pk_live_other_alias']);
  }, 'pk_test_sandbox');
});

test('a licensed checked German result remains usable in its separate partition when other sources are unavailable', async () => {
  germanFixture={id:'verified-german-fixture',date:'2026-12-03',time:'17:00',kickoffAt:'2026-12-03T16:00:00Z',
    league:{slug:'germany-bundesliga',name:'Bundesliga',country:'Germany'},season:'2026/27',
    homeTeam:'German home',awayTeam:'German away',status:'finished',sources:['openligadb'],checkedAt:'2026-12-03T22:00:00Z',
    ht:{home:0,away:0},ft:{home:0,away:1}};
  try {
    await withProvider((async () => assert.fail('no live Pitch key')) as typeof fetch, async () => {
      const response=await call('/api/pitch-matches?date=2026-12-03');
      assert.equal(response.statusCode,200);
      assert.deepEqual(response.json.matches,[]);
      assert.match(response.json.openLiga.attribution,/OpenLigaDB/);
      assert.match(response.json.openLiga.license,/odbl/);
      assert.deepEqual(response.json.openLiga.matches[0].score,{home:0,away:1});
      assert.equal(response.json.openLiga.matches[0].source,'OpenLigaDB');
      assert.equal(response.json.openLiga.matches[0].ht,undefined);
      assert.equal((await call('/api/pitch-matches?date=2026-12-04')).statusCode,503);
    },null);
  } finally { germanFixture=undefined; }
});
