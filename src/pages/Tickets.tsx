import { useAdminHistoryEdits } from '../hooks/useAdminHistoryEdits';
import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { AlertCircle, CheckCircle2, ChevronRight, Clock, Lock, X, XCircle } from 'lucide-react';
import { mockTipsService } from '../services/mockTips';
import { Tip, TicketStatus, type TicketProductType } from '../types';
import { useAuth } from '../hooks/useAuth';
import DataLoadFailure from '../components/utils/DataLoadFailure';
import { withTimeout } from '../utils/async';
import { formatLeagueName } from '../utils/leagueMapper';
import {
  calculateTicketUnitsProfit,
  canReadVipAnalysis,
  formatFirstMatchStartAt,
  formatTicketPublishedAt,
  getTicketKind,
  getTicketUnitsStake,
  isPredictionLockedForUser,
} from '../utils/tickets';
import { getTicketProductLabel, getTicketProductTone, getTicketProductType } from '../utils/ticketProduct';
import { mapActiveTicketForAccess } from '../services/tickets/ticketMappers';
import { ticketPurchasesService } from '../services/ticketPurchasesService';
import { SINGLE_TICKET_PRODUCTS, type SingleTicketProductId } from '../utils/ticketPurchases';
import { getTicketFirstKickoff, getTicketSaleState } from '../utils/ticketAvailability';
import { isActiveTicketView } from '../utils/ticketView';
import { useKickoffClock } from '../hooks/useKickoffClock';
import { useModalDismiss } from '../hooks/useModalDismiss';

const getTicketVisuals = (tip: Tip, now: number) => {
  const { status } = tip;
  if (status === TicketStatus.WON) {
    return {
      card: 'border-[#262626] bg-[#141414] shadow-[0_12px_34px_rgba(0,0,0,0.24)] hover:border-[#343434]',
      badge: 'bg-green-400/10 text-green-300 border-green-400/25',
      label: '✓ PROŠAO',
      icon: <CheckCircle2 size={16} />,
      odds: 'text-neutral-100',
    };
  }

  if (status === TicketStatus.LOST) {
    return {
      card: 'border-[#262626] bg-[#141414] shadow-[0_12px_34px_rgba(0,0,0,0.24)] hover:border-[#343434]',
      badge: 'bg-red-500/10 text-red-300 border-red-500/25',
      label: '✕ PAO',
      icon: <XCircle size={16} />,
      odds: 'text-neutral-300',
    };
  }

  if (status === TicketStatus.POSTPONED) {
    return {
      card: 'border-[#262626] bg-[#141414] shadow-[0_12px_34px_rgba(0,0,0,0.24)] hover:border-[#343434]',
      badge: 'bg-orange-300/10 text-orange-200 border-orange-300/25',
      label: 'ODLOŽENO',
      icon: <AlertCircle size={16} />,
      odds: 'text-neutral-100',
    };
  }

  if (status === TicketStatus.REFUND) {
    return {
      card: 'border-[#262626] bg-[#141414] shadow-[0_12px_34px_rgba(0,0,0,0.24)] hover:border-[#343434]',
      badge: 'bg-sky-300/10 text-sky-100 border-sky-300/25',
      label: 'KVOTA 1 / POVRAT',
      icon: <AlertCircle size={16} />,
      odds: 'text-neutral-100',
    };
  }

  return {
    card: 'border-[#262626] bg-[#141414] shadow-[0_12px_34px_rgba(0,0,0,0.24)] hover:border-[#343434]',
    badge: 'bg-orange-400/12 text-orange-300 border-orange-400/30',
    label: getTicketFirstKickoff(tip) <= now ? '⏳ ZAPOČET' : '⏳ AKTIVAN',
    icon: <Clock size={16} />,
    odds: 'text-neutral-100',
  };
};

