import test from 'node:test';
import assert from 'node:assert/strict';
import { canPersistPublicStatsPage, mergePublicStatsPage } from '../src/utils/historyPageData.ts';
import { mapTicketForPublic } from '../src/services/tickets/ticketMappers.ts';
import { TicketStatus, TipPublicationStatus, type Tip } from '../src/types.ts';

type PublicTip = { id: string; details: string };
const ledger = [
  { id: 'ticket-a', key: '2026-12-03|c|ticket-a' },
  { id: 'ticket-b', key: '2026-12-02|b|ticket-b' },
  { id: 'ticket-c', key: '2026-12-01|a|ticket-c' },
];

test('mixes live and fallback projections only for ledger IDs, preserving ledger order and page cursor', () => {
  const page = mergePublicStatsPage(ledger, 2,
    new Map<string, PublicTip>([['ticket-a', { id: 'ticket-a', details: 'live' }]]),
    new Map<string, PublicTip>([
      ['ticket-a', { id: 'ticket-a', details: 'stale fallback' }],
      ['ticket-b', { id: 'ticket-b', details: 'public fallback' }],
      ['unrelated', { id: 'unrelated', details: 'must not mix in' }],
      ['ticket-c', { id: 'ticket-c', details: 'next page only' }],
    ]));

  assert.deepEqual(page.tips.map(({ id, details }) => [id, details]), [
    ['ticket-a', 'live'], ['ticket-b', 'public fallback'],
  ]);
  assert.equal(page.usedFallback, true);
  assert.deepEqual(page.missingIds, []);
  assert.equal(page.cursor, ledger[1].key);
  assert.equal(page.hasMore, true);
  assert.equal(canPersistPublicStatsPage(page), false);
});

test('does not invent a row when the sanitized public snapshot has a different ID', () => {
  const page = mergePublicStatsPage(ledger.slice(0, 1), 1,
    new Map<string, PublicTip>(),
    new Map<string, PublicTip>([['another-ticket', { id: 'another-ticket', details: 'wrong ID' }]]));

  assert.deepEqual(page.tips, []);
  assert.equal(page.usedFallback, false);
  assert.deepEqual(page.missingIds, ['ticket-a']);
  assert.equal(page.cursor, ledger[0].key);
  assert.equal(page.hasMore, false);
  assert.equal(canPersistPublicStatsPage(page), false);
});

test('keeps live rows and pagination when the public snapshot is unavailable', () => {
  const page = mergePublicStatsPage(ledger, 2,
    new Map<string, PublicTip>([['ticket-a', { id: 'ticket-a', details: 'live' }]]),
    new Map<string, PublicTip>());

  assert.deepEqual(page.tips, [{ id: 'ticket-a', details: 'live' }]);
  assert.equal(page.cursor, ledger[1].key);
  assert.equal(page.hasMore, true);
  assert.equal(page.usedFallback, false);
  assert.deepEqual(page.missingIds, ['ticket-b']);
  assert.equal(canPersistPublicStatsPage(page), false);
});

test('complete ledger-backed pages remain persistable', () => {
  const page = mergePublicStatsPage(ledger.slice(0, 2), 2,
    new Map<string, PublicTip>([
      ['ticket-a', { id: 'ticket-a', details: 'live a' }],
      ['ticket-b', { id: 'ticket-b', details: 'live b' }],
    ]), new Map<string, PublicTip>());
  assert.equal(canPersistPublicStatsPage(page), true);
});

test('public ticket mapping strips VIP analysis before a snapshot row can be used', () => {
  const source: Tip = {
    id: 'ticket-a', date: '2026-12-03', type: 'vip_monthly', isVip: true,
    publicationStatus: TipPublicationStatus.PUBLISHED, status: TicketStatus.WON,
    totalOdds: 1.8, unitsStake: 5, analysis: 'private analysis', publishedAt: '2026-12-03T09:00:00Z',
    matches: [{ id: 'match-a', teams: 'Home - Away', homeTeam: 'Home', awayTeam: 'Away', league: 'League', prediction: '1', odds: 1.8, time: '20:00', status: TicketStatus.WON, analysis: 'private match analysis' }],
  };
  const mapped = mapTicketForPublic(source);

  assert.equal(mapped.analysis, '');
  assert.equal(mapped.matches[0].analysis, '');
});
