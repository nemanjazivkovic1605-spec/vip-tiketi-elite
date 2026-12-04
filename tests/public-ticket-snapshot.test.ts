import test from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage,ServerResponse} from 'node:http';
import { TicketStatus, TipPublicationStatus } from '../src/types.ts';
import { parsePublicTicketArchive, parsePublicTicketSummary, projectSettledPublicTicket,
  sanitizePublicTicketArchive, ticketSnapshotDay, ticketSnapshotFreshness } from '../src/utils/publicTicketSnapshot.ts';
import { preparePublicTicketSnapshot, type PublicTicketRefreshSource } from '../server/publicTickets/refresh.ts';
import { createReadTicketSnapshotHandler, createRefreshTicketSnapshotHandler, PUBLIC_TICKET_SUMMARY_ACTION } from '../server/publicTickets/http.ts';
import { decodePublicTicketArchive, encodePublicTicketArchive } from '../server/publicTickets/store.ts';
import { pagePublicTicketArchive } from '../src/services/historyPageService.ts';

const now = new Date('2026-12-03T21:24:00Z');
const date = '2026-12-03';
function row(id:string,day=date, value:Record<string,unknown>={}) {
  return {id,date:day,isVip:true,publicationStatus:TipPublicationStatus.PUBLISHED,locked:false,status:TicketStatus.WON,
    totalOdds:1.85, analysis:'TOP SECRET', userId:'private row', historicalImport:{f:'private file'},
    matches:[{id:'match',teams:'Test Home - Test Away',homeTeam:'Test Home',awayTeam:'Test Away',league:'Premier League',odds:1.85,
      time:'13:00',prediction:'1',analysis:'PRIVATE NOTES',externalMatchId:'private backref',result:'1:0'}], ...value};
}
const revision = (version=1,months={'2026-12':1},counts={'2026-12':1}) => ({version,months,counts});
const completeSource = ():PublicTicketRefreshSource => ({revision:async()=>revision(),documents:async()=>[row('one')]});
const auditSource = async () => {
  const plan = await preparePublicTicketSnapshot('full',completeSource(),null,now);
  if (plan.outcome !== 'ready') throw new Error('Fixture did not pass.');
  return plan;
};

test('strict projection includes already-public settled VIP rows but strips sensitive nested fields and rejects active/locked rows',()=>{
  const safe = projectSettledPublicTicket(row('public'),date);
  assert.ok(safe?.isVip && safe.locked === false);
  assert.equal(safe.analysis,'');
  assert.equal(safe.matches[0].analysis,'');
  assert.ok(!/SECRET|PRIVATE|private|externalMatchId|historicalImport|userId/.test(JSON.stringify(safe)));
  assert.equal(projectSettledPublicTicket(row('pending',date,{status:TicketStatus.PENDING}),date),null);
  assert.equal(projectSettledPublicTicket(row('locked',date,{locked:true}),date),null);
  assert.equal(projectSettledPublicTicket(row('draft',date,{publicationStatus:TipPublicationStatus.DRAFT}),date),null);
  assert.equal(projectSettledPublicTicket(row('future','2026-12-04'),date),null);
  assert.equal(sanitizePublicTicketArchive([row('one'),row('one')],date).length,1);
});

test('full refresh generates distinct freshness dates and public payloads, then round-trips through storage',async()=>{
  const plan=await auditSource();
  assert.equal(plan.fetched,1);
  assert.equal(plan.archive.count,1);
  const archive = parsePublicTicketArchive(decodePublicTicketArchive(encodePublicTicketArchive(plan.archive)),now);
  const summary = parsePublicTicketSummary(plan.summary,now);
  assert.equal(archive?.latestTicketDate,date);
  assert.equal(summary?.stats.all.completedCount,1);
  assert.equal(summary?.recentTips[0].id,'one');
  assert.ok(!('sourceMonths' in archive!));
  assert.equal(ticketSnapshotFreshness(now.toISOString(),'2026-06-23',now),'saved');
  assert.equal(ticketSnapshotDay(new Date('2026-12-03T23:01:00Z')),'2026-12-04');
});