const formatUnits = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}u`;

const getSportMeta = (league = '') => {
  const normalizedLeague = league.toLowerCase();

  if (/nba|euroleague|basket|aba liga|acb|ncaa|fiba|bsl|lega a/.test(normalizedLeague)) {
    return { icon: '🏀', label: 'Košarka' };
  }

  if (/tenis|tennis|atp|wta/.test(normalizedLeague)) {
    return { icon: '🎾', label: 'Tenis' };
  }

  if (/odboj|volley/.test(normalizedLeague)) {
    return { icon: '🏐', label: 'Odbojka' };
  }

  return { icon: '⚽', label: 'Fudbal' };
};

const isActiveLockedTicket = (tip: Tip) => tip.locked === true && [TicketStatus.PENDING, TicketStatus.POSTPONED].includes(tip.status);

const formatPublishedAt = formatTicketPublishedAt;
const formatFirstMatchAt = formatFirstMatchStartAt;
const AdminTicketEditor = lazy(() => import('../components/admin/AdminTicketEditor'));
const HISTORY_PAGE_SIZE = 50;

export default function Tickets() {
  const { user, isVerified, isAdmin, canAccessFree, canAccessVip } = useAuth();
  const { applyAdminHistoryEdits, rememberAdminHistoryEdit } = useAdminHistoryEdits(isAdmin);
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const categoryParam = params.get('category');
  const initialCategory = (['elite_ticket', 'safe_pick', 'vip_monthly'].includes(categoryParam || '') ? categoryParam : 'all') as 'all' | TicketProductType;
  const [tips, setTips] = useState<Tip[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | TicketStatus>('all');
  const isActiveView = isActiveTicketView(location.pathname, location.search, filter);
  const [typeFilter, setTypeFilter] = useState<'all' | TicketProductType>(initialCategory);
  const [selectedTipState, setSelectedTip] = useState<Tip | null>(null);
  const [editingTip, setEditingTip] = useState<Tip | null>(null);
  const [openAnalysisId, setOpenAnalysisId] = useState<string | null>(null);
  const [accessMessage, setAccessMessage] = useState('');
  const [loadError, setLoadError] = useState('');
  const [purchaseError, setPurchaseError] = useState('');
  const [visibleCount, setVisibleCount] = useState(HISTORY_PAGE_SIZE);
  const [pageCursor, setPageCursor] = useState<string | undefined>();
  const [hasMoreTips, setHasMoreTips] = useState(false);
  const [savedThrough, setSavedThrough] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [purchaseAccess, setPurchaseAccess] = useState<{ userId: string; ids: string[] }>({ userId: '', ids: [] });
  useModalDismiss(Boolean(accessMessage), () => setAccessMessage(''));
  const requestVersion = useRef(0);

  useEffect(() => {
    void fetchData(true);
    return isActiveView ? mockTipsService.subscribeActiveTickets(() => void fetchData())
      : mockTipsService.subscribePublicStats(() => void fetchData());
  }, [filter, typeFilter, isActiveView, canAccessFree, canAccessVip, isAdmin, user?.id]);

  useEffect(() => {
    if (!isActiveView || !canAccessFree || canAccessVip || isAdmin) return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void fetchData(); }, 60000);
    return () => window.clearInterval(timer);
  }, [isActiveView, canAccessFree, canAccessVip, isAdmin, user?.id]);

  useEffect(() => {
    setTypeFilter(initialCategory);
    setFilter('all');
  }, [location.search, isActiveView]);

  useEffect(() => {
    setVisibleCount(HISTORY_PAGE_SIZE);
  }, [filter, typeFilter]);

  const fetchData = async (showLoading = false) => {
    const request = ++requestVersion.current;
    if (showLoading) setLoading(true);
    setLoadError('');
    try {
      let grantedIds: string[] = [];
      let grantError = '';
      const page = await withTimeout(
        isActiveView
          ? mockTipsService.getActiveTickets({ canAccessFree, canAccessVip: canAccessVip || isAdmin }).then(async tips => {
            if (canAccessFree && !canAccessVip && !isAdmin && tips.some(tip => tip.isVip)) {
              try {
                const purchased = await ticketPurchasesService.read(tips.filter(tip => tip.isVip).map(tip => tip.id));
                const byId = new Map(purchased.tickets.map(tip => [tip.id, tip]));
                grantedIds = purchased.tickets.map(tip => tip.id);
                tips = tips.map(tip => byId.get(tip.id) || tip);
              } catch {
                grantError = 'Pristup kupljenim tiketima trenutno nije moguće proveriti. Pokušajte ponovo.';
              }
            }
            return { tips, cursor: undefined as string | undefined, hasMore: false, snapshot: undefined };
          })
          : mockTipsService.getHistoryPage({ category: typeFilter, status: filter }),
        isActiveView ? 'Tiketi se ucitavaju predugo. Pokusajte ponovo.' : 'Istorija se učitava predugo. Pokušajte ponovo.',
      );
      if (request !== requestVersion.current) return;
      setTips(page.tips);
      setPurchaseAccess({ userId: user?.id || '', ids: grantedIds });
      setPurchaseError(grantError);
      setPageCursor(page.cursor);
      setHasMoreTips(page.hasMore);
      setSavedThrough(page.snapshot?.freshness === 'saved' ? page.snapshot.latestTicketDate : null);
      setVisibleCount(HISTORY_PAGE_SIZE);
    } catch (error) {
      console.error('History tickets load failed:', error);
      if (request === requestVersion.current) {
        setPurchaseAccess({ userId: '', ids: [] });
        setPurchaseError('');
        setLoadError('Istorija trenutno nije dostupna.');
      }
    } finally {
      if (request === requestVersion.current) setLoading(false);
    }
  };

  const purchasedTicketIds = purchaseAccess.userId === user?.id && canAccessFree ? purchaseAccess.ids : [];
  const hasPrivateTicketAccess = (tip: Tip) => canAccessVip || isAdmin || purchasedTicketIds.includes(tip.id);
  const accessibleTips = useMemo(() => isActiveView
    ? tips.map(tip => mapActiveTicketForAccess(tip, tip, { canAccessFree, canAccessVip: canAccessVip || isAdmin, purchasedTicketIds }))
    : applyAdminHistoryEdits(tips).filter(tip => [TicketStatus.WON, TicketStatus.LOST, TicketStatus.REFUND].includes(tip.status)),
  [tips, isActiveView, canAccessFree, canAccessVip, isAdmin, purchaseAccess, user?.id, applyAdminHistoryEdits]);
  const kickoffTimes = useMemo(() => accessibleTips.filter(tip => tip.status === TicketStatus.PENDING)
    .map(tip => getTicketFirstKickoff(tip)), [accessibleTips]);
  const now = useKickoffClock(kickoffTimes);
  const selectedTip = selectedTipState ? accessibleTips.find(tip => tip.id === selectedTipState.id) || null : null;
  useModalDismiss(Boolean(selectedTip), () => setSelectedTip(null));
  const filteredTips = useMemo(() => accessibleTips.filter((tip) => {
    const matchesStatus = filter === 'all' || tip.status === filter;
    const matchesType = typeFilter === 'all' || getTicketProductType(tip) === typeFilter;
    return matchesStatus && matchesType;
  }), [accessibleTips, filter, typeFilter]);
  const visibleTips = useMemo(() => filteredTips.slice(0, visibleCount), [filteredTips, visibleCount]);
  const loadMore = async () => {
    if (loadingMore) return;
    const request = requestVersion.current;
    setLoadingMore(true);
    try {
      const page = await mockTipsService.getHistoryPage({ category: typeFilter, status: filter, cursor: pageCursor });
      if (request !== requestVersion.current) return;
      setTips((current) => [...current, ...page.tips.filter((tip) => !current.some((existing) => existing.id === tip.id))]);
      setVisibleCount((count) => count + HISTORY_PAGE_SIZE);
      setPageCursor(page.cursor);
      setHasMoreTips(page.hasMore);
    } catch (error) { setLoadError('Istorija trenutno nije dostupna.'); }
    finally { setLoadingMore(false); }
  };

  const showVipPopup = (message: string) => {
    setAccessMessage(message);
  };

  const openAdminEditor = async (tip: Tip) => {
    try {
      setEditingTip(await mockTipsService.getAdminTipById(tip.id) || tip);
    } catch (error) {
      console.error('Admin history ticket load failed:', error);
      setEditingTip(tip);
    }
  };

  const renderPrediction = (tip: Tip, prediction: string) => {
    const locked = isPredictionLockedForUser(tip, user, canAccessFree, hasPrivateTicketAccess(tip));

    if (!locked) {
      return (
        <span className="text-sm font-bold text-neutral-100">
          {prediction}
        </span>
      );
    }

    return (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          showVipPopup(tip.isVip
            ? 'Aktivirajte VIP pristup ili kupite ovaj pojedinačni tiket.'
            : 'Prijavite se i potvrdite email adresu da biste videli ovaj tip.');
        }}
        className="inline-flex items-center gap-1 rounded-xl border border-gold-400/20 bg-gold-500/10 px-4 py-2 text-[10px] font-black text-gold-300 transition-all hover:border-gold-400/40"
      >
        <Lock size={12} /> {tip.isVip ? 'VIP TIP' : 'ZAKLJUČANO'}
      </button>
    );
  };

  const renderAnalysis = (tip: Tip) => {
    if (!tip.isVip) return null;

    const canRead = canReadVipAnalysis(tip, hasPrivateTicketAccess(tip));
    const analysis = canRead
      ? [tip.analysis, ...tip.matches.map((match) => match.analysis)]
        .map((value) => value?.trim())
        .filter(Boolean)
        .join('\n\n')
      : '';
    const isOpen = openAnalysisId === tip.id;

    return (
      <div className="border-t border-white/[0.08] pt-3">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            if (!canRead) {
              showVipPopup('Analiza je dostupna uz VIP pristup ili kupovinu ovog tiketa.');
              return;
            }
            setOpenAnalysisId((current) => current === tip.id ? null : tip.id);
          }}
          className="inline-flex items-center gap-2 rounded-full border border-gold-500/20 bg-gold-500/[0.06] px-3 py-2 text-[10px] font-black uppercase tracking-widest text-gold-300 transition-all hover:border-gold-500/40 hover:bg-gold-500/10"
        >
          {canRead ? <ChevronRight size={14} /> : <Lock size={14} />}
          Pogledaj analizu
        </button>
        {canRead && isOpen && (
          <p className="mt-4 whitespace-pre-line text-xs leading-7 text-neutral-300">
            {analysis || 'Analiza nije dodata za ovaj tip.'}
          </p>
        )}
      </div>
    );
  };

  const renderTicketBody = (tip: Tip, compact = false) => {
    const visuals = getTicketVisuals(tip, now);
    const category = getTicketProductType(tip);
    const isSafePick = category === 'safe_pick';
    const productId = isSafePick ? undefined : (Object.keys(SINGLE_TICKET_PRODUCTS) as SingleTicketProductId[])
      .find(id => SINGLE_TICKET_PRODUCTS[id].category === category);
    const saleState = getTicketSaleState(tip, now);

    if (isActiveLockedTicket(tip)) {
      const accessLabel = isSafePick ? 'Pokušajte ponovo da učitate besplatni promo tip'
        : !tip.isVip ? 'Prijavite se i potvrdite email da biste videli ovaj tip'
        : productId && saleState === 'open' ? 'Dostupno uz VIP pristup ili pojedinačnu kupovinu'
        : 'Dostupno VIP članovima';
      return (
        <div className={compact ? 'space-y-3' : 'space-y-3 px-4 pb-3'}>
          <div className="rounded-xl border border-gold-500/20 bg-black/25 p-4 text-center">
            <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-gold-500/30 bg-gold-500/10 text-gold-500">
              <Lock size={20} />
            </div>
            <h3 className="font-display text-lg font-black text-neutral-100">{isSafePick ? 'Safe Pick trenutno nije dostupan' : 'Meč zaključan'}</h3>
            <p className="mt-2 text-[10px] font-bold uppercase tracking-widest text-neutral-500">
              {accessLabel}
            </p>
            <div className="mt-4 grid gap-2 text-left text-xs sm:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <span className="block text-[9px] font-black uppercase tracking-widest text-neutral-500">Ticket code</span>
                <span className="font-display text-lg font-black text-gold-300">{tip.ticketCode || tip.id.slice(0, 8).toUpperCase()}</span>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <span className="block text-[9px] font-black uppercase tracking-widest text-neutral-500">Objavljeno</span>
                <span className="font-bold text-neutral-200">{formatPublishedAt(tip)}</span>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 sm:col-span-2">
                <span className="block text-[9px] font-black uppercase tracking-widest text-neutral-500">Početak meča</span>
                <span className="font-bold text-neutral-200">{formatFirstMatchAt(tip)}</span>
              </div>
            </div>
            {tip.isVip && productId && saleState === 'open' ? <Link
              to={`/checkout?product=${productId}&ticketId=${encodeURIComponent(tip.id)}`}
              onClick={event => event.stopPropagation()}
              onKeyDown={event => event.stopPropagation()}
              className="mt-4 inline-block rounded-xl bg-gold-500 px-4 py-3 text-xs font-black text-black"
            >Kupi ovaj tiket · {SINGLE_TICKET_PRODUCTS[productId].priceEur}€</Link> : null}
            {tip.isVip && productId && saleState !== 'open' && <p className="mt-4 text-xs text-neutral-400">
              {saleState === 'started' ? 'Kupovina je zatvorena nakon početka meča.' : 'Kupovina trenutno nije dostupna.'}
            </p>}
          </div>
        </div>
      );
    }

    return (
      <div className={compact ? 'space-y-3' : 'space-y-3 px-4 pb-3'}>
        {tip.matches.map((match, index) => {
          const league = formatLeagueName(match.league);
          const sport = getSportMeta(league);

          return (
          <div key={match.id || index} className="relative border-t border-[#262626] py-3 first:border-t-0">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-[9px] font-black uppercase tracking-widest">
                <span className="text-gold-300">{sport.icon} {sport.label}</span>
                <span className="text-neutral-600">•</span>
                <span className="truncate text-neutral-400">{league}</span>
              </div>
              {match.result && (
                <span className="text-xs font-display font-black tabular-nums text-neutral-300">
                  {match.result.replace(':', ' - ')}
                </span>
              )}
            </div>

            <div className="font-display text-lg font-bold leading-tight text-neutral-100">
              {match.homeTeam && match.awayTeam ? `${match.homeTeam} vs ${match.awayTeam}` : match.teams}
            </div>

            <div className="mt-3 flex items-center justify-between gap-3 border-t border-[#222] pt-2.5">
              <div className="flex items-center gap-1.5 text-sm">
                <span className="text-neutral-500">Tip:</span>
                {renderPrediction(tip, match.prediction)}
              </div>
              <div className="flex items-baseline gap-1.5 text-sm">
                <span className="text-neutral-500">Kvota:</span>
                <span className={`font-display text-base font-black ${visuals.odds}`}>{match.odds.toFixed(2)}</span>
              </div>
            </div>
          </div>
          );
        })}
        {renderAnalysis(tip)}
      </div>
    );
  };

  const selectedVisuals = selectedTip ? getTicketVisuals(selectedTip, now) : null;

  return (
    <div className="mx-auto max-w-[1500px] px-4 py-7 md:px-6 md:py-9">
      <div className="mb-7 text-center">
        <h1 className="mb-3 text-3xl font-display font-bold md:text-4xl">{isActiveView ? 'AKTIVNI' : 'ISTORIJA'} <span className="gold-text">{isActiveView ? 'TIKETI' : 'TIKETA'}</span></h1>
        <p className="text-neutral-400">{isActiveView ? 'Pogledajte aktuelne tikete. Safe Pick promo je dostupan bez naloga.' : 'Javni pregled svih završenih tiketa iz naše baze.'}</p>
      </div>

      <div className="mb-6 flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-black/25 p-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[9px] font-black uppercase tracking-widest text-neutral-500">Status</span>
          {(isActiveView ? ['all', TicketStatus.PENDING, TicketStatus.POSTPONED] : ['all', TicketStatus.PENDING, TicketStatus.WON, TicketStatus.LOST, TicketStatus.POSTPONED, TicketStatus.REFUND]).map((statusFilter) => (
            <button
              key={statusFilter}
              onClick={() => setFilter(statusFilter as 'all' | TicketStatus)}
              className={`rounded-full border px-3 py-1.5 text-[9px] font-black uppercase tracking-widest transition-all ${
                filter === statusFilter
                  ? 'border-[#f59e0b] bg-[#f59e0b] text-black'
                  : 'border-[#2a2a2a] bg-[#181818] text-neutral-400 hover:border-[#3a3a3a] hover:text-neutral-200'
              }`}
            >
              {statusFilter === 'all'
                ? 'Sve'
                : statusFilter === TicketStatus.PENDING
                  ? 'Aktivni'
                  : statusFilter === TicketStatus.WON
                    ? 'Prošli'
                    : statusFilter === TicketStatus.LOST
                      ? 'Pali'
                      : statusFilter === TicketStatus.POSTPONED
                        ? 'Odloženi'
                        : 'Povrat'}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[9px] font-black uppercase tracking-widest text-neutral-500">Tip</span>
          {(['all', 'vip_monthly', 'elite_ticket', 'safe_pick'] as const).map((ticketType) => (
            <button
              key={ticketType}
              onClick={() => setTypeFilter(ticketType)}
              className={`rounded-full border px-3 py-1.5 text-[9px] font-black uppercase tracking-widest transition-all ${
                typeFilter === ticketType
                  ? ticketType === 'safe_pick'
                    ? 'border-blue-400 bg-blue-400 text-black'
                    : ticketType === 'vip_monthly'
                      ? 'border-purple-400 bg-purple-400 text-black'
                    : 'border-[#f59e0b] bg-[#f59e0b] text-black'
                  : 'border-[#2a2a2a] bg-[#181818] text-neutral-400 hover:border-[#3a3a3a] hover:text-neutral-200'
              }`}
            >
              {ticketType === 'all' ? 'Svi' : ticketType === 'elite_ticket' ? 'Elite tiket' : ticketType === 'safe_pick' ? 'Safe pick' : 'VIP mesečni'}
            </button>
          ))}
        </div>
      </div>

      {purchaseError ? <p role="alert" className="mb-5 rounded-xl border border-gold-500/25 p-4 text-sm text-gold-200">{purchaseError} <button type="button" onClick={() => void fetchData()} className="underline">Proveri pristup</button></p> : null}
      {!isActiveView && !loading && savedThrough && <p role="status" className="mb-4 text-sm text-neutral-400">
        Sačuvana istorija. Poslednji zabeleženi datum: {savedThrough.split('-').reverse().join('.')}.
      </p>}
      {loading ? (
        <div role="status" aria-live="polite" aria-atomic="true" className="flex flex-col items-center justify-center gap-4 py-20">
          <div aria-hidden="true" className="w-10 h-10 border-4 border-gold-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-sm text-neutral-400">{isActiveView ? 'Učitavanje aktivnih tiketa…' : 'Učitavanje javne istorije…'}</p>
        </div>
      ) : loadError && tips.length === 0 ? (
        <DataLoadFailure message={loadError} onRetry={() => void fetchData(true)} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 md:gap-4">
          <AnimatePresence mode="popLayout">
            {visibleTips.map((tip) => {
              const visuals = getTicketVisuals(tip, now);
              const profit = calculateTicketUnitsProfit(tip);
              const productTone = getTicketProductTone(tip);

              return (
                <motion.div
                  layout
                  role="button"
                  tabIndex={0}
                  key={tip.id}
                  initial={{ opacity: 0, y: 18, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 12, scale: 0.97 }}
                  whileHover={{ y: -2 }}
                  transition={{ duration: 0.28, ease: 'easeOut' }}
                  onClick={() => {
                    if (isAdmin) {
                      void openAdminEditor(tip);
                      return;
                    }
                    setSelectedTip(tip);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      if (isAdmin) {
                        void openAdminEditor(tip);
                        return;
                      }
                      setSelectedTip(tip);
                    }
                  }}
                  className={`relative cursor-pointer overflow-hidden rounded-xl border text-left transition-all duration-300 ${visuals.card}`}
                >
                  <div className="pointer-events-none absolute inset-x-5 top-0 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent"></div>

                  <div className="relative">
                    <div className="flex items-start justify-between gap-3 p-4 pb-3">
                      <div className="min-w-0">
                        <div className="mb-2 flex flex-wrap items-center gap-1.5">
                          <div className={`rounded-full border px-2.5 py-1 text-[8px] font-black uppercase tracking-widest ${productTone.badge}`}>
                            {getTicketProductLabel(tip)}
                          </div>
                          <div className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[8px] font-black uppercase tracking-widest ${visuals.badge}`}>
                            {visuals.icon}
                            {visuals.label}
                          </div>
                          <div className="px-1 text-[8px] font-black uppercase tracking-widest text-neutral-500">
                            {isActiveLockedTicket(tip) ? 'TIP OBJAVLJEN' : getTicketKind(tip.matches.length)}
                          </div>
                        </div>
                        <div className="mb-1 space-y-1 text-[9px] font-black uppercase tracking-[0.16em] text-neutral-500">
                          <div>Objavljeno: {formatPublishedAt(tip)}</div>
                          <div>Početak meča: {formatFirstMatchAt(tip)}</div>
                        </div>
                        <span className="text-[9px] font-black uppercase tracking-[0.16em] text-neutral-500">
                          {formatPublishedAt(tip)} · {tip.ticketCode || tip.id.slice(0, 8).toUpperCase()} · {isActiveLockedTicket(tip) ? 'Objavljen tip' : `${tip.matches.length} ${tip.matches.length === 1 ? 'par' : 'parova'}`}
                        </span>
                      </div>

                    </div>

                    {renderTicketBody(tip)}

                    <div className="relative px-4 pb-4">
                      <div className="flex items-center justify-between gap-3 border-t border-[#262626] px-0 pt-3">
                        <div className="flex flex-col">
                          <span className="text-[8px] text-neutral-500 font-black uppercase tracking-[0.2em]">Ukupna kvota</span>
                          <span className={`text-2xl font-display font-black ${visuals.odds}`}>{isActiveLockedTicket(tip) ? '—' : tip.totalOdds.toFixed(2)}</span>
                        </div>
                        <div className="flex flex-col text-right">
                          <span className="text-[8px] text-neutral-500 font-black uppercase tracking-[0.2em]">Units</span>
                          <span className="text-base font-display font-bold text-neutral-200">{getTicketUnitsStake(tip).toFixed(2)}u</span>
                        </div>
                        <div className="flex flex-col text-right">
                          <span className="text-[8px] text-neutral-500 font-black uppercase tracking-[0.2em]">P/L</span>
                          <span className={`text-base font-display font-bold ${profit > 0 ? 'text-green-300' : profit < 0 ? 'text-red-300' : 'text-neutral-300'}`}>
                            {isActiveLockedTicket(tip) ? '—' : formatUnits(profit)}
                          </span>
                        </div>
                        <ChevronRight size={18} className="text-neutral-500" />
                      </div>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}

      {hasMoreTips && !loading && !loadError && (
        <div className="mt-8 flex justify-center">
          <button
            type="button"
            onClick={() => void loadMore()}
            disabled={loadingMore}
            className="rounded-full border border-gold-500/30 bg-gold-500/10 px-6 py-3 text-xs font-black uppercase tracking-widest text-gold-200 transition hover:border-gold-500/60 hover:bg-gold-500/15"
          >
            {loadingMore ? 'Ucitavanje...' : 'Ucitaj jos tiketa'}
          </button>
        </div>
      )}

      {filteredTips.length === 0 && !loading && !loadError && (
        <div className="text-center py-20 glass rounded-[3rem]">
          <p className="text-neutral-300 font-bold">
            {isActiveView ? 'Nema objavljenih aktivnih tiketa za izabrani filter.' : tips.length === 0 ? 'Javna istorija je trenutno u pripremi.' : 'Nema tiketa za izabrani filter.'}
          </p>
          {tips.length === 0 && !isActiveView && (
            <p className="mx-auto mt-3 max-w-xl px-6 text-xs font-medium leading-6 text-neutral-500">
              Završeni tiketi će se prikazati čim javni indeks bude osvežen. Aktivni VIP sadržaj ostaje zaštićen.
            </p>
          )}
        </div>
      )}

      <AnimatePresence>
        {selectedTip && selectedVisuals && (
          <motion.div
            role="presentation"
            className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setSelectedTip(null)}
          >
            <motion.div
              initial={{ opacity: 0, y: 18, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.97 }}
              onClick={(event) => event.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-labelledby="ticket-details-heading"
              className={`relative w-full max-w-4xl max-h-[90vh] grid grid-rows-[minmax(0,1fr)] overflow-hidden rounded-[2rem] border ${selectedVisuals.card}`}
            >
              <button
                type="button"
                onClick={() => setSelectedTip(null)}
                className="absolute right-5 top-5 z-20 flex h-12 w-12 items-center justify-center rounded-full bg-black/40 border border-white/10 text-neutral-400 hover:text-white transition-colors"
                aria-label="Zatvori detalje tiketa"
              >
                <X size={18} />
              </button>

              <div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-6 md:p-8">
              <div className="relative pr-12">
                <div className="flex flex-wrap items-center gap-2 mb-4">
                  <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-widest border ${getTicketProductTone(selectedTip).badge}`}>
                    {getTicketProductLabel(selectedTip)}
                  </span>
                  <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[9px] font-black uppercase tracking-widest ${selectedVisuals.badge}`}>
                    {selectedVisuals.icon}
                    {selectedVisuals.label}
                  </span>
                  <span className="px-1 text-[9px] font-black uppercase tracking-widest text-neutral-500">
                    {isActiveLockedTicket(selectedTip) ? 'TIP OBJAVLJEN' : getTicketKind(selectedTip.matches.length)}
                  </span>
                </div>

                <h2 id="ticket-details-heading" className="text-3xl font-display font-black mb-2">Detalji tiketa</h2>
                <div className="mb-3 space-y-1 text-xs font-black uppercase tracking-[0.22em] text-neutral-500">
                  <p>Objavljeno: {formatPublishedAt(selectedTip)}</p>
                  <p>Početak meča: {formatFirstMatchAt(selectedTip)}</p>
                </div>
                <p className="text-xs text-neutral-500 font-black uppercase tracking-[0.22em] mb-7">
                  {formatPublishedAt(selectedTip)} · {selectedTip.ticketCode || selectedTip.id.slice(0, 8).toUpperCase()} · {isActiveLockedTicket(selectedTip) ? 'Aktivan tip' : `${selectedTip.matches.length} ${selectedTip.matches.length === 1 ? 'par' : 'parova'}`}
                </p>

                {renderTicketBody(selectedTip, true)}

                <div className="mt-6 grid grid-cols-2 gap-4 border-t border-[#262626] pt-4 md:grid-cols-4">
                  <div>
                    <div className="text-[8px] text-neutral-500 font-black uppercase tracking-[0.2em]">Ukupna kvota</div>
                    <div className={`text-3xl font-display font-black ${selectedVisuals.odds}`}>{isActiveLockedTicket(selectedTip) ? '—' : selectedTip.totalOdds.toFixed(2)}</div>
                  </div>
                  <div>
                    <div className="text-[8px] text-neutral-500 font-black uppercase tracking-[0.2em]">Units</div>
                    <div className="text-xl font-display font-bold text-neutral-100">{getTicketUnitsStake(selectedTip).toFixed(2)}u</div>
                  </div>
                  <div>
                    <div className="text-[8px] text-neutral-500 font-black uppercase tracking-[0.2em]">Profit/Loss</div>
                    <div className={`text-xl font-display font-bold ${
                      calculateTicketUnitsProfit(selectedTip) > 0 ? 'text-green-300' : calculateTicketUnitsProfit(selectedTip) < 0 ? 'text-red-300' : 'text-neutral-300'
                    }`}>
                      {isActiveLockedTicket(selectedTip) ? '—' : formatUnits(calculateTicketUnitsProfit(selectedTip))}
                    </div>
                  </div>
                  <div>
                    <div className="text-[8px] text-neutral-500 font-black uppercase tracking-[0.2em]">Status</div>
                    <div className="text-xl font-display font-bold text-neutral-100">{selectedVisuals.label.replace(/[✓✕⏳]/g, '').trim()}</div>
                  </div>
                </div>
              </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {accessMessage && (
          <motion.div
            role="presentation"
            className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setAccessMessage('')}
          >
            <motion.div
              initial={{ opacity: 0, y: 14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.96 }}
              onClick={(event) => event.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-labelledby="ticket-analysis-locked-heading"
              className="relative min-w-0 max-w-md rounded-[2rem] border border-gold-500/25 bg-neutral-950 p-7 text-center shadow-2xl shadow-gold-500/10"
            >
              <button type="button" aria-label="Zatvori obaveštenje o analizi" onClick={() => setAccessMessage('')} className="absolute right-3 top-3 z-20 flex h-11 w-11 items-center justify-center rounded-full text-neutral-400 hover:bg-white/5 hover:text-white">
                <X size={18} />
              </button>
              <Lock className="mx-auto mb-4 text-gold-500" size={34} />
              <h3 id="ticket-analysis-locked-heading" className="mb-3 text-xl font-display font-black">Analiza je zaključana</h3>
              <p className="text-sm leading-7 text-neutral-400">{accessMessage}</p>
              <p className="mt-2 text-sm leading-7 text-neutral-400">
                Aktiviraj VIP pristup da pročitaš kompletnu analizu meča i razloge tipa.
              </p>
              <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                <Link to="/#pricing" className="flex-1 rounded-2xl bg-gold-500 px-5 py-3 text-xs font-black uppercase tracking-widest text-black">
                  Postani VIP član
                </Link>
                <button
                  type="button"
                  onClick={() => setAccessMessage('')}
                  className="flex min-h-11 flex-1 items-center justify-center rounded-2xl border border-white/10 px-5 py-3 text-xs font-black uppercase tracking-widest text-neutral-300"
                >
                  Zatvori
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {isAdmin && editingTip && (
        <Suspense fallback={null}>
          <AdminTicketEditor
            tip={editingTip}
            onClose={() => setEditingTip(null)}
            onChanged={fetchData}
            onHistoryProjectionChanged={isActiveView ? undefined : rememberAdminHistoryEdit}
          />
        </Suspense>
      )}
    </div>
  );
}
