import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';
import { createPublicFootballHandler, readPublicFootballDiagnostics } from '../server/publicFootball/http.ts';
import { createAnalyticsHandler } from '../api/football-analytics.ts';
import { isAdminRequest } from '../server/adminAuth.ts';
import { publicAuthError } from '../src/utils/publicAuthError.ts';

const now = new Date('2026-12-03T12:00:00Z');
const record = (hoursAgo:number,status:'complete'|'partial'='complete') => ({
  date:'2026-12-03', completedAt:new Date(now.getTime()-hoursAgo*3_600_000).toISOString(), source:'openfootball' as const,
  status, freshestFinishedDate:'2026-12-01', freshnessDays:2, recentFinishedMatches:5, lookaheadFixtures:8,
  received:20, created:4, updated:2, unchanged:14, conflicts:0, rejected:0,
});
const read = (sync?:ReturnType<typeof record>,stale=false) => async () => ({
  snapshot:snapshotFromMatches([],now,false,0,undefined,sync), stale, ageMs:120_000,
});
async function request(handler:any,url:string,method='GET',authorization?:string) {
  const state={statusCode:200,body:'',headers:{} as Record<string,string>};
  await handler({method,url,headers:{authorization}},{
    setHeader(key:string,value:string){state.headers[key.toLowerCase()]=value;},
    set statusCode(status:number){state.statusCode=status;},
    end(body=''){state.body=String(body);},
  });
  return state;
}

test('public football HTML and JSON do not include refresh diagnostics or timestamps', async()=>{
  const handler=createPublicFootballHandler(read(record(48),true),()=>now);
  for (const path of ['/fudbal','/match-finder','/analize-danas']) {
    const res=await request(handler,path);
    assert.equal(res.statusCode,200);
    assert.doesNotMatch(res.body,/Zastoj u osvežavanju|rezervna kopija|Poslednje uspešno osvežavanje|2026-12-01/);
    if (path==='/match-finder') assert.match(res.body,/Trenutno nema dostupnih utakmica za ovaj izbor/);
  }
  const res=await request(handler,'/api/public-football');
  const json=JSON.parse(res.body);
  for(const name of ['collectorSync','dataStale','checkedAt','lastSuccessfulRefreshAt','lastAttemptAt','latestResultDate']) assert.equal(name in json,false);
});

test('diagnostics distinguish stale, partial, fallback, unverified and unavailable data',async()=>{
  for(const [hours,status,stale,expected] of [
    [1,'complete',false,'fresh'],[48,'complete',false,'stale'],[1,'partial',false,'partial'],[1,'complete',true,'fallback'],[-1,'complete',false,'unverified'],
  ] as const){
    const d=await readPublicFootballDiagnostics(read(record(hours,status),stale),now);
    assert.equal(d.status,expected);
    assert.equal(Boolean(d.lastSuccessfulRefreshAt), status==='complete'&&hours>=0);
    assert.equal(d.latestResultDate,'2026-12-01');
  }
  assert.equal((await readPublicFootballDiagnostics(read(),now)).status,'unverified');
  const failure=await readPublicFootballDiagnostics(async()=>{throw new Error('Sensitive backend reason');},now);
  assert.equal(failure.status,'unavailable');
  assert.doesNotMatch(JSON.stringify(failure),/Sensitive backend reason/);
});

test('administrator endpoint does not read diagnostics for guest or regular user, or on POST',async()=>{
  let reads=0;
  const report=await readPublicFootballDiagnostics(read(record(48)),now);
  const authorize=async(req:any,opts?:{requireVerifiedEmail?:boolean})=>{
    assert.equal(opts?.requireVerifiedEmail,true);
    return req.headers.authorization==='local-admin-test';
  };
  const handler=createAnalyticsHandler(authorize,undefined,undefined,undefined,undefined,async()=>{reads++;return report;});
  const path='/api/football-analytics?action=public-diagnostics';
  for(const who of [undefined,'local-regular-test']){
    const res=await request(handler,path,'GET',who);
    assert.equal(res.statusCode,403);
    assert.doesNotMatch(res.body,/lastSuccessfulRefreshAt|2026-12-01/);
    assert.equal(res.headers['cache-control'],'private, no-store');
  }
  assert.equal((await request(handler,path,'POST','local-admin-test')).statusCode,405);
  assert.equal(reads,0);
  const admin=await request(handler,path,'GET','local-admin-test');
  assert.equal(admin.statusCode,200);
  assert.equal(admin.headers['cache-control'],'private, no-store');
  assert.equal(admin.headers.vary,'Authorization');
  assert.deepEqual(JSON.parse(admin.body),report);
  assert.equal(reads,1);
});

test('the admin diagnostics policy also requires provider-verified email',async()=>{
  let verified=false;
  const previousFetch=globalThis.fetch;
  // Use a stub role lookup, not a production account, token or endpoint.
  try{
    globalThis.fetch=async(url)=>String(url).includes('accounts:lookup')
      ? new Response(JSON.stringify({users:[{localId:'test-user',email:'e2e-admin@example.test',emailVerified:verified}]}))
      : new Response(JSON.stringify({fields:{role:{stringValue:'admin'}}}));
    const req={headers:{authorization:'Bearer local-test-token'}} as any;
    assert.equal(await isAdminRequest(req,{requireVerifiedEmail:true}),false);
    verified=true;
    assert.equal(await isAdminRequest(req,{requireVerifiedEmail:true}),true);
  }finally{globalThis.fetch=previousFetch;}
});

test('public authentication errors only show curated and actionable messages',()=>{
  const fallback='Prijava trenutno nije dostupna.';
  assert.equal(publicAuthError({code:'auth/invalid-api-key',message:'private technical detail'},fallback),fallback);
  assert.equal(publicAuthError(new Error('private technical detail'),fallback),fallback);
  assert.equal(publicAuthError({code:'auth/invalid-email'},fallback),'Unesite ispravnu email adresu.');
});