test('full refresh reconciles legacy public settled tickets without a lock flag', async () => {
  const { locked: _oldLock, ...legacy } = row('legacy', date, { unitsStake: 7, totalOdds: 1.85 });
  const plan = await preparePublicTicketSnapshot('full', {
    revision: async () => revision(),
    documents: async () => [
      legacy,
      { ...legacy, id: 'pending', status: TicketStatus.PENDING },
      { ...legacy, id: 'draft', publicationStatus: TipPublicationStatus.DRAFT },
      { ...legacy, id: 'locked', locked: true },
      { ...legacy, id: 'invalid-lock', locked: 'false' },
    ],
  }, null, now);
  if (plan.outcome !== 'ready') throw new Error('Expected the legacy ledger to reconcile.');
  assert.deepEqual(plan.archive.tips.map(tip => [tip.id, tip.locked, tip.totalOdds, tip.unitsStake]), [
    ['legacy', false, 1.85, 7],
  ]);
  assert.equal(plan.summary.stats.all.completedCount, 1);
  assert.equal(plan.summary.stats.all.monthlyBreakdown[0].profitUnits, 5.95);
  assert.equal(plan.skipped, 4);
});

test('hourly incremental run reads only the changed date month, replaces it completely and preserves earlier results',async()=>{
  const initial=await preparePublicTicketSnapshot('full',{
    revision:async()=>revision(1,{'2026-11':1,'2026-12':1},{'2026-11':1,'2026-12':1}),
    documents:async()=>[row('earlier','2026-11-21'),row('old')],
  },null,now);
  if(initial.outcome!=='ready') throw new Error('Full fixture failed');
  const requests:string[]=[];
  const next=await preparePublicTicketSnapshot('incremental',{
    revision:async()=>revision(2,{'2026-11':1,'2026-12':2},{'2026-11':1,'2026-12':1}),
    documents:async(limit,month)=>{assert.equal(limit,361);requests.push(month!);return [row('new')];},
  },initial.archive,now);
  assert.deepEqual(requests,['2026-12']);
  if(next.outcome!=='ready') throw new Error('Incremental fixture failed');
  assert.deepEqual(next.archive.tips.map(tip=>tip.id),['new','earlier']);
  assert.deepEqual([next.created,next.updated,next.unchanged,next.removed],[1,0,1,1]);
  const archive = parsePublicTicketArchive(next.archive,now)!;
  const first = pagePublicTicketArchive(archive,{limit:1});
  assert.deepEqual(first.tips.map(tip=>tip.id),['new']);
  assert.deepEqual(pagePublicTicketArchive(archive,{limit:1,cursor:first.cursor}).tips.map(tip=>tip.id),['earlier']);
});

test('no hourly bootstrap, no rewrite on quota, changing version, incomplete or capped source',async()=>{
  const current=(await auditSource()).archive;
  let calls = 0;
  assert.deepEqual(await preparePublicTicketSnapshot('incremental',{
    revision:async()=>{calls++;return revision();},
    documents:async()=>{calls++;return [];},
  },null,now), {outcome:'no-bootstrap',fetched:0,skipped:0});
  assert.equal(calls,0);
  await assert.rejects(preparePublicTicketSnapshot('full',{revision:async()=>revision(),documents:async()=>{throw new Error('429');}},current,now),/429/);
  await assert.rejects(preparePublicTicketSnapshot('full',{revision:async()=>revision(++calls),documents:async()=>[row('one')]},current,now),/changed/);
  await assert.rejects(preparePublicTicketSnapshot('full',{revision:async()=>revision(1,{'2026-12':1},{'2026-12':2}),documents:async()=>[row('one')]},current,now),/incomplete/);
  const capped = await preparePublicTicketSnapshot('incremental',{
    revision:async()=>revision(2,{'2026-12':2},{'2026-12':361}),
    documents:async(limit)=>Array.from({length:limit},(_,i)=>row('row'+i)),
  },current,now);
  assert.equal(capped.outcome,'budget-reached');
});

function response() {
  let body:any, status=0;
  const headers=new Map<string,string>();
  return {response:{set statusCode(n:number) {status=n;},setHeader:(k:string,v:string)=>headers.set(k,v),
    end:(json:string)=>{body=JSON.parse(json);}} as unknown as ServerResponse,headers,result:()=>({body,status})};
}

