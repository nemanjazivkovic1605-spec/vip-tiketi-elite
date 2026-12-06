import { createHash } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { TipPublicationStatus, type Tip } from '../src/types.js';
import { DEFAULT_EUR_RSD_RATE, SINGLE_TICKET_PRODUCTS, type SingleTicketProductId, type TicketPurchase } from '../src/utils/ticketPurchases.js';
import { getTicketProductType } from '../src/utils/ticketProduct.js';
import { generateTicketCode, resolveTicketCode } from '../src/utils/tickets.js';
import { getFirstConfirmedTicketKickoff, isPublishedTicketAwaitingResults } from '../src/utils/ticketAvailability.js';

export type PurchaseActor = { uid: string; email: string; emailVerified: boolean; isAdmin: boolean; blocked?: boolean };
export class TicketPurchaseError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
const COLLECTION = 'ticketPurchases';
export const validPurchaseTicketId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
export const ticketPurchaseId = (uid: string, ticketId: string) => createHash('sha256').update(JSON.stringify([uid, ticketId])).digest('hex');
const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const paymentReferenceCandidate = (purchaseId: string, attempt = 0) => {
  const bytes = createHash('sha256').update(JSON.stringify([purchaseId, attempt])).digest();
  return Array.from(bytes.subarray(0, 4), byte => REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length]).join('');
};
// Call after all other reads. The reservation and purchase commit together;
// concurrent purchases retry when they select the same free reference.
export async function reservePaymentReference(db: Firestore, transaction: Transaction, purchaseId: string) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const reference = paymentReferenceCandidate(purchaseId, attempt);
    const ref = db.doc(`ticketPurchaseReferences/${reference}`);
    if ((await transaction.get(ref)).exists) continue;
    transaction.create(ref, { purchaseId });
    return reference;
  }
  throw new TicketPurchaseError('Trenutno nije moguće pripremiti uplatu. Pokušajte ponovo kasnije.', 503);
}
export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export const assertPurchaseActor = (actor: PurchaseActor) => {
  if (!actor.uid) throw new TicketPurchaseError('Potrebna je prijava.', 401);
  if (actor.blocked) throw new TicketPurchaseError('Nalog je blokiran.', 403);
  if (!actor.emailVerified) throw new TicketPurchaseError('Potvrdite email adresu pre kupovine.', 403);
};
const assertAdmin = (actor: PurchaseActor) => {
  assertPurchaseActor(actor);
  if (!actor.isAdmin) throw new TicketPurchaseError('Potrebna je administratorska prijava.', 403);
};
const productFor = (tip: Tip): SingleTicketProductId => {
  const category = getTicketProductType(tip);
  const id = (Object.keys(SINGLE_TICKET_PRODUCTS) as SingleTicketProductId[]).find(key => SINGLE_TICKET_PRODUCTS[key].category === category);
  if (!id || !tip.isVip) throw new TicketPurchaseError('Ovaj tiket nije dostupan za pojedinačnu kupovinu.', 409);
  return id;
};
export const assertPublished = (tip: Tip | undefined, summary: Tip | undefined) => {
  if (!tip || !summary || tip.publicationStatus !== TipPublicationStatus.PUBLISHED || summary.publicationStatus !== TipPublicationStatus.PUBLISHED) {
    throw new TicketPurchaseError('Tiket trenutno nije dostupan.', 409);
  }
};
export const paymentAvailable = (tip: Tip | undefined, summary: Tip | undefined, now: Date) => {
  return Boolean(tip && summary && isPublishedTicketAwaitingResults(tip)
    && isPublishedTicketAwaitingResults(summary) && getFirstConfirmedTicketKickoff(tip) > now.getTime());
};

export function assertTicketPaymentAvailable(tip: Tip | undefined, summary: Tip | undefined, now: Date) {
  if (!paymentAvailable(tip, summary, now)) {
    throw new TicketPurchaseError('Kupovina je dostupna samo pre početka prvog meča.', 409);
  }
}

