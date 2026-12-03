import assert from 'node:assert/strict';
import test from 'node:test';
import { recentHomepageTickets } from '../src/services/homepageRecentTickets.ts';
import type { PublicTicketSummary } from '../src/utils/publicTicketSnapshot.ts';
import { ticketSnapshotFreshness } from '../src/utils/publicTicketSnapshot.ts';

const now = new Date('2026-12-03T20:00:00Z');
const sample = (date: string, freshness:'current'|'saved') => ({
  latestTicketDate:date, recentTips:[{id:'ticket',date}], freshness,
}) as PublicTicketSummary;

test('homepage uses a shared current snapshot', () => {
  assert.deepEqual(recentHomepageTickets(sample('2026-12-03','current'),now), {
    latestTicketDate:'2026-12-03',freshness:'current',tips:[{id:'ticket',date:'2026-12-03'}],
  });
});

test('homepage does not advertise months-old results, even if regenerated now', () => {
  assert.equal(ticketSnapshotFreshness(now.toISOString(),'2026-06-23',now),'saved');
  assert.equal(recentHomepageTickets(sample('2026-06-23','current'),now).freshness,'unavailable');
  assert.deepEqual(recentHomepageTickets(null,now).tips,[]);
});

test('a recent but saved copy retains its explicit saved state', () => {
  assert.equal(recentHomepageTickets(sample('2026-12-02','saved'),now).freshness,'saved');
});

test('a single fresh row cannot make other months-old rows appear current', () => {
  const mixed = {...sample('2026-12-03','current'),recentTips:[
    {id:'today',date:'2026-12-03'},{id:'june',date:'2026-06-23'},
  ]} as PublicTicketSummary;
  assert.deepEqual(recentHomepageTickets(mixed,now).tips.map(tip => tip.id),['today']);
});