test('public endpoint is read-only, fixed scope and CDN-shared across guests',async()=>{
  const previous=process.env.VERCEL_ENV;
  process.env.VERCEL_ENV='production';
  try {
    const plan=await auditSource();
    let reads=0;
    const handler=createReadTicketSnapshotHandler({summary:async()=>{reads++;return parsePublicTicketSummary(plan.summary,now);},archive:async()=>null});
    const url=new URL('https://eliteviptips.com/api/daily-results?action=public-ticket-summary');
    for (const [method,suffix,status] of [['POST','',405],['GET','&q=foo',400],['GET','',200]] as const) {
      const out=response();
      await handler({method} as IncomingMessage,out.response,new URL(url+suffix),PUBLIC_TICKET_SUMMARY_ACTION);
      assert.equal(out.result().status,status);
      assert.equal(out.headers.has('Vercel-CDN-Cache-Control'),status===200);
    }
    assert.equal(reads,1);
  } finally {if(previous===undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV=previous;}
});

test('snapshot refresh is disabled for public GET / preview; authenticated dry-run cannot read or publish',async()=>{
  let calls=0;
  const handler=createRefreshTicketSnapshotHandler({authorize:async()=>{calls++;return true;},readPrevious:async()=>{throw Error('unexpected read');},
    source:()=>{throw Error('unexpected Firestore access');},publish:async()=>{throw Error('unexpected write');}});
  const previous=process.env.VERCEL_ENV;
  const url=new URL('https://eliteviptips.com/api/daily-results?action=refresh-public-ticket-snapshot');
  try {
    for(const [env,method,status] of [['production','GET',405],['preview','POST',403],['production','POST',200]]) {
      process.env.VERCEL_ENV=env;
      const out=response();
      await handler({method} as IncomingMessage,out.response,url);
      assert.equal(out.result().status,status);
      if(status===200) assert.deepEqual(out.result().body,{outcome:'dry-run',fetched:0,failed:0,writes:0,verified:false});
    }
    assert.equal(calls,1);
  } finally {if(previous===undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV=previous;}
});

test('protected snapshot refresh reports only allowlisted failure diagnostics and stays uncached', async (t) => {
  const env = {
    VERCEL_ENV: 'production',
    TURSO_DATABASE_URL: 'libsql://example.test',
    TURSO_AUTH_TOKEN: 'fixture',
    TURSO_SNAPSHOT_WRITE_DATABASE_URL: 'libsql://example.test',
    TURSO_SNAPSHOT_WRITE_AUTH_TOKEN: 'fixture',
  };
  const previous = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const log = t.mock.method(console, 'error', () => {});
  const url = new URL('https://eliteviptips.com/api/daily-results?action=refresh-public-ticket-snapshot&mode=full');
  const defaults = {
    authorize: async () => true,
    readPrevious: async () => null,
    source: completeSource,
    publish: async () => { throw new Error('Published ticket snapshots were not verified with the read role.'); },
  };
  const cases: Array<[Partial<typeof defaults>, string, string]> = [
    [{ readPrevious: async () => { throw Object.assign(new Error('private connection details'), { code: 'private-proxy-code' }); } },
      'read-existing', 'unknown'],
    [{ source: () => { throw new Error('Missing FIREBASE_SERVICE_ACCOUNT_KEY environment variable.'); } },
      'init-source', 'firebase-config-missing'],
    [{ source: () => ({ ...completeSource(), revision: async () => { throw new Error('Missing public projection revision.'); } }) },
      'read-revision', 'ledger-missing'],
    [{ source: () => ({ ...completeSource(), documents: async () => { throw Object.assign(new Error('private Firestore details'), { code: 8 }); } }) },
      'read-documents', 'firestore-resource-exhausted'],
    [{ source: () => ({ ...completeSource(), revision: async () => revision(1, {'2026-12': 1}, {'2026-12': 2}) }) },
      'validate-source', 'ledger-incomplete'],
    [{}, 'publish-verify', 'publication-readback-failed'],
  ];
  for (const [overrides, stage, reason] of cases) {
    const handler = createRefreshTicketSnapshotHandler({ ...defaults, ...overrides });
    const out = response();
    await handler({ method: 'POST' } as IncomingMessage, out.response, url);
    assert.deepEqual(out.result(), { status: 503, body: { outcome: 'not-verified', failed: 1, verified: false, stage, reason } });
    assert.equal(out.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, [
      'Public ticket snapshot refresh failed before verification.', { mode: 'full', stage, reason },
    ]);
  }
});

test('local admin overlay replaces or removes the confirmed edited page row without modifying shared data', async () => {
  const { applyAdminHistoryProjectionEdits } = await import('../src/hooks/useAdminHistoryEdits.ts');
  const first = projectSettledPublicTicket(row('one'),date)!;
  const second = projectSettledPublicTicket(row('two'),date)!;
  const third = projectSettledPublicTicket(row('three'),date)!;
  const before = [first,second];
  const changes = new Map([[first.id,{...first,status:TicketStatus.LOST}],[second.id,null],[third.id,third]]);
  assert.deepEqual(applyAdminHistoryProjectionEdits(before,changes).map(tip=>[tip.id,tip.status]),[['one',TicketStatus.LOST]]);
  assert.equal(before[0].status,TicketStatus.WON);
  assert.equal(before.length,2);
});
