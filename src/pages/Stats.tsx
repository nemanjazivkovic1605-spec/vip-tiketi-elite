import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Award, BarChart3, ChevronRight, Lock, Target, TrendingUp, Zap } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { mockTipsService } from '../services/mockTips';
import { readPublicStatsView } from '../services/publicStatsSummary';
import { resetPublicTicketDataCache } from '../services/publicTicketData';
import { GlobalStats, MonthlyStats, TicketStatus, Tip, type TicketProductType } from '../types';
import { getTicketUnitsStake, isPredictionLockedForUser } from '../utils/tickets';
import { useAuth } from '../hooks/useAuth';
import { useAdminHistoryEdits } from '../hooks/useAdminHistoryEdits';
import DataLoadFailure from '../components/utils/DataLoadFailure';
import { withTimeout } from '../utils/async';
import { formatLeagueName } from '../utils/leagueMapper';
import { calculateStats } from '../utils/ticketStats';
import { getTicketProductType } from '../utils/ticketProduct';
import { formatHistoryMonth } from '../utils/historyMonths';
import { formatPublicStatsDate } from '../utils/publicStats';
const AdminTicketEditor = lazy(() => import('../components/admin/AdminTicketEditor'));

const formatPercent = (value = 0) => `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`;
const formatUnits = (value = 0) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}u`;
const formatRsd = (value = 0) => `${value >= 0 ? '+' : ''}${value.toLocaleString('sr-RS')} RSD`;
const filterLabels = {
  all: 'Svi tipovi',
  vip_monthly: 'VIP mesečni tipovi',
  elite_ticket: 'Elite tiket',
  safe_pick: 'Safe Pick',
} satisfies Record<'all' | TicketProductType, string>;
type StatsFilter = keyof typeof filterLabels;
type TicketFormat = 'singl' | 'dubl' | 'tripl' | 'combo';

const getStatsFilter = (category: string | null): StatsFilter => {
  if (category === 'vip_monthly' || category === 'elite_ticket' || category === 'safe_pick') return category;
  return 'all';
};

const getTicketFormat = (tip: Tip): TicketFormat => {
  const matchCount = tip.matches?.length || 0;
  if (matchCount === 1) return 'singl';
  if (matchCount === 2) return 'dubl';
  if (matchCount === 3) return 'tripl';
  return 'combo';
};

const getFormatStats = (stats: GlobalStats | null) => {
  const tickets = stats?.monthlyBreakdown.flatMap((month) => month.tickets) || [];
  return (['singl', 'dubl', 'tripl', 'combo'] as const).map((format) => ({
    format,
    stats: stats?.formatStats?.[format] || calculateStats(tickets.filter((tip) => getTicketFormat(tip) === format)),
  }));
};

const statusMeta = (status: TicketStatus) => {
  if (status === TicketStatus.WON) return { label: '✓ POGOĐENO', className: 'text-green-300 bg-green-500/10 border-green-500/20' };
  if (status === TicketStatus.LOST) return { label: '✕ PROMAŠENO', className: 'text-red-300 bg-red-500/10 border-red-500/20' };
  if (status === TicketStatus.POSTPONED) return { label: 'ODLOŽENO', className: 'text-orange-200 bg-orange-400/10 border-orange-300/25' };
  if (status === TicketStatus.REFUND) return { label: 'KVOTA 1 / POVRAT', className: 'text-sky-100 bg-sky-300/10 border-sky-300/25' };
  return { label: 'AKTIVAN', className: 'text-neutral-400 bg-white/5 border-white/10' };
};

const ticketRows = (tickets: Tip[]) =>
  tickets.flatMap((tip) =>
    tip.matches.map((match, index) => ({
      id: `${tip.id}-${match.id || index}`,
      ticket: tip,
      match,
    })),
  );

export default function Stats() {
  const { user, isAdmin, canAccessFree, canAccessVip } = useAuth();
  const { applyAdminHistoryEdits, rememberAdminHistoryEdit } = useAdminHistoryEdits(isAdmin);
  const [searchParams, setSearchParams] = useSearchParams();
  const statsFilter = getStatsFilter(searchParams.get('category'));
  const [stats, setStats] = useState<GlobalStats | null>(null);
  const [loadedFilter, setLoadedFilter] = useState<StatsFilter | null>(null);
  const [showSavedStats, setShowSavedStats] = useState(false);
  const [statsDate, setStatsDate] = useState<string | null>(null);
  const [comparisonStats, setComparisonStats] = useState<{ elite: GlobalStats | null; safe: GlobalStats | null; monthly: GlobalStats | null }>({ elite: null, safe: null, monthly: null });
  const [selectedMonth, setSelectedMonth] = useState<MonthlyStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [editingTip, setEditingTip] = useState<Tip | null>(null);
  const [loadError, setLoadError] = useState('');
  const [monthTips, setMonthTips] = useState<Tip[]>([]);
  const [monthCursor, setMonthCursor] = useState<string | undefined>();
  const [monthHasMore, setMonthHasMore] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [monthLoading, setMonthLoading] = useState(false);
  const [monthLoadError, setMonthLoadError] = useState(false);
  const statsRequest = useRef(0);
  const monthRequest = useRef(0);
  const monthDetailsRef = useRef<HTMLDivElement>(null);
  const [monthDetailsVisible, setMonthDetailsVisible] = useState(false);

  useEffect(() => {
    const element = monthDetailsRef.current;
    if (!element || monthDetailsVisible) return;
    if (typeof IntersectionObserver === 'undefined') {
      setMonthDetailsVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setMonthDetailsVisible(true);
      observer.disconnect();
    }, { rootMargin: '240px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [loading, monthDetailsVisible]);

  const fetchData = async (showLoading = false, filter: StatsFilter = statsFilter) => {
    const request = ++statsRequest.current;
    if (showLoading) setLoading(true);
    setLoadError('');
    try {
      const [statsBundle, statsView] = await withTimeout(
        Promise.all([mockTipsService.getPublicStatsBundle(filter), readPublicStatsView()]),
        'Statistika se učitava predugo. Pokušajte ponovo.',
      );
      if (request !== statsRequest.current) return;
      const nextStats = statsBundle.selected;

      setStats(nextStats);
      setShowSavedStats(statsView.freshness !== 'current');
      setStatsDate(statsView.summary?.generatedAt ?? null);
      setRefreshVersion((version) => version + 1);
      setComparisonStats({
        elite: statsBundle.elite,
        safe: statsBundle.safe,
        monthly: statsBundle.monthly,
      });
      setSelectedMonth((current) => {
        if (!current) return nextStats.monthlyBreakdown[0] || null;
        return nextStats.monthlyBreakdown.find((month) => month.key === current.key) || nextStats.monthlyBreakdown[0] || null;
      });
    } catch (error) {
      if (request !== statsRequest.current) return;
      console.error('Statistics load failed:', error);
      if (showLoading) setStats(null);
      setLoadError('Statistika trenutno nije dostupna.');
    } finally {
      if (request === statsRequest.current) {
        setLoadedFilter(filter);
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void fetchData(true, statsFilter);
    const unsubscribe = mockTipsService.subscribePublicStats(() => void fetchData(false, statsFilter));
    return () => {
      statsRequest.current++;
      unsubscribe();
    };
  }, [statsFilter]);

  const openAdminEditor = async (tip: Tip) => {
    try {
      setEditingTip(await mockTipsService.getAdminTipById(tip.id) || tip);
    } catch (error) {
      console.error('Admin statistics ticket load failed:', error);
      setEditingTip(tip);
    }
  };

  useEffect(() => {
    const version = ++monthRequest.current;
    let active = true;
    setMonthTips([]);
    setMonthCursor(undefined);
    setMonthHasMore(false);
    setMonthLoadError(false);
    setMonthLoading(Boolean(selectedMonth && monthDetailsVisible));
    if (selectedMonth && monthDetailsVisible) void mockTipsService.getHistoryPage({ month: selectedMonth.key, category: statsFilter }).then((page) => {
      if (active) { setMonthTips(page.tips); setMonthCursor(page.cursor); setMonthHasMore(page.hasMore); }
    }).catch(() => { if (active && version === monthRequest.current) setMonthLoadError(true); })
      .finally(() => { if (active && version === monthRequest.current) setMonthLoading(false); });
    return () => { active = false; monthRequest.current++; };
  }, [selectedMonth?.key, statsFilter, refreshVersion, monthDetailsVisible]);
  const loadMonthPage = async () => {
    if (!selectedMonth || monthLoading) return;
    const version = monthRequest.current;
    setMonthLoading(true);
    setMonthLoadError(false);
    try {
      const page = await mockTipsService.getHistoryPage({ month: selectedMonth.key, category: statsFilter, cursor: monthCursor });
      if (version !== monthRequest.current) return;
      setMonthTips((current) => [...current, ...page.tips.filter((tip) => !current.some((item) => item.id === tip.id))]);
      setMonthCursor(page.cursor);
      setMonthHasMore(page.hasMore);
    } catch {
      if (version === monthRequest.current) setMonthLoadError(true);
    } finally { if (version === monthRequest.current) setMonthLoading(false); }
  };
  const retryMonthPage = () => {
    resetPublicTicketDataCache();
    void loadMonthPage();
  };
  const selectedMonthKey = selectedMonth?.key;
  const selectedTicketRows = useMemo(() => {
    if (!isAdmin) return ticketRows(monthTips);
    // Local admin confirmations must not move a row into the wrong month or
    // product filter, nor write through to the public snapshot.
    const current = applyAdminHistoryEdits(monthTips).filter((tip) => tip.date.slice(0, 7) === selectedMonthKey
      && (statsFilter === 'all' || getTicketProductType(tip) === statsFilter));
    return ticketRows(current);
  }, [monthTips, selectedMonthKey, statsFilter, isAdmin, applyAdminHistoryEdits]);
  const hasPublicStats = Boolean(stats?.completedCount);

  const overviewCards = useMemo(() => [
    { label: 'ROI', value: hasPublicStats ? formatPercent(stats?.roi ?? 0) : '—', desc: '(Neto jedinice ÷ uložene jedinice bez povrata) × 100', icon: <TrendingUp className="text-gold-500" /> },
    { label: 'Prolaznost', value: hasPublicStats ? `${stats?.hitRate ?? 0}%` : '—', desc: 'Pogođeni tiketi ÷ (pogođeni + promašeni)', icon: <Target className="text-gold-500" /> },
    { label: 'Prosečna kvota', value: hasPublicStats ? (stats?.averageOdds ?? 0).toFixed(2) : '—', desc: 'Prosek kvota na završenim tiketima', icon: <BarChart3 className="text-gold-500" /> },
    { label: 'Neto rezultat', value: hasPublicStats ? formatUnits(stats?.unitsProfit ?? 0) : '—', desc: 'Neto rezultat u jedinicama', icon: <Award className="text-gold-500" /> },
    { label: 'Preračunato u RSD', value: hasPublicStats ? formatRsd(stats?.monthlyProfit ?? 0) : '—', desc: 'Primer obračuna pri vrednosti od 1.000 RSD po jedinici', icon: <TrendingUp className="text-gold-500" /> },
    {
      label: 'Završeni Tiketi',
      value: hasPublicStats ? stats?.completedCount ?? 0 : '—',
      desc: hasPublicStats ? `${stats?.winCount ?? 0}W • ${stats?.lossCount ?? 0}L${stats?.refundCount ? ` • ${stats?.refundCount}V` : ''}` : 'Javni indeks je u pripremi',
      icon: <Zap className="text-gold-500" />,
    },
  ], [hasPublicStats, stats]);

  const productOverview = useMemo(() => {
    const elite = comparisonStats.elite;
    const safe = comparisonStats.safe;
    const monthly = comparisonStats.monthly;

    if (!elite || !safe || !monthly || (!elite.completedCount && !safe.completedCount && !monthly.completedCount)) return null;

    return { elite, safe, monthly };
  }, [comparisonStats]);
  const eliteFormatStats = useMemo(() => getFormatStats(comparisonStats.elite), [comparisonStats.elite]);
  const safeFormatStats = useMemo(() => getFormatStats(comparisonStats.safe), [comparisonStats.safe]);

  const monthOptions = stats?.monthlyBreakdown || [];
  const firstMonth = monthOptions[monthOptions.length - 1]?.key;
  const lastMonth = monthOptions[0]?.key;
  const period = firstMonth && lastMonth
    ? `${formatHistoryMonth(firstMonth)}${firstMonth !== lastMonth ? ` – ${formatHistoryMonth(lastMonth)}` : ''}`
    : 'Svi dostupni meseci';

  if (loading || loadedFilter !== statsFilter) {
    return (
      <div className="min-h-[50vh] flex flex-col items-center justify-center gap-4" role="status">
        <div aria-hidden="true" className="w-10 h-10 border-4 border-gold-500 border-t-transparent rounded-full animate-spin"></div>
        <p className="text-sm text-neutral-400">Učitavamo performanse za kategoriju {filterLabels[statsFilter]}.</p>
      </div>
    );
  }

  if (loadError && !stats) {
    return (
      <div className="mx-auto max-w-4xl px-6 py-16">
        <DataLoadFailure message={loadError} onRetry={() => void fetchData(true)} />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-6 py-10">
      <div className="text-center mb-10">
        <h1 className="text-4xl md:text-5xl font-display font-bold mb-4">Naše <span className="gold-text">performanse</span></h1>
        <p className="text-neutral-400">Završeni javno objavljeni tiketi i njihov istorijski učinak.</p>
      </div>

      <div className="mb-6 flex flex-wrap justify-center gap-2" role="group" aria-label="Kategorija tiketa">
        {(Object.keys(filterLabels) as StatsFilter[]).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={statsFilter === option}
            onClick={() => {
              setSearchParams((current) => {
                const next = new URLSearchParams(current);
                next.set('category', option);
                return next;
              }, { preventScrollReset: true });
            }}
            className={`rounded-full border px-4 py-2 text-[10px] font-black uppercase tracking-widest transition ${
              statsFilter === option
                ? option === 'elite_ticket'
                  ? 'border-gold-500 bg-gold-500 text-black shadow-[0_0_24px_rgba(245,124,0,0.18)]'
                  : option === 'safe_pick'
                    ? 'border-blue-400 bg-blue-400 text-black shadow-[0_0_24px_rgba(37,99,235,0.16)]'
                    : option === 'vip_monthly'
                      ? 'border-purple-400 bg-purple-400 text-black shadow-[0_0_24px_rgba(168,85,247,0.16)]'
                    : 'border-gold-500 bg-gold-500 text-black'
                : option === 'elite_ticket'
                  ? 'border-gold-500/20 bg-gold-500/8 text-gold-100 hover:border-gold-500/50 hover:bg-gold-500/12'
                  : option === 'safe_pick'
                    ? 'border-blue-400/20 bg-blue-500/8 text-blue-100 hover:border-blue-400/50 hover:bg-blue-500/12'
                    : option === 'vip_monthly'
                      ? 'border-purple-400/20 bg-purple-500/8 text-purple-100 hover:border-purple-400/50 hover:bg-purple-500/12'
                    : 'border-white/10 bg-white/5 text-neutral-300 hover:border-gold-500/30 hover:text-gold-300'
            }`}
          >
            {filterLabels[option]}
          </button>
        ))}
      </div>

      {hasPublicStats && (
        <p className="mb-6 text-center text-sm text-neutral-400" role="status">
          {filterLabels[statsFilter]} · {period}
          {statsDate && <> · {showSavedStats ? 'Sačuvano stanje od' : 'Osveženo'} <time dateTime={statsDate}>{formatPublicStatsDate(statsDate)}</time></>}
          {!statsDate && showSavedStats && ' · Prikaz uključuje sačuvane podatke.'}
        </p>
      )}

      {!hasPublicStats && (
        <div className="mb-8 rounded-2xl border border-gold-500/20 bg-gold-500/[0.06] px-5 py-4 text-center">
          <p className="text-sm font-bold text-gold-100">Javna statistika je trenutno u pripremi.</p>
          <p className="mt-1 text-xs leading-5 text-neutral-500">Rezultati će se prikazati čim javni indeks završenih tiketa bude osvežen.</p>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 mb-12">
        {overviewCards.map((card, index) => (
          <motion.div
            key={card.label}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: index * 0.05 }}
            className="glass p-4 md:p-5 rounded-[1.6rem] relative overflow-hidden group hover:border-gold-500/30 transition-all"
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="p-2.5 bg-gold-500/10 rounded-2xl group-hover:scale-110 transition-transform">{card.icon}</div>
            </div>
            <div className="text-2xl md:text-3xl font-display font-black mb-1">{card.value}</div>
            <div className="text-xs md:text-sm font-bold text-neutral-200 mb-1">{card.label}</div>
            <p className="text-[11px] text-neutral-500">{card.desc}</p>
          </motion.div>
        ))}
      </div>

      {productOverview && (
        <div className="mb-12 grid gap-4 xl:grid-cols-3">
          <div className="glass rounded-[2rem] border border-purple-400/20 bg-gradient-to-br from-purple-500/10 via-transparent to-transparent p-5 md:p-6">
            <p className="text-[10px] uppercase tracking-[0.35em] text-purple-300">VIP MESEČNI TIPOVI statistika</p>
            <h2 className="mt-2 text-xl md:text-2xl font-display font-black">Dnevni VIP predlozi</h2>
            <p className="mt-2 text-sm text-neutral-400">Rezultati objavljenih tipova iz VIP paketa.</p>
            <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <article className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
                <div className="text-[10px] uppercase tracking-[0.3em] text-neutral-500">Tiketi</div>
                <div className="mt-2 text-2xl font-display font-black text-neutral-100">{productOverview.monthly.completedCount}</div>
                <p className="mt-1 text-xs text-neutral-400">{productOverview.monthly.winCount}/{productOverview.monthly.completedCount} pogođeno</p>
              </article>
              <article className="rounded-2xl border border-purple-400/30 bg-purple-500/10 p-4 shadow-[0_0_30px_rgba(168,85,247,0.12)]">
                <div className="text-[10px] uppercase tracking-[0.3em] text-purple-300">Prolaznost</div>
                <div className="mt-2 text-2xl font-display font-black text-purple-100">{productOverview.monthly.hitRate}%</div>
                <p className="mt-1 text-xs text-purple-100/90">Avg kvota {productOverview.monthly.averageOdds.toFixed(2)}</p>
              </article>
              <article className="rounded-2xl border border-white/10 bg-black/25 p-4">
                <div className="text-[10px] uppercase tracking-[0.3em] text-neutral-500">Profit / ROI</div>
                <div className="mt-2 text-2xl font-display font-black text-purple-300">{formatUnits(productOverview.monthly.unitsProfit)}</div>
                <p className="mt-1 text-xs text-neutral-400">ROI/Yield {formatPercent(productOverview.monthly.yield)}</p>
              </article>
            </div>
          </div>

          <div className="glass order-3 rounded-[2rem] border border-blue-400/20 bg-gradient-to-br from-blue-500/10 via-transparent to-transparent p-5 md:p-6">
            <p className="text-[10px] uppercase tracking-[0.35em] text-blue-300">SAFE PICK statistika</p>
            <h3 className="mt-2 text-xl md:text-2xl font-display font-black text-neutral-100">Stabilniji pick performanse</h3>
            <p className="mt-3 text-sm text-neutral-400">Odvojeno računanje za singlove, dublove i manje kombo predloge sa fokusom na prolaznost.</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <article className="rounded-2xl border border-white/10 bg-black/25 p-4">
                <div className="text-[10px] uppercase tracking-[0.3em] text-neutral-500">Tiketi</div>
                <div className="mt-2 text-xl font-display font-black text-blue-300">{productOverview.safe.completedCount}</div>
                <p className="mt-1 text-[10px] text-neutral-500">{productOverview.safe.winCount}/{productOverview.safe.completedCount} pogođeno</p>
              </article>
              <article className="rounded-2xl border border-white/10 bg-black/25 p-4">
                <div className="text-[10px] uppercase tracking-[0.3em] text-neutral-500">Prolaznost</div>
                <div className="mt-2 text-xl font-display font-black text-blue-300">{productOverview.safe.hitRate}%</div>
                <p className="mt-1 text-[10px] text-neutral-500">Avg kvota {productOverview.safe.averageOdds.toFixed(2)}</p>
              </article>
              <article className="rounded-2xl border border-white/10 bg-black/25 p-4">
                <div className="text-[10px] uppercase tracking-[0.3em] text-neutral-500">Profit / Yield</div>
                <div className="mt-2 text-xl font-display font-black text-blue-300">{formatUnits(productOverview.safe.unitsProfit)}</div>
                <p className="mt-1 text-[10px] text-neutral-500">{formatPercent(productOverview.safe.yield)}</p>
              </article>
            </div>
          </div>

          <div className="glass order-2 rounded-[2rem] border border-gold-500/20 bg-gradient-to-br from-gold-500/8 via-transparent to-transparent p-5 md:p-6">
            <p className="text-[10px] uppercase tracking-[0.35em] text-gold-400">ELITE TIKET statistika</p>
            <h3 className="mt-2 text-xl md:text-2xl font-display font-black text-neutral-100">Nova premium kategorija</h3>
            <p className="mt-3 text-sm text-neutral-400">Posebna statistika za ELITE TIKET, odvojena od VIP mesečnih tipova.</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-3 xl:grid-cols-1">
              <article className="rounded-2xl border border-white/10 bg-black/25 p-4">
                <div className="text-[10px] uppercase tracking-[0.3em] text-neutral-500">Tiketi</div>
                <div className="mt-2 text-xl font-display font-black text-gold-300">{productOverview.elite.completedCount}</div>
                <p className="mt-1 text-[10px] text-neutral-500">{productOverview.elite.winCount}/{productOverview.elite.completedCount} pogođeno</p>
              </article>
              <article className="rounded-2xl border border-white/10 bg-black/25 p-4">
                <div className="text-[10px] uppercase tracking-[0.3em] text-neutral-500">Prolaznost</div>
                <div className="mt-2 text-xl font-display font-black text-gold-300">{productOverview.elite.hitRate}%</div>
                <p className="mt-1 text-[10px] text-neutral-500">Avg kvota {productOverview.elite.averageOdds.toFixed(2)}</p>
              </article>
              <article className="rounded-2xl border border-white/10 bg-black/25 p-4">
                <div className="text-[10px] uppercase tracking-[0.3em] text-neutral-500">Profit / Yield</div>
                <div className="mt-2 text-xl font-display font-black text-gold-300">{formatUnits(productOverview.elite.unitsProfit)}</div>
                <p className="mt-1 text-[10px] text-neutral-500">{formatPercent(productOverview.elite.yield)}</p>
              </article>
            </div>
          </div>
        </div>
      )}

      {productOverview && (
        <section className="mb-12">
          <div className="mb-4">
            <p className="text-[10px] font-black uppercase tracking-[0.28em] text-gold-400">Format tiketa</p>
            <h2 className="mt-1 text-xl font-bold md:text-2xl">ELITE TIKET i SAFE PICK po formatu</h2>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {[
              { title: 'ELITE TIKET', accent: 'text-gold-300', border: 'border-gold-500/20', rows: eliteFormatStats },
              { title: 'SAFE PICK', accent: 'text-blue-300', border: 'border-blue-400/20', rows: safeFormatStats },
            ].map((group) => (
              <div key={group.title} className={`glass rounded-[1.5rem] border ${group.border} p-4 md:p-5`}>
                <h3 className={`mb-4 text-sm font-black uppercase tracking-[0.25em] ${group.accent}`}>{group.title}</h3>
                <div className="grid gap-2">
                  {group.rows.map(({ format, stats: formatStats }) => (
                    <article key={`${group.title}-${format}`} className="rounded-xl border border-white/10 bg-black/25 p-3">
                      <div className="mb-3 flex items-center justify-between gap-3">
                        <span className="font-display text-base font-black uppercase text-neutral-100">{format}</span>
                        <span className="text-[10px] font-black uppercase tracking-widest text-neutral-500">
                          {formatStats.winCount}/{formatStats.completedCount} pogođeno
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-[11px] text-neutral-300 sm:grid-cols-5">
                        <div>
                          <span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">Tiketa</span>
                          {formatStats.completedCount}
                        </div>
                        <div>
                          <span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">Prolaznost</span>
                          {formatStats.hitRate}%
                        </div>
                        <div>
                          <span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">Profit</span>
                          {formatUnits(formatStats.unitsProfit)}
                        </div>
                        <div>
                          <span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">ROI/Yield</span>
                          {formatPercent(formatStats.yield)}
                        </div>
                        <div>
                          <span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">Avg kvota</span>
                          {formatStats.averageOdds.toFixed(2)}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mb-5">
        <div className="mb-4 flex items-end justify-between gap-3">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.28em] text-gold-400">Pregled po mesecima</p>
            <h2 className="mt-1 text-xl font-bold md:text-2xl">Mesečna statistika</h2>
          </div>
          <p className="hidden text-xs text-neutral-500 sm:block">Kliknite mesec za detaljan pregled.</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {monthOptions.map((month) => (
            <button
              key={month.key}
              type="button"
              onClick={() => setSelectedMonth(month)}
              className={`rounded-xl border p-3.5 text-left transition-all ${
                selectedMonth?.key === month.key
                  ? 'border-gold-500/55 bg-gold-500/10 shadow-[0_0_18px_rgba(245,124,0,0.1)]'
                  : 'border-white/10 bg-white/[0.03] hover:border-gold-500/30 hover:bg-white/[0.05]'
              }`}
            >
              <div className="mb-3 flex items-center justify-between gap-3">
                <span className="font-display text-base font-black capitalize text-neutral-100">{month.month}</span>
                <ChevronRight size={15} className="text-gold-500" />
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-[11px] text-neutral-200">
                <div><span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">Tiketa</span>{month.totalTickets}</div>
                <div><span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">Prolaznost</span>{((month.wins / Math.max(month.totalTickets, 1)) * 100).toFixed(1)}%</div>
                <div><span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">Profit</span>{formatUnits(month.profitUnits)}</div>
                <div><span className="block text-[8px] font-black uppercase tracking-widest text-neutral-500">ROI</span>{formatPercent(month.roi)}</div>
              </div>
            </button>
          ))}
        </div>

        {monthOptions.length === 0 && (
          <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.03] px-4 py-8 text-center text-sm text-neutral-500">
            Javni mesečni pregled je trenutno u pripremi.
          </div>
        )}
      </section>

      <div ref={monthDetailsRef} className="glass rounded-xl p-4 md:p-5">
          <div className="flex items-start justify-between gap-4 mb-6">
            <div>
              <h2 className="text-2xl font-bold">Detaljan pregled</h2>
              <p className="text-sm text-neutral-500 capitalize">{selectedMonth?.month || 'Izaberi mesec'}</p>
            </div>
            {selectedMonth && (
              <div className="text-right">
                <div className="text-[10px] text-neutral-500 font-black uppercase tracking-widest">Units P/L</div>
                <div className={`text-2xl font-display font-black ${selectedMonth.profitUnits >= 0 ? 'text-green-300' : 'text-red-300'}`}>
                  {formatUnits(selectedMonth.profitUnits)}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 lg:hidden">
            {selectedTicketRows.map((row) => {
              const meta = statusMeta(row.ticket.status);
              const locked = isPredictionLockedForUser(row.ticket, user, canAccessFree, canAccessVip);
              return (
                <motion.button
                  key={row.id}
                  type="button"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  onClick={() => isAdmin && void openAdminEditor(row.ticket)}
                  className={`w-full rounded-xl border border-white/10 bg-white/[0.03] p-3 text-left ${isAdmin ? 'cursor-pointer hover:border-gold-500/30' : ''}`}
                >
                  <div className="mb-3 flex items-start justify-between gap-3">
                    <div>
                      <div className="text-[10px] font-black uppercase tracking-widest text-neutral-500">{row.ticket.date}</div>
                      <div className="mt-1 font-bold text-neutral-100">{row.match.homeTeam} - {row.match.awayTeam}</div>
                      <div className="mt-1 text-xs text-neutral-500">{formatLeagueName(row.match.league)}</div>
                    </div>
                    <span className={`shrink-0 rounded-full border px-3 py-1 text-[9px] font-black uppercase tracking-widest ${meta.className}`}>
                      {meta.label}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="rounded-xl bg-black/25 p-3">
                      <span className="block text-[9px] font-black uppercase tracking-widest text-neutral-500">Tip</span>
                      <span className="font-black text-gold-400">{locked ? 'VIP TIP' : row.match.prediction}</span>
                    </div>
                    <div className="rounded-xl bg-black/25 p-3">
                      <span className="block text-[9px] font-black uppercase tracking-widest text-neutral-500">Kvota</span>
                      <span className="font-bold text-neutral-200">{row.match.odds.toFixed(2)}</span>
                    </div>
                    <div className="rounded-xl bg-black/25 p-3">
                      <span className="block text-[9px] font-black uppercase tracking-widest text-neutral-500">Units</span>
                      <span className="font-bold text-neutral-200">{getTicketUnitsStake(row.ticket).toFixed(2)}u</span>
                    </div>
                  </div>
                </motion.button>
              );
            })}
          </div>

          <div className="hidden lg:block">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[10px] text-neutral-500 uppercase tracking-widest border-b border-white/10">
                  <th className="py-3 pr-4">Datum</th>
                  <th className="py-3 pr-4">Sport / Liga</th>
                  <th className="py-3 pr-4">Meč</th>
                  <th className="py-3 pr-4">Tip</th>
                  <th className="py-3 pr-4">Kvota</th>
                  <th className="py-3 pr-4">Units</th>
                  <th className="py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                <AnimatePresence mode="popLayout">
                  {selectedTicketRows.map((row) => {
                    const meta = statusMeta(row.ticket.status);
                    const locked = isPredictionLockedForUser(row.ticket, user, canAccessFree, canAccessVip);
                    return (
                      <motion.tr
                        key={row.id}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => isAdmin && void openAdminEditor(row.ticket)}
                        className={`hover:bg-white/[0.02] transition-colors ${isAdmin ? 'cursor-pointer' : ''}`}
                      >
                        <td className="py-4 pr-4 text-neutral-300 font-bold">{row.ticket.date}</td>
                        <td className="py-4 pr-4 text-neutral-400">{formatLeagueName(row.match.league)}</td>
                        <td className="py-4 pr-4 font-bold text-neutral-100">{row.match.homeTeam} - {row.match.awayTeam}</td>
                        <td className="py-4 pr-4 text-gold-400 font-black">
                          {locked ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-gold-500/20 bg-gold-500/10 px-3 py-1 text-[10px] uppercase tracking-widest">
                              <Lock size={12} /> VIP TIP
                            </span>
                          ) : row.match.prediction}
                        </td>
                        <td className="py-4 pr-4 text-neutral-200 font-bold">{row.match.odds.toFixed(2)}</td>
                        <td className="py-4 pr-4 text-neutral-200 font-bold">{getTicketUnitsStake(row.ticket).toFixed(2)}u</td>
                        <td className="py-4">
                          <span className={`inline-flex rounded-full border px-3 py-1 text-[10px] font-black uppercase tracking-widest ${meta.className}`}>
                            {meta.label}
                          </span>
                        </td>
                      </motion.tr>
                    );
                  })}
                </AnimatePresence>
              </tbody>
            </table>
          </div>

          {!selectedMonth && (
            <div className="text-center py-16 text-neutral-500 font-bold">Izaberi mesec za detalje.</div>
          )}
          {selectedMonth && monthLoadError && (
            <div className="mt-4" role="alert">
              <DataLoadFailure message="Pregled meseca trenutno nije dostupan." onRetry={retryMonthPage} />
            </div>
          )}
          {selectedMonth && monthDetailsVisible && !monthLoading && !monthLoadError && selectedTicketRows.length === 0 && (
            <div role="status" aria-live="polite" className="mt-4 rounded-xl border border-dashed border-white/10 bg-white/[0.03] px-4 py-6 text-center text-sm text-neutral-500">
              Detalji tiketa za izabrani mesec nisu javno dostupni.
            </div>
          )}
          {monthHasMore && !monthLoadError && (
            <button type="button" disabled={monthLoading} onClick={() => void loadMonthPage()} className="mt-5 rounded-full border border-gold-500/30 px-5 py-2 text-sm text-gold-300 disabled:opacity-50">
              Ucitaj jos tiketa
            </button>
          )}
      </div>
      {isAdmin && editingTip && (
        <Suspense fallback={null}>
          <AdminTicketEditor
            tip={editingTip}
            onClose={() => setEditingTip(null)}
            onChanged={fetchData}
            onHistoryProjectionChanged={rememberAdminHistoryEdit}
          />
        </Suspense>
      )}
    </div>
  );
}

