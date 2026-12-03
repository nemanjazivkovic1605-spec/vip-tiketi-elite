import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeFinishedOpenFootball,projectFinishedOpenFootball,readFinishedOpenFootballFile } from '../server/publicFootball/finishedOpenFootballArchive.ts';
import { readOpenLigaHistory } from '../server/publicFootball/openLigaHistory.ts';
import { parseFinderFilters,buildPublicFootballPage } from '../server/publicFootball/model.ts';
import { snapshotFromMatches } from '../server/publicFootball/store.ts';
import { withFinishedHistory } from '../server/publicFootball/withFinishedHistory.ts';

const now=new Date('2026-12-04T12:00:00Z');
const fixture={date:'2025-08-21',team1:'Sample A',team2:'Sample B'};
test('strict archive parser handles explicit and array FT without inventing HT or extra-time scores',()=>{
  assert.deepEqual(normalizeFinishedOpenFootball({matches:[
    {...fixture,score:[0,0]},
    {...fixture,team2:'Sample C',score:{ft:[1,1],ht:[4,1]}},
    {...fixture,team2:'Sample D',score:{ft:[1,0],ht:[0,0]}},
    {...fixture,team2:'Sample E',score:{et:[4,3],p:[5,3]}},
    {...fixture,team2:'Sample F',score:{ft:[2,0],et:[3,1]}},
    {...fixture,team2:'Sample G',score:{ht:[1,0]}},
    {...fixture,team2:'Sample H',date:'2026-08-01',score:[1,0]},
  ]},'2025-26'),[
    ['2025-08-21','Sample A','Sample B',[0,0],null],
    ['2025-08-21','Sample A','Sample C',[1,1],null],
    ['2025-08-21','Sample A','Sample D',[1,0],[0,0]],
  ]);
});

test('separate real archives provide past matches, usable filters and true denominators',()=>{
  const archive=readFinishedOpenFootballFile();
  assert.ok(archive);
  const international=projectFinishedOpenFootball(archive,now),german=readOpenLigaHistory(now);
  assert.equal(international.length,7735);
  assert.equal(international.filter(match=>match.ht.home!==null).length,7185);
  assert.equal(german.length,2975);
  assert.ok(german.every(match=>match.ht.home!==null));
  assert.ok([...international,...german].every(match=>match.status==='finished'&&match.ft.home!==null&&match.date<'2026-07-01'));
  assert.equal(parseFinderFilters(new URLSearchParams({league:'odds-spain-la-liga'}),now).league,'spain-la-liga');
  const original=snapshotFromMatches(international.slice(0,1),now);
  const merged=withFinishedHistory(original,now,()=>international);
  assert.equal(merged.matches.length,7735);
  assert.equal(original.matches.length,1);
  const page=buildPublicFootballPage(merged,'league',new URLSearchParams({slug:'spain-la-liga',season:'2023/24'}),now);
  assert.equal(page.aggregate.finished,380);
  assert.equal(page.aggregate.withHtFt,349);
  assert.equal(page.rows.length,0);
});
