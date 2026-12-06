import { auth } from '../lib/firebase';
import type { Tip } from '../types';
import type { TicketPurchase } from '../utils/ticketPurchases';

async function request<T>(path: string, body?: Record<string, unknown>): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error('Prijavite se i potvrdite email adresu.');
  const token = await user.getIdToken();
  const response = await fetch(`/api/ticket-purchases${path}`, {
    method: body ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (auth.currentUser?.uid !== user.uid) throw new Error('Prijava je promenjena. Osvežite stranicu.');
  if (!response.ok) throw new Error(result.error || 'Zahtev trenutno nije dostupan.');
  return result as T;
}

export const ticketPurchasesService = {
  read: (ticketIds: string[]) => request<{ purchases: TicketPurchase[]; tickets: Tip[] }>(`?ticketIds=${encodeURIComponent(ticketIds.join(','))}`),
  create: (ticketId: string) => request<{ purchase: TicketPurchase }>('', { action: 'request', ticketId }),
  adminList: () => request<{ purchases: TicketPurchase[] }>('?mode=admin'),
  approve: (purchaseId: string) => request<{ purchase: TicketPurchase }>('', { action: 'approve', purchaseId, paymentVerified: true }),
  revoke: (purchaseId: string) => request<{ purchase: TicketPurchase }>('', { action: 'revoke', purchaseId }),
};

export async function readPublicTicketKickoffs(ticketIds: string[]) {
  const response = await fetch(`/api/ticket-purchases?mode=availability&ticketIds=${encodeURIComponent([...ticketIds].sort().join(','))}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Vreme početka tiketa trenutno nije dostupno.');
  const result = await response.json() as { kickoffs: Record<string, string> };
  return result.kickoffs;
}

export type GuestTicketPurchaseResult = { purchase: TicketPurchase; ticket?: Tip };
async function guestRequest<T>(token: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/ticket-purchases', {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Guest ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Zahtev trenutno nije dostupan.');
  return result as T;
}
export const guestTicketPurchasesService = {
  create: (ticketId: string, email: string, token: string) => guestRequest<GuestTicketPurchaseResult>(token, { action: 'guest-request', ticketId, email }),
  read: (ticketId: string, token: string) => guestRequest<GuestTicketPurchaseResult>(token, { action: 'guest-read', ticketId }),
};
