import { TicketStatus } from '../types';

export function isActiveTicketView(pathname: string, search: string, status: 'all' | TicketStatus): boolean {
  if (pathname === '/tickets' && new URLSearchParams(search).get('active') === '1') return true;
  return pathname === '/history'
    && (status === TicketStatus.PENDING || status === TicketStatus.POSTPONED);
}
