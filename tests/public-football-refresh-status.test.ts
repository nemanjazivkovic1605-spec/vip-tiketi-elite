import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';
import { createPublicFootballHandler } from '../server/publicFootball/http.ts';
import { buildPublicFootballPage } from '../server/publicFootball/model.ts';
import { renderPublicFootball } from '../server/publicFootball/view.tsx';

function render(sync?: NonNullable<ReturnType<typeof snapshotFromMatches>['collectorSync']>) {
  const now=new Date();
  const snapshot=snapshotFromMatches([],now,false,0,undefined,sync);
  return renderPublicFootball(buildPublicFootballPage(snapshot,'overview',new URLSearchParams(),now),new URLSearchParams());
}
const record=(hoursAgo:number,status:'complete'|'partial'='complete')=>{
  const now=new Date();
  const completedAt=new Date(now.getTime()-hoursAgo*3_600_000).toISOString();
  const freshestFinishedDate=new Date(now.getTime()-3*86_400_000).toISOString().slice(0,10);
  return {date:now.toISOString().slice(0,10),completedAt,source:'openfootball' as const,status,
    freshestFinishedDate,freshnessDays:2,recentFinishedMatches:5,lookaheadFixtures:8,
    received:20,created:4,updated:2,unchanged:14,conflicts:0,rejected:0};
};
test('public football page warns when the last complete refresh is stale',()=>{
  const html=render(record(48));
  assert.match(html,/Zastoj u osvežavanju javnih podataka/);
  assert.match(html,/Poslednje uspešno osvežavanje/);
  assert.match(html,/poslednji završeni rezultat iz izvora/);
});
test('public football page identifies a recent complete refresh',()=>{
  const html=render(record(1));
  assert.match(html,/Javni podaci su skoro osveženi/);
  assert.doesNotMatch(html,/Zastoj u osvežavanju javnih podataka/);
});
test('partial collector run is not represented as a successful refresh',()=>{
  const html=render(record(1,'partial'));
  assert.match(html,/Delimično osvežavanje javnih podataka/);
  assert.match(html,/Poslednji pokušaj osvežavanja/);
  assert.match(html,/nepotpun/);
  assert.doesNotMatch(html,/Javni podaci su skoro osveženi/);
});
test('absence of verified refresh metadata is clearly stated',()=>{
  const html=render();
  assert.match(html,/Nije zabeleženo potvrđeno uspešno osvežavanje/);
  assert.match(html,/Prazan raspored ne potvrđuje da se utakmice ne igraju/);
});

test('a cached fallback warns even with recent collector metadata; JSON stays unchanged',async()=>{
  const snapshot=snapshotFromMatches([],new Date(),false,0,undefined,record(1));
  const handler=createPublicFootballHandler(async()=>({snapshot,stale:true,ageMs:120_000}));
  async function request(url:string){
    const state={statusCode:0,body:''};
    await handler({method:'GET',url,headers:{}} as any,{
      setHeader(){},
      set statusCode(status:number){state.statusCode=status;},
      end(body=''){state.body=String(body);},
    } as any);
    assert.equal(state.statusCode,200);
    return state.body;
  }
  const html=await request('/fudbal');
  assert.match(html,/Prikazana je rezervna kopija javnih podataka/);
  assert.doesNotMatch(html,/Javni podaci su skoro osveženi/);
  const json=JSON.parse(await request('/api/public-football'));
  assert.equal('collectorSync' in json,false);
  assert.equal('dataStale' in json,false);
});
