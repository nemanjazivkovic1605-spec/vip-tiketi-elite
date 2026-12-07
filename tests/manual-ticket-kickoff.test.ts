import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TicketStatus, type Match } from '../src/types.ts';
import { assertManualTicketCanPublish } from '../src/utils/ticketAvailability.ts';

const day = '2026-12-12';
const match = (time: string, eventTimeUnknown = false) => ({
  eventDate: day, eventTime: time, time, eventTimeUnknown,
}) as Match;
const at = (utc: string) => Date.parse(`${day}T${utc}:00Z`);

test('manual VIP drafts require all kickoff times and close at first Belgrade kickoff', () => {
  const ticket = { date: day, status: TicketStatus.PENDING, matches: [match('18:00'), match('20:00')] };
  assert.doesNotThrow(() => assertManualTicketCanPublish(ticket, at('16:59')));
  assert.throws(() => assertManualTicketCanPublish(ticket, at('17:00')), /nakon početka/);
  assert.throws(() => assertManualTicketCanPublish({
    ...ticket, matches: [match('18:00'), match('20:00', true)],
  }, at('16:59')), /potvrđeno vreme/);
});

test('kickoff protection applies to postponed active tickets and leaves settled records editable', () => {
  const schedule = { date: day, matches: [match('')] };
  assert.throws(() => assertManualTicketCanPublish({
    ...schedule, status: TicketStatus.POSTPONED,
  }, at('16:59')), /potvrđeno vreme/);
  assert.doesNotThrow(() => assertManualTicketCanPublish({
    ...schedule, status: TicketStatus.WON,
  }, at('16:59')));
});
