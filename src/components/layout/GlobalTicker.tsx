import React, { useEffect, useState } from 'react';
import { TopNoticeBar } from '../home/HomeLandingComponents';
import { useLocation } from 'react-router-dom';
import { readPublicStatsView, subscribePublicStatsSummary } from '../../services/publicStatsSummary';
import type { GlobalStats } from '../../types';

export default function GlobalTicker() {
  const [stats, setStats] = useState<GlobalStats | null>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    let active = true;
    const loadStats = async () => {
      try {
        const { summary, freshness } = await readPublicStatsView();
        if (active) setStats(freshness === 'current' ? summary?.all ?? null : null);
      } catch {
        if (active) setStats(null);
      }
    };

    void loadStats();
    const unsubscribe = subscribePublicStatsSummary(() => void loadStats());
    const resume = () => {
      if (document.visibilityState === 'visible') void loadStats();
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      active = false;
      unsubscribe();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [pathname]);

  const hasPublicStats = Boolean(stats?.completedCount);

  return (
    <TopNoticeBar
      latestMonthProfitUnits={hasPublicStats ? stats?.monthlyBreakdown[0]?.profitUnits ?? null : null}
      latestMonthKey={hasPublicStats ? stats?.monthlyBreakdown[0]?.key ?? null : null}
      roi={hasPublicStats ? stats?.roi ?? null : null}
      completedCount={hasPublicStats ? stats?.completedCount ?? null : null}
      hitRate={hasPublicStats ? stats?.hitRate ?? null : null}
    />
  );
}