export async function readPublicTicketKickoffs(db: Firestore, ticketIds: string[]) {
  if (ticketIds.length > 50 || ticketIds.some(id => !validPurchaseTicketId(id))) throw new TicketPurchaseError('Neispravan izbor tiketa.');
  if (!ticketIds.length) return {};
  const ids = [...new Set(ticketIds)];
  const summaries = await db.getAll(...ids.map(id => db.doc(`publicTickets/${id}`)));
  const publicIds = summaries.filter(snapshot => snapshot.exists && isPublishedTicketAwaitingResults(snapshot.data() as Tip))
    .map(snapshot => snapshot.id);
  if (!publicIds.length) return {};

  // Existing public summaries conceal match details. Return only the cutoff for already-public tickets.
  const tickets = await db.getAll(...publicIds.map(id => db.doc(`tickets/${id}`)));
  return Object.fromEntries(tickets.flatMap(snapshot => {
    if (!snapshot.exists || !isPublishedTicketAwaitingResults(snapshot.data() as Tip)) return [];
    const first = getFirstConfirmedTicketKickoff(snapshot.data() as Tip);
    return Number.isFinite(first) ? [[snapshot.id, new Date(first).toISOString()]] : [];
  }));
}
export const buyerView = (purchase: TicketPurchase, available = false) => {
  const { approvedBy, ...safe } = purchase;
  return { ...safe, paymentAvailable: purchase.status === 'pending' && available };
};

export const purchaseMatchesProduct = (tip: Tip | undefined, purchase: TicketPurchase) => {
  try { return Boolean(tip && productFor(tip) === purchase.productId); }
  catch { return false; }
};

export const buildTicketPurchase = (owner: { uid: string; email: string }, tip: Tip, now: Date, reference: string): TicketPurchase => {
  const id = ticketPurchaseId(owner.uid, tip.id);
  const productId = productFor(tip), product = SINGLE_TICKET_PRODUCTS[productId];
  const configuredRate = Number(process.env.VITE_EUR_RSD_RATE);
  const exchangeRate = Number.isFinite(configuredRate) && configuredRate > 0 ? configuredRate : DEFAULT_EUR_RSD_RATE;
  return {
    id, userId: owner.uid, userEmail: owner.email, ticketId: tip.id, productId, productName: product.name,
    priceEur: product.priceEur, priceRsd: Math.round(product.priceEur * exchangeRate), exchangeRate, ticketDate: tip.date,
    ticketCode: resolveTicketCode(tip, generateTicketCode(true, tip.publishedDate || tip.date, tip.publishedTime || '12:00', tip.id)),
    reference, status: 'pending', createdAt: now.toISOString(), updatedAt: now.toISOString(),
  };
};

export async function requestTicketPurchase(db: Firestore, actor: PurchaseActor, ticketId: string, now?: Date) {
  assertPurchaseActor(actor);
  if (!validPurchaseTicketId(ticketId)) throw new TicketPurchaseError('Neispravan tiket.');
  const id = ticketPurchaseId(actor.uid, ticketId), ref = db.collection(COLLECTION).doc(id);
  return db.runTransaction(async transaction => {
    const [existing, ticket, summary, profile] = await transaction.getAll(ref, db.doc(`tickets/${ticketId}`), db.doc(`publicTickets/${ticketId}`), db.doc(`users/${actor.uid}`));
    const checkedAt = now ?? new Date();
    if (!profile.exists || ['blocked'].includes(profile.data()?.status) || profile.data()?.accountStatus === 'blocked') {
      throw new TicketPurchaseError('Nalog nije dostupan za kupovinu.', 403);
    }
    if (existing.exists) {
      const row = { ...existing.data(), id } as TicketPurchase;
      if (row.userId !== actor.uid || row.ticketId !== ticketId) throw new TicketPurchaseError('Zahtev nije dostupan.', 403);
      if (row.status === 'revoked') throw new TicketPurchaseError('Pristup je ukinut. Obratite se podršci.', 409);
      const tip = ticket.exists ? { ...ticket.data(), id: ticketId } as Tip : undefined;
      let sameProduct = false;
      try { sameProduct = Boolean(tip && productFor(tip) === row.productId); } catch { /* Invalidated product. */ }
      return buyerView(row, sameProduct && paymentAvailable(tip, summary.data() as Tip, checkedAt));
    }
    const tip = ticket.exists ? { ...ticket.data(), id: ticketId } as Tip : undefined;
    const publicTip = summary.data() as Tip | undefined;
    assertPublished(tip, publicTip);
    productFor(tip!);
    assertTicketPaymentAvailable(tip, publicTip, checkedAt);
    const reference = await reservePaymentReference(db, transaction, id);
    const preparedAt = now ?? new Date();
    assertTicketPaymentAvailable(tip, publicTip, preparedAt);
    const purchase = buildTicketPurchase(actor, tip!, preparedAt, reference);
    transaction.create(ref, plain(purchase));
    return buyerView(purchase, true);
  });
}

