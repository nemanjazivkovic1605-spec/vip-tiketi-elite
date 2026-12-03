import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHomepageRecentTickets } from '../src/services/homepageRecentTickets.ts';
import { TicketStatus,TipPublicationStatus,type Tip } from '../src/types.ts';

const today = '2026-12-03';
const row = (id:string,date:string,overrides:Partial<Tip> = {}) => ({
  id,date,publicationStatus:TipPublicationStatus.PUBLISHED,status:TicketStatus.WON,
  totalOdds:1.8,locked:false,analysis:'private text',
  matches:[{id:'sample',homeTeam:'Example Home',awayTeam:'Example Away',prediction:'1',odds:1.8,analysis:'private match'}],...overrides,
}) as Tip;

test('current settled results win without ever requesting the June fallback', async () => {
  const live = [row('4','2026-12-02'),row('1',today),row('2',today),row('3',today),row('5','2026-12-02'),
    row('draft',today,{publicationStatus:TipPublicationStatus.DRAFT}),row('pending',today,{status:TicketStatus.PENDING})];
  let fallbackCalls=0;
  const r=await loadHomepageRecentTickets(live,async()=>{fallbackCalls++;return [row('june','2026-06-23')];},today);
  assert.equal(fallbackCalls,0);
  assert.equal(r.usesSavedResults,false);
  assert.deepEqual(r.tips.map(tip=>tip.id),['1','2','3','4','5']);
  assert.ok(r.tips.every(tip=>!tip.analysis&&!tip.matches[0].analysis));
});

test('disconnected users only see labeled saved public results, never active or future entries', async () => {
  const r=await loadHomepageRecentTickets(null,async()=>[
    row('june','2026-06-23'),row('future','2026-12-04'),row('not-a-date','2026-02-31'),
    row('locked',today,{locked:true}),row('postponed',today,{status:TicketStatus.POSTPONED}),
  ],today);
  assert.equal(r.usesSavedResults,true);
  assert.deepEqual(r.tips.map(tip=>tip.id),['june']);
});

test('small live set deduplicates by ticket id and preserves the live outcome', async () => {
  const r=await loadHomepageRecentTickets([row('today',today)],async()=>[
    row('today',today,{status:TicketStatus.LOST}),row('previous','2026-12-02',{status:TicketStatus.REFUND}),
  ],today);
  assert.equal(r.usesSavedResults,true);
  assert.deepEqual(r.tips.map(tip=>[tip.id,tip.status]),[['today',TicketStatus.WON],['previous',TicketStatus.REFUND]]);
});
