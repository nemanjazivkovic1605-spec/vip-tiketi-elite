import type { Firestore } from 'firebase-admin/firestore';

const outcomes = ['published', 'no_candidates', 'no_slots', 'budget', 'error', 'partial'] as const;
type Outcome = typeof outcomes[number];
const sourceIssueCodes = ['fixtures_unavailable', 'odds_unavailable', 'predictions_unavailable', 'provider_limit', 'odds_not_configured'] as const;
export type PublicationSourceIssue = typeof sourceIssueCodes[number];
const counters = ['fixtures', 'upcoming', 'withOdds', 'predictionsChecked', 'candidates', 'groundedCandidates',
  'openFree', 'openVip', 'savedFree', 'savedVip'] as const;
type Counts = Record<typeof counters[number], number>;
export type PublicationAttempt = { at: string; outcome: Outcome; scanCompleted: boolean; sourceIssues: PublicationSourceIssue[] } & Counts;

export function publicationAttemptOutcome(counts: Pick<Counts, 'openFree' | 'openVip' | 'savedFree' | 'savedVip'>, budgetHit: boolean): Outcome {
  const saved = counts.savedFree + counts.savedVip;
  if (!counts.openFree && !counts.openVip) return 'no_slots';
  if (saved) return counts.savedFree < counts.openFree || counts.savedVip < counts.openVip ? 'partial' : 'published';
  return budgetHit ? 'budget' : 'no_candidates';
}

export function publicationAttempt(at: Date, outcome: Outcome, counts: Partial<Counts> = {}, scanCompleted = false,
  issues: readonly unknown[] = []): PublicationAttempt {
  const sourceIssues = sourceIssueCodes.filter(code => issues.includes(code));
  return { at: at.toISOString(), outcome, scanCompleted, sourceIssues, ...Object.fromEntries(counters.map(key => [key, counts[key] ?? 0])) } as PublicationAttempt;
}

// Return an explicit projection, never the entire private automation manifest.
export function readPublicationAttempt(value: unknown, now: Date): PublicationAttempt | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (!outcomes.includes(row.outcome as Outcome) || typeof row.at !== 'string' || typeof row.scanCompleted !== 'boolean') return null;
  const at = new Date(row.at);
  if (!Number.isFinite(at.getTime()) || at.getTime() > now.getTime() || at.toISOString() !== row.at) return null;
  const values: Partial<Counts> = {};
  for (const key of counters) {
    const count = row[key];
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
    values[key] = count;
  }
  return publicationAttempt(at, row.outcome as Outcome, values, row.scanCompleted, Array.isArray(row.sourceIssues) ? row.sourceIssues.slice(0, 10) : []);
}

export async function recordPublicationAttempt(db: Firestore, date: string, attempt: PublicationAttempt) {
  const ref = db.collection('dailyAutomation').doc(date);
  await db.runTransaction(async tx => {
    const previous = (await tx.get(ref)).data()?.lastAttempt;
    if (typeof previous?.at === 'string' && previous.at > attempt.at) return;
    tx.set(ref, { lastAttempt: attempt }, { merge: true });
  });
}

export function publicationIsDryRun(explicit: boolean, environment: string | undefined) {
  return explicit || environment === 'preview' || environment === 'development';
}

// Diagnostics failing must not change the outcome of an already committed publication.
export async function attemptPublicationDiagnostics(write: () => Promise<unknown>, reportFailure: () => void) {
  try { await write(); } catch { reportFailure(); }
}
