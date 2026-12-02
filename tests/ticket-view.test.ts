import test from 'node:test';
import assert from 'node:assert/strict';
import { TicketStatus } from '../src/types';
import { isActiveTicketView } from '../src/utils/ticketView';

test('history active and postponed status filters use the active ticket view', () => {
  assert.equal(isActiveTicketView('/history', '', TicketStatus.PENDING), true);
  assert.equal(isActiveTicketView('/history', '', TicketStatus.POSTPONED), true);
});

test('completed history statuses stay in the completed ticket view', () => {
  assert.equal(isActiveTicketView('/history', '', 'all'), false);
  assert.equal(isActiveTicketView('/history', '', TicketStatus.WON), false);
  assert.equal(isActiveTicketView('/history', '', TicketStatus.LOST), false);
  assert.equal(isActiveTicketView('/history', '', TicketStatus.REFUND), false);
});

test('the explicit active tickets route remains active regardless of status', () => {
  assert.equal(isActiveTicketView('/tickets', '?active=1', 'all'), true);
});
