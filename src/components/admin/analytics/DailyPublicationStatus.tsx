import React, { useEffect, useRef, useState } from 'react';
import { auth } from '../../../lib/firebase';

type Status = {
  date: string;
  checkedAt: string;
  projectionCount: number;
  latestObservedPublishedAt: string | null;
  latestObservedAutomatedPublishedAt: string | null;
  truncated: boolean;
};

const formatTime = (value: string | null) => value
  ? new Intl.DateTimeFormat('sr-Latn-RS', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Belgrade' }).format(new Date(value))
  : 'Nema potvrđenog vremena u pregledanim podacima';

export default function DailyPublicationStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
  }, []);

  const check = async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setStatus(null);
    setMessage('');
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('Admin authentication required');
      const response = await fetch('/api/daily-picks?mode=publication-status', {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal,
      });
      if (!response.ok) throw new Error('Status unavailable');
      const result: Status = await response.json();
      if (!controller.signal.aborted) setStatus(result);
    } catch {
      if (active.current === controller)
        setMessage(controller.signal.aborted ? 'Provera je prekinuta ili traje predugo.' : 'Status FREE objave trenutno nije dostupan.');
    } finally {
      clearTimeout(timer);
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <section aria-label="Stanje dnevne FREE objave" className="space-y-2 rounded-lg border border-white/15 p-4 text-sm">
      <h2 className="font-semibold">Stanje dnevne FREE objave</h2>
      <button type="button" onClick={() => void check()} disabled={busy}
        className="min-h-11 rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold hover:border-gold-500/50 disabled:opacity-40">
        {busy ? 'Proveravam…' : 'Proveri današnju objavu'}
      </button>
      <div aria-live="polite">
        {message && <p>{message}</p>}
        {status && (
          <>
            <p>Datum mečeva: {status.date} · FREE zapisa: {status.projectionCount}{status.truncated ? ' (parcijalni uzorak)' : ''}</p>
            <p>Poslednja zabeležena objava: {formatTime(status.latestObservedPublishedAt)}</p>
            <p>Poslednja zabeležena automatska objava: {formatTime(status.latestObservedAutomatedPublishedAt)}</p>
            <p>Provereno: {formatTime(status.checkedAt)}</p>
          </>
        )}
      </div>
    </section>
  );
}
