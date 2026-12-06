import React from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowRight,
  BellRing,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleX,
  Crown,
  Gift,
  Medal,
  ShoppingCart,
  Star,
  TrendingUp,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Tip } from '../../types';
import { TicketStatus } from '../../types';
import { calculateTicketUnitsProfit } from '../../utils/tickets';
import { formatHistoryMonth } from '../../utils/historyMonths';

const signedUnits = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}u`;

export function TopNoticeBar({
  latestMonthProfitUnits,
  latestMonthKey,
  roi,
  completedCount,
  hitRate,
}: {
  latestMonthProfitUnits: number | null;
  latestMonthKey: string | null;
  roi: number | null;
  completedCount: number | null;
  hitRate: number | null;
}) {
  const latestMonthLabel = latestMonthKey ? formatHistoryMonth(latestMonthKey) : '';
  const offerItems = [
    { label: 'ELITE TIKET', value: '15€ • Kvota 2.50+', target: '/#elite-ticket' },
    { label: 'SAFE PICK', value: 'PROMO BESPLATNO • Kvota 1.50–3.00', target: '/#safe-pick' },
    { label: 'SILVER 7 DANA', value: '15€', target: '/#pricing' },
    { label: 'GOLD 30 DANA', value: '40€', target: '/#pricing' },
    { label: 'ELITE 90 DANA', value: '100€', target: '/#pricing' },
  ];
  const statsPath = '/stats?category=all';
  const statsItems = [
    latestMonthProfitUnits === null || !latestMonthLabel ? null : { label: `NETO REZULTAT · ${latestMonthLabel}`, value: signedUnits(latestMonthProfitUnits), target: statsPath },
    roi === null ? null : { label: 'ROI · UKUPNO', value: `${roi.toFixed(1)}%`, target: statsPath },
    hitRate === null ? null : { label: 'PROLAZNOST · UKUPNO', value: `${hitRate.toFixed(1)}%`, target: statsPath },
    completedCount === null ? null : { label: 'ZAVRŠENI TIKETI · UKUPNO', value: `${completedCount}`, target: statsPath },
  ].filter((item): item is { label: string; value: string; target: string } => Boolean(item));
  const items = [
    ...offerItems,
    ...(statsItems.length ? statsItems : [{ label: 'NAŠE PERFORMANSE', value: 'Pregled', target: statsPath }]),
  ];

  const tickerGroup = (hidden = false) => (
    <div className="elite-ticker-group" aria-hidden={hidden || undefined}>
      {items.map((item) => (
        <React.Fragment key={`${item.label}-${item.value}`}>
          <Link
            to={item.target}
            tabIndex={hidden ? -1 : undefined}
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-4 py-2.5 text-[10px] font-black uppercase tracking-wider text-neutral-300 transition-colors hover:text-gold-300 md:px-5 md:text-[11px]"
          >
            <span>{item.label}</span>
            <strong className={item.label === 'SAFE PICK' ? 'text-green-400' : 'text-gold-400'}>{item.value}</strong>
          </Link>
          <span className="text-gold-500" aria-hidden="true">•</span>
        </React.Fragment>
      ))}
    </div>
  );

  return (
    <div className="elite-ticker border-b border-gold-500/20 bg-black/90" aria-label="Ponude i statistika">
      <div className="flex overflow-hidden">
        <div className="relative z-10 flex shrink-0 items-center gap-2 border-r border-gold-500/25 bg-black px-3 text-[10px] font-black uppercase tracking-wider text-gold-300 shadow-[8px_0_18px_rgba(0,0,0,0.65)] md:px-5">
          <BellRing size={14} />
          <span className="hidden sm:inline">Elite info</span>
        </div>
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="elite-ticker-track">
            {tickerGroup()}
            {tickerGroup(true)}
          </div>
        </div>
      </div>
    </div>
  );
}

export function StatCard({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <article className="flex min-h-24 items-center gap-2.5 border-white/10 px-3 py-4 sm:gap-4 sm:px-4 md:justify-center md:border-l">
      <div aria-hidden="true" className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-gold-500/20 bg-gold-500/10 text-gold-400 min-[380px]:flex sm:h-11 sm:w-11">
        <Icon className="h-5 w-5 sm:h-6 sm:w-6" />
      </div>
      <div className="min-w-0">
        <div className="whitespace-nowrap font-display text-xl font-black tabular-nums text-white sm:text-2xl md:text-3xl">{value}</div>
        <p className="mt-1 text-[10px] font-black uppercase tracking-widest text-neutral-500">{label}</p>
      </div>
    </article>
  );
}

export function FeatureCard({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  return (
    <article className="flex items-start gap-4 border-white/10 px-5 py-4 md:border-l">
      <Icon className="mt-0.5 shrink-0 text-gold-400" size={28} />
      <div>
        <h3 className="text-xs font-black uppercase tracking-wide text-neutral-100">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-neutral-500">{text}</p>
      </div>
    </article>
  );
}

export function DailyPickCard({
  title,
  description,
  price,
  features,
  tone,
  badge,
  buttonLabel,
  target,
  sectionId,
}: {
  title: string;
  description: string;
  price: string;
  features: string[];
  tone: 'vip' | 'safe';
  badge?: string;
  buttonLabel: string;
  target: string;
  sectionId?: string;
}) {
  const isVip = tone === 'vip';
  return (
    <article id={sectionId} className={`scroll-mt-28 group relative overflow-hidden rounded-xl border p-5 transition-all duration-300 hover:-translate-y-0.5 ${
      isVip
        ? 'border-gold-400/80 bg-[linear-gradient(135deg,rgba(100,34,0,0.94),rgba(22,7,0,0.98))] shadow-[0_0_34px_rgba(245,124,0,0.25)] hover:border-gold-300 hover:shadow-[0_0_46px_rgba(245,124,0,0.38)]'
        : 'border-blue-400/80 bg-[linear-gradient(135deg,rgba(0,50,135,0.94),rgba(2,10,32,0.98))] shadow-[0_0_34px_rgba(37,99,235,0.25)] hover:border-cyan-300 hover:shadow-[0_0_46px_rgba(37,99,235,0.38)]'
    }`}>
      <div className={`pointer-events-none absolute -right-12 -top-12 h-40 w-40 rounded-full blur-3xl ${isVip ? 'bg-gold-500/30' : 'bg-blue-500/30'}`} />
      <div className="relative">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-xl font-black uppercase text-white">{title}</h3>
            <p className="mt-1 text-xs text-neutral-300">{description}</p>
          </div>
          {badge && <span className="inline-flex shrink-0 whitespace-nowrap rounded-lg border border-blue-400 bg-blue-950/75 px-2 py-1 text-[9px] font-black uppercase tracking-wide text-cyan-300">{badge}</span>}
        </div>
        <ul className="space-y-2.5 text-xs text-neutral-100">
          {features.map((feature) => (
            <li key={feature} className="flex gap-2">
              <Check size={15} className={isVip ? 'text-gold-400' : 'text-cyan-300'} />
              {feature}
            </li>
          ))}
        </ul>
        <div className="mt-5 flex min-w-0 items-stretch">
          <div className={`flex shrink-0 items-center whitespace-nowrap rounded-l-lg border px-3 sm:px-4 font-display font-black ${isVip ? 'text-xl sm:text-2xl border-gold-300/80 bg-gold-700 text-white' : 'text-xs sm:text-base border-green-400/70 bg-green-950 text-green-400'}`}>
            {price}
          </div>
          <Link
            to={target}
            className={`inline-flex min-w-0 flex-1 items-center justify-center gap-1 rounded-r-lg px-2 py-3 text-[10px] font-black uppercase leading-tight tracking-wide transition-all sm:gap-2 sm:px-4 sm:text-xs ${
              isVip
                ? 'bg-gold-400 text-black shadow-[0_0_24px_rgba(245,124,0,0.42)] hover:bg-gold-300 hover:shadow-[0_0_34px_rgba(245,124,0,0.58)]'
                : 'bg-blue-500 text-white shadow-[0_0_24px_rgba(37,99,235,0.42)] hover:bg-blue-400 hover:shadow-[0_0_34px_rgba(37,99,235,0.58)]'
            }`}
          >
            {isVip ? <ShoppingCart size={16} /> : <ArrowRight size={16} />} {buttonLabel}
          </Link>
        </div>
      </div>
    </article>
  );
}

export type PricingCardProps = {
  key?: React.Key;
  name: string;
  description: string;
  price: string;
  duration?: string;
  features: string[];
  tone: 'free' | 'silver' | 'gold' | 'elite';
  buttonLabel: string;
  target: string;
  popular?: boolean;
};

export function PricingCard({
  name,
  description,
  price,
  duration,
  features,
  tone,
  buttonLabel,
  target,
  popular,
}: PricingCardProps) {
  const styles = {
    free: 'border-neutral-600/70 bg-neutral-950',
    silver: 'border-neutral-500/70 bg-[linear-gradient(145deg,rgba(45,45,45,0.82),rgba(7,7,7,0.98))]',
    gold: 'border-yellow-400/80 bg-[linear-gradient(145deg,rgba(103,72,0,0.62),rgba(15,11,0,0.98))] shadow-[0_0_28px_rgba(250,204,21,0.18)]',
    elite: 'border-purple-500/70 bg-[linear-gradient(145deg,rgba(54,8,96,0.68),rgba(13,3,25,0.98))]',
  }[tone];
  const accent = tone === 'gold' ? 'text-yellow-300' : tone === 'elite' ? 'text-purple-300' : 'text-neutral-100';
  const button = tone === 'gold'
    ? 'bg-yellow-400 text-black hover:bg-yellow-300'
    : tone === 'elite'
      ? 'bg-purple-700 text-white hover:bg-purple-600'
      : 'border border-white/25 bg-white/5 text-white hover:bg-white/10';
  const TierIcon = {
    free: Gift,
    silver: Medal,
    gold: Star,
    elite: Crown,
  }[tone];

  return (
      <article className={`group relative flex min-h-[310px] min-w-0 flex-col rounded-xl border p-5 transition-all duration-300 hover:-translate-y-1 hover:border-gold-400/70 hover:shadow-[0_14px_36px_rgba(0,0,0,0.32)] ${styles}`}>
      {popular && (
        <div className="absolute -top-3 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-b-lg rounded-t-md bg-yellow-400 px-3 py-1 text-[9px] font-black uppercase tracking-widest text-black">
          Najpopularniji
        </div>
      )}
      <TierIcon className={`mx-auto mb-2 transition-transform duration-300 group-hover:scale-110 ${accent}`} size={29} />
      <h3 className={`text-center font-display text-xl font-black uppercase ${accent}`}>{name}</h3>
      <p className="mt-1 text-center text-xs leading-5 text-neutral-400">{description}</p>
      <div className={`mt-4 text-center font-display text-4xl font-black ${accent}`}>{price}</div>
      {duration && <div className="mt-1 text-center text-xs text-neutral-300">/ {duration}</div>}
      <ul className="my-5 flex-1 space-y-2 text-xs text-neutral-300">
        {features.map((feature) => (
          <li key={feature} className="flex gap-2">
            <Check className={tone === 'gold' ? 'text-yellow-300' : tone === 'elite' ? 'text-purple-300' : 'text-green-400'} size={15} />
            {feature}
          </li>
        ))}
      </ul>
      <Link to={target} className={`rounded-lg px-4 py-3 text-center text-xs font-black uppercase tracking-wide transition-all ${button}`}>
        {buttonLabel}
      </Link>
    </article>
  );
}

export function RecentTicketsTable({ tips }: { tips: Tip[] }) {
  if (tips.length === 0) {
    return (
      <div className="rounded-xl border border-white/10 bg-black/40 px-4 py-10 text-center text-sm text-neutral-500">
        Još nema završenih tiketa.
      </div>
    );
  }

  return (
    <>
      <div className="grid gap-2 md:hidden">
        {tips.map((tip) => {
          const match = tip.matches[0];
          const won = tip.status === TicketStatus.WON;
          const profit = calculateTicketUnitsProfit(tip);
          return (
            <article key={tip.id} className="rounded-lg border border-white/10 bg-black/55 p-3 transition-colors hover:border-gold-500/25">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[10px] font-bold text-neutral-500">{tip.date}</span>
                <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[9px] font-black uppercase tracking-wide ${
                  won ? 'border-green-500/40 bg-green-500/10 text-green-300' : 'border-red-500/40 bg-red-500/10 text-red-300'
                }`}>
                  {won ? <CheckCircle2 size={11} /> : <CircleX size={11} />}
                  {won ? 'Dobitan' : 'Gubitan'}
                </span>
              </div>
              <div className="mt-2 truncate text-sm font-bold text-neutral-100">
                {tip.matches.length > 1 ? `${tip.matches.length} para · ${match.homeTeam} - ${match.awayTeam}` : `${match.homeTeam} - ${match.awayTeam}`}
              </div>
              <div className="mt-3 flex items-center justify-between gap-3 border-t border-white/5 pt-2 text-xs">
                <div className="flex items-center gap-3">
                  <span className="font-black text-gold-300">{match.prediction}</span>
                  <span className="text-neutral-400">{tip.totalOdds.toFixed(2)}</span>
                </div>
                <span className={`font-black ${profit >= 0 ? 'text-green-400' : 'text-red-400'}`}>{signedUnits(profit)}</span>
              </div>
            </article>
          );
        })}
      </div>
      <div className="hidden overflow-x-auto rounded-xl border border-white/10 bg-black/55 md:block">
        <table className="w-full min-w-[760px] text-xs">
        <thead className="border-b border-white/10 text-left text-[9px] font-black uppercase tracking-widest text-neutral-500">
          <tr>
            <th className="px-4 py-3">Datum</th>
            <th className="px-4 py-3">Meč</th>
            <th className="px-4 py-3">Tip</th>
            <th className="px-4 py-3">Kvota</th>
            <th className="px-4 py-3">Rezultat</th>
            <th className="px-4 py-3 text-right">Profit</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/5">
          {tips.map((tip) => {
            const match = tip.matches[0];
            const won = tip.status === TicketStatus.WON;
            const profit = calculateTicketUnitsProfit(tip);
            return (
              <tr key={tip.id} className="transition-colors hover:bg-white/[0.025]">
                <td className="px-4 py-3 text-neutral-400">{tip.date}</td>
                <td className="max-w-[260px] truncate px-4 py-3 font-bold text-neutral-200">
                  {tip.matches.length > 1 ? `${tip.matches.length} para · ${match.homeTeam} - ${match.awayTeam}` : `${match.homeTeam} - ${match.awayTeam}`}
                </td>
                <td className="px-4 py-3 font-black text-gold-300">{match.prediction}</td>
                <td className="px-4 py-3 text-neutral-300">{tip.totalOdds.toFixed(2)}</td>
                <td className="px-4 py-3">
                  <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[9px] font-black uppercase tracking-wide ${
                    won ? 'border-green-500/40 bg-green-500/10 text-green-300' : 'border-red-500/40 bg-red-500/10 text-red-300'
                  }`}>
                    {won ? <CheckCircle2 size={12} /> : <CircleX size={12} />}
                    {won ? 'Dobitan' : 'Gubitan'}
                  </span>
                </td>
                <td className={`px-4 py-3 text-right font-black ${profit >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                  {signedUnits(profit)}
                </td>
              </tr>
            );
          })}
        </tbody>
        </table>
      </div>
    </>
  );
}

export function CompactInfoCard({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3">
      <Icon className="shrink-0 text-gold-400" size={24} />
      <div>
        <h4 className="text-xs font-black text-white">{title}</h4>
        <p className="mt-1 text-xs text-neutral-500">{text}</p>
      </div>
    </div>
  );
}

export function HistoryLink() {
  return (
    <Link to="/history" className="inline-flex items-center gap-2 text-xs font-bold text-neutral-300 transition-colors hover:text-gold-300">
      Pogledaj kompletnu istoriju <ChevronRight size={15} />
    </Link>
  );
}

export function SecondaryCta({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/20 bg-black/35 px-5 py-3 text-xs font-black uppercase tracking-wide text-white transition-all hover:border-gold-500/50 hover:text-gold-300">
      {children} <TrendingUp size={16} />
    </Link>
  );
}