export async function setTicketPurchaseStatus(db: Firestore, actor: PurchaseActor, id: string, status: 'approved' | 'revoked', paymentVerified: boolean, now = new Date()) {
  assertAdmin(actor);
  if (!/^[a-f0-9]{64}$/.test(id)) throw new TicketPurchaseError('Neispravan zahtev.');
  if (status === 'approved' && paymentVerified !== true) throw new TicketPurchaseError('Potvrdite da je uplata proverena.');
  const ref = db.collection(COLLECTION).doc(id);
  return db.runTransaction(async transaction => {
    const record = await transaction.get(ref);
    if (!record.exists) throw new TicketPurchaseError('Zahtev nije pronađen.', 404);
    const row = { ...record.data(), id } as TicketPurchase;
    if (ticketPurchaseId(row.userId, row.ticketId) !== id) throw new TicketPurchaseError('Podaci zahteva nisu ispravni.', 409);
    const guest = row.buyerType === 'guest';
    if (guest && !/^guest:[a-f0-9]{64}$/.test(row.userId)) throw new TicketPurchaseError('Podaci zahteva nisu ispravni.', 409);
    if (status === 'approved') {
      const [ticket, summary, profile] = await transaction.getAll(db.doc(`tickets/${row.ticketId}`), db.doc(`publicTickets/${row.ticketId}`), ...(guest ? [] : [db.doc(`users/${row.userId}`)]));
      if (!guest && (!profile?.exists || profile.data()?.status === 'blocked' || profile.data()?.accountStatus === 'blocked')) {
        throw new TicketPurchaseError('Nalog korisnika je blokiran ili uklonjen.', 409);
      }
      const tip = ticket.exists ? { ...ticket.data(), id: row.ticketId } as Tip : undefined;
      assertPublished(tip, summary.exists ? summary.data() as Tip : undefined);
      if (productFor(tip!) !== row.productId) throw new TicketPurchaseError('Kategorija tiketa je promenjena. Proverite zahtev.', 409);
    }
    if (row.status === status) return row;
    const updated: TicketPurchase = { ...row, status, updatedAt: now.toISOString(),
      ...(status === 'approved' ? { approvedAt: now.toISOString(), approvedBy: actor.uid } : {}) };
    transaction.set(ref, plain(updated));
    return updated;
  });
}

export async function readTicketPurchases(db: Firestore, actor: PurchaseActor, ticketIds: string[], now = new Date()) {
  assertPurchaseActor(actor);
  if (ticketIds.length > 50 || ticketIds.some(id => !validPurchaseTicketId(id))) throw new TicketPurchaseError('Neispravan izbor tiketa.');
  if (!ticketIds.length) return { purchases: [], tickets: [] };
  const records = await db.runTransaction(async transaction => {
    const ids = [...new Set(ticketIds)];
    const [profile, ...purchases] = await transaction.getAll(db.doc(`users/${actor.uid}`), ...ids.map(ticketId => db.doc(`${COLLECTION}/${ticketPurchaseId(actor.uid, ticketId)}`)));
    if (!profile.exists || profile.data()?.status === 'blocked' || profile.data()?.accountStatus === 'blocked') throw new TicketPurchaseError('Nalog je blokiran ili uklonjen.', 403);
    return Promise.all(ids.map(async (ticketId, index) => {
    const id = ticketPurchaseId(actor.uid, ticketId);
    const record = purchases[index];
    if (!record.exists) return null;
    const row = { ...record.data(), id } as TicketPurchase;
    if (row.userId !== actor.uid || row.ticketId !== ticketId) return null;
    const [ticket, summary] = await transaction.getAll(db.doc(`tickets/${ticketId}`), db.doc(`publicTickets/${ticketId}`));
    const tip = ticket.exists ? { ...ticket.data(), id: ticketId } as Tip : undefined;
    const published = tip && summary.exists && tip.publicationStatus === TipPublicationStatus.PUBLISHED && summary.data()?.publicationStatus === TipPublicationStatus.PUBLISHED;
    let sameProduct = false;
    if (published) {
      try { sameProduct = productFor(tip!) === row.productId; } catch { /* A recategorized ticket requires admin review. */ }
    }
    return { purchase: buyerView(row, sameProduct && paymentAvailable(tip, summary.data() as Tip, now)),
      ...(row.status === 'approved' && sameProduct ? { ticket: plain({ ...tip!, ticketCode: resolveTicketCode(tip!, row.ticketCode), locked: false }) } : {}) };
    }));
  });
  return { purchases: records.flatMap(row => row ? [row.purchase] : []), tickets: records.flatMap(row => row?.ticket ? [row.ticket] : []) };
}

export async function readAdminTicketPurchases(db: Firestore, actor: PurchaseActor) {
  assertAdmin(actor);
  const snapshot = await db.collection(COLLECTION).orderBy('createdAt', 'desc').limit(100).get();
  return snapshot.docs.map(value => ({ ...value.data(), id: value.id } as TicketPurchase));
}
