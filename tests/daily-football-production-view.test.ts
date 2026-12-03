import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicFootballHandler } from '../server/publicFootball/http.ts';
import { dailyPageCacheControl,dailySupplement } from '../server/publicFootball/dailySupplement.ts';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';
import { buildPublicFootballPage } from '../server/publicFootball/model.ts';
import type { PublicMatch } from '../src/types/publicFootball.ts';
import { MatchStatus } from '../src/types.ts';
import type { PublicDayMatch } from '../server/footballProviders/publicDayFeeds.ts';

const now = new Date('2026-12-02T23:15:00Z');
const row: PublicDayMatch = {
  id: 'private-provider-record-id-18', date: '2026-12-03', time: '00:00', source: 'TheSportsDB',
  homeTeam: 'Finished FC', awayTeam: 'Visitor', league: 'Premier League', status: MatchStatus.FINISHED, score: { home: 0, away: 2 },
};

const call = async (url: string) => {
  let reads = 0;
  const response = { statusCode: 200, headers: {} as Record<string,string>, body: '',
    setHeader(key:string, value:string) { this.headers[key.toLowerCase()] = value; }, end(body: string) { this.body = body; } };
  const route = createPublicFootballHandler(async()=>snapshotFromMatches([],now), ()=>now,
    async filter => {
      assert.equal(filter.from, row.date);
      assert.equal(filter.to, row.date);
      return { total: 2, rows: [
        { date: row.date, time: '18:00', league: 'Premier League', home: 'Scheduled', away: 'Club' },
        { date: row.date, time: '20:00', league: 'Premier League', home: 'Secondary fixture', away: 'Club' },
      ] };
    }, async()=>[], async()=>[], async day=>{
      reads++;
      assert.equal(day,row.date);
      return { source:'fallback', pitchAvailable:false, matches:[
        row, { ...row,id:'schedule',score:undefined,time:'18:00',homeTeam:'Scheduled FC',awayTeam:'Club',status:MatchStatus.SCHEDULED },
        {...row,id:'future',date:'2026-12-04',homeTeam:'Future team'}, {...row,id:'unknown',score:undefined,homeTeam:'Unknown result'},
      ] };
    });
  await route({ method:'GET',url,headers:{} } as any,response as any);
  return { ...response, reads };
};

test('the site daily HTML uses the same normalized read as Live Results but keeps fallback rows out of historical archive and API', async()=>{
  const response=await call('/analize-danas');
  assert.equal(response.statusCode,200);
  assert.equal(response.reads,1);
  assert.equal(response.headers['cache-control'],'public, max-age=0, s-maxage=90');
  assert.match(response.body,/Finished FC/);
  assert.match(response.body,/0 : 2/);
  assert.match(response.body,/2 u dostupnom rasporedu/);
  assert.match(response.body,/Secondary fixture/);
  assert.doesNotMatch(response.body,/Future team|Unknown result|private-provider-record-id-18|Nema potvrđenih konačnih rezultata/);
  assert.match(response.body,/\/live-results\?date=2026-12-02/);
  assert.match(response.body,/\/live-results\?date=2026-12-04/);
  const json=await call('/api/football-analytics?public=1&action=today');
  assert.equal(json.statusCode,200);
  assert.equal(json.reads,0);
  assert.equal(JSON.parse(json.body).resultsTotal,0);
  assert.doesNotMatch(json.body,/Finished FC/);
});

test('the daily view cannot be cached across Serbia midnight even during winter/summer offsets',()=>{
  assert.equal(dailyPageCacheControl(new Date('2026-12-02T22:58:30Z')),'no-store');
  assert.equal(dailyPageCacheControl(new Date('2026-06-02T21:58:30Z')),'no-store');
  assert.equal(dailyPageCacheControl(new Date('2026-12-02T23:00:00Z')),'public, max-age=0, s-maxage=90');
});

test('confirmed full-time source can replace a stale live card rather than leave a false kickoff/status',()=>{
  const archived: PublicMatch={ id:'archive-id',league:{slug:'england-premier-league',name:row.league,country:'England'},
    date:row.date,time:row.time,homeTeam:row.homeTeam,awayTeam:row.awayTeam,status:'live',season:'2026/27',
    kickoffAt:'2026-12-02T23:00:00Z',checkedAt:now.toISOString(),sources:['openfootball'],
    ft:{home:null,away:null},ht:{home:null,away:null} };
  const page=buildPublicFootballPage(snapshotFromMatches([archived],now),'today',new URLSearchParams(),now);
  assert.equal(page.rows.length,1);
  const result=dailySupplement(page,{source:'fallback',matches:[row],pitchAvailable:false},undefined,now);
  assert.deepEqual([...result.supersededUpcoming],['archive-id']);
  assert.deepEqual(result.results,[row]);
});
