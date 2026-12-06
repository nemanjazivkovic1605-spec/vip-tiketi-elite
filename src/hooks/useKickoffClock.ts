import { useEffect, useState } from 'react';

export function useKickoffClock(kickoffs: number[]) {
  const [now, setNow] = useState(Date.now);
  const nextKickoff = Math.min(...kickoffs.filter(kickoff => kickoff > now));

  useEffect(() => {
    const update = () => setNow(Date.now());
    const timeout = Number.isFinite(nextKickoff)
      ? window.setTimeout(update, Math.max(0, Math.min(nextKickoff - Date.now(), 2_147_483_647)))
      : undefined;
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener('visibilitychange', update);
    };
  }, [nextKickoff, now]);

  return now;
}
