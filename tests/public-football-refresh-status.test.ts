import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';
import { buildPublicFootballPage } from '../server/publicFootball/model.ts';
import { renderPublicFootball } from '../server/publicFootball/view.tsx';

function render(hoursAgo:number) {
  const now=new Date();
  const completedAt=new Date(now.getTime()-hoursAgo*3_600_000).toISOString();
  const freshestFinishedDate=new Date(now.getTime()-3*86_400_000).toISOString().slice(0,10);
  const snapshot=snapshotFromMatches([],now,false,0,undefined,{
    date:now.toISOString().slice(0,10),completedAt,source:'openfootball',status:'complete',
    freshestFinishedDate,freshnessDays:2,recentFinishedMatches:5,lookaheadFixtures:8,
    received:20,created:4,updated:2,unchanged:14,conflicts:0,rejected:0,
  });
  const data=buildPublicFootballPage(snapshot,'overview',new URLSearchParams(),now);
  return renderPublicFootball(data,new URLSearchParams());
}
test('public football page shows a stalled collector and last successful refresh',()=>{
  const html=render(48);
  assert.match(html,/Zastoj u osvežavanju javnih podataka/);
  assert.match(html,/Poslednje uspešno osvežavanje/);
  assert.match(html,/poslednji završeni rezultat iz izvora/);
});
test('public football page says when the source was refreshed recently',()=>{
  const html=render(1);
  assert.match(html,/Javni podaci su skoro osveženi/);
  assert.doesNotMatch(html,/Zastoj u osvežavanju javnih podataka/);
});
