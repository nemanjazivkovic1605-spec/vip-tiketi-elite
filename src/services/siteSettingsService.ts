import { collection, doc, getDoc, getDocs, limit, query, serverTimestamp, where, writeBatch } from 'firebase/firestore';
import { db } from '../lib/firebase';
import type { AppSettings, Tip } from '../types';
import { TicketStatus, TipPublicationStatus } from '../types';
import { activeTicketDateRange } from '../utils/activeTickets';
import { getTicketProductType } from '../utils/ticketProduct';
import { normalizeSiteSettings } from '../utils/siteSettings';
import { mapSafePickForPublic } from './tickets/ticketMappers';

const settingsRef = doc(db, 'settings', 'site');
const publicSafePicks = collection(db, 'publicSafePicks');
let cached: { value: AppSettings; expiresAt: number } | undefined;

const withoutUndefined = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));

export const siteSettingsService = {
  async getSettings(forceRefresh = false): Promise<AppSettings> {
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.value;
    try {
      const snapshot = await getDoc(settingsRef);
      const value = normalizeSiteSettings(snapshot.exists() ? snapshot.data() as Partial<AppSettings> : undefined);
      cached = { value, expiresAt: Date.now() + 15_000 };
      return value;
    } catch (error) {
      if (cached && !forceRefresh) return cached.value;
      throw error;
    }
  },

  async saveSettings(input: AppSettings): Promise<void> {
    const value = normalizeSiteSettings(input);
    const { first, last } = activeTicketDateRange();
    const [existingPublic, nearbyTickets] = await Promise.all([
      getDocs(query(publicSafePicks, limit(450))),
      getDocs(query(collection(db, 'tickets'), where('date', '>=', first), where('date', '<=', last), limit(250))),
    ]);
    if (existingPublic.size >= 450) {
      throw new Error('Promena režima je prekinuta: broj Safe Pick projekcija je neočekivano velik; nije izvršen nijedan upis.');
    }
    const operations = new Map<string, Tip | null>();
    existingPublic.docs.forEach((snapshot) => operations.set(snapshot.id, null));

    for (const snapshot of nearbyTickets.docs) {
      const tip = { ...snapshot.data(), id: snapshot.id } as Tip;
      if (getTicketProductType(tip) !== 'safe_pick'
        || tip.publicationStatus !== TipPublicationStatus.PUBLISHED
        || ![TicketStatus.PENDING, TicketStatus.POSTPONED].includes(tip.status)) continue;
      operations.set(snapshot.id, mapSafePickForPublic(tip));
    }

    if (operations.size + 1 > 450) {
      throw new Error('Podešavanje nije sačuvano: broj aktivnih Safe Pick projekcija prelazi bezbedni batch limit.');
    }

    const batch = writeBatch(db);
    operations.forEach((tip, id) => {
      const ref = doc(db, 'publicSafePicks', id);
      if (tip) batch.set(ref, withoutUndefined(tip as unknown as Record<string, unknown>));
      else batch.delete(ref);
    });
    batch.set(settingsRef, { ...value, updatedAt: serverTimestamp() }, { merge: true });
    await batch.commit();
    cached = { value, expiresAt: Date.now() + 15_000 };
  },

  async updateSafePickAccess(mode: AppSettings['safePickAccess']): Promise<AppSettings> {
    const current = await this.getSettings(true);
    const next = { ...current, safePickAccess: mode };
    await this.saveSettings(next);
    return next;
  },
};
