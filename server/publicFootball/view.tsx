import type { DailySupplement } from './dailySupplement.js';
import type { PublicDayMatch } from '../footballProviders/publicDayFeeds.js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArrowRight, ChevronLeft, ChevronRight, Search, SlidersHorizontal, CalendarDays, ChartNoAxesCombined } from 'lucide-react';
import type { FinderFilters, PublicFootballPageData, PublicMatch, PublicMatchPreview } from '../../src/types/publicFootball.js';
import { PUBLIC_SOURCES } from './policy.js';
import { publicTransition } from './stats.js';
import { addDays } from '../sportsApi.js';
import { leaguePath, matchPath, pairPath, teamPath, publicTeamSlug } from './paths.js';
import { Form, Metric, ResultTable, publicDate as date, publicPercent as percent, publicScore as score } from './components.js';
import { DirectoryView, TeamOverview, PairOverview } from './entityViews.js';
import { publicPageSeo } from './seo.js';
import type { FinderSchedule, FinderScheduleLeague } from './finderSchedule.js';
import { auditedFinderLeagueOptions } from './finderLeagueOptions.js';
import { canonicalHistoricalLeague } from './historicalLeagueSpecs.js';
export { leaguePath, matchPath } from './paths.js';

const ORIGIN='https://eliteviptips.com';
const status:Record<PublicMatch['status'],string>={scheduled:'Zakazano',live:'U toku',finished:'Završeno',postponed:'Odloženo',canceled:'Otkazano',unknown:''};
const country=(value:string)=>({England:'Engleska',Germany:'Nemačka'}[value]||value);
const query=(params:URLSearchParams,key:string,value:string)=>{const next=new URLSearchParams(params);for(const internal of ['public','page','action','slug','id'])next.delete(internal);next.set(key,value);return `?${next}`;};
const finderDateHref=(filters:FinderFilters,from:string,to:string,league:string)=>{
  const next=new URLSearchParams({from,to});
  if(league)next.set('league',league);
  if(filters.search)next.set('search',filters.search);
  for(const [key,value]of Object.entries({
    form:filters.form,over25:filters.over25,btts:filters.btts,comebacks:filters.comeBacks,
  }))if(value!==null)next.set(key,String(value));
  if(filters.sample!==3)next.set('sample',String(filters.sample));
  // A new date changes both result sets; start at the first page of each.
  return `/match-finder?${next}`;
};
const transitionHref=(params:URLSearchParams,page:PublicFootballPageData['page'],code:string)=>{
  const next=new URLSearchParams(params);
  for(const internal of ['public','page','action','slug','id'])next.delete(internal);
  next.delete(page==='overview'?'resultsOffset':'offset');
  if(next.get('htft')===code)next.delete('htft');
  else next.set('htft',code);
  const search=next.toString();
  return `${search?`?${search}`:''}#results`;
};

function Header({finder=false}:{finder?:boolean}) {
  return <><header className="fp-header"><div className="fp-shell fp-header-inner"><a className="fp-brand" href="/"><img src="/favicon.svg" alt="" width="27" height="27"/><span>ELITE <b>TIPS</b></span></a><nav aria-label="Glavna navigacija"><a href="/">Početna</a><a href="/fudbal" aria-current={!finder?'page':undefined}>Fudbalska statistika</a><a href="/timovi">Timovi</a><a href="/h2h">H2H</a><a href="/analize-danas">Analize danas</a><a href="/match-finder" aria-current={finder?'page':undefined}>Match Finder</a><a href="/history">Istorija tipova</a></nav><a className="fp-account" href="/dashboard">Moj nalog<ArrowRight size={14}/></a></div></header><nav className="fp-mobile-nav" aria-label="Fudbalski pregled"><a href="/match-finder" aria-current={finder?'page':undefined}>Match Finder</a><a href="/fudbal">Fudbalska statistika</a><a href="/timovi">Timovi</a><a href="/h2h">H2H</a><a href="/analize-danas">Analize danas</a><a href="/history">Istorija tipova</a></nav></>;
}
function Sources() {
  return <footer className="fp-footer fp-shell"><div><strong>Elite Tips · Fudbalska statistika</strong><p>Pokazatelji opisuju istorijski uzorak, ne verovatnoću niti garanciju budućeg ishoda.</p><p>Podaci: {Object.values(PUBLIC_SOURCES).map((source,index)=><React.Fragment key={source.name}>{index?' · ':''}<a href={source.url} target="_blank" rel="noreferrer">{source.name}</a> (<a href={source.licenseUrl} target="_blank" rel="noreferrer">{source.license}</a>)</React.Fragment>)}. Dostupnost zavisi od pokrivenosti izvora. <a href="https://github.com/nemanjazivkovic1605-spec/vip-tiketi-elite/tree/main/data/openligadb">OpenLigaDB skup i ODbL atribucija</a>.</p></div><div className="fp-footer-links"><a href="/contact">Kontakt</a><a href="/terms">Pravila korišćenja</a><a href="/#pricing">VIP paketi</a></div></footer>;
}
function LeagueNav({data}:{data:PublicFootballPageData}) {
  return <aside className="fp-sidebar"><h2>Lige u pregledu</h2><a className={!data.league?'is-current':''} href="/fudbal">Sve lige<span>{data.leagues.length}</span></a>{data.leagues.map(league=><a key={league.slug} className={league.slug===data.league?.slug?'is-current':''} href={leaguePath(league.slug)}><span><strong>{league.name}</strong><small>{country(league.country)}</small></span><ChevronRight size={13}/></a>)}</aside>;
}
function MatchRow({row}:{row:PublicMatchPreview;key?:React.Key}) {
  const match=row.match;
  return <article className="fp-match"><div className="fp-match-meta"><a href={leaguePath(match.league.slug)}>{match.league.name}</a><span>{date(match.date)}{match.time?` · ${match.time}`:''}</span>{status[match.status]&&<span className={match.status==='live'?'fp-live':''}>{status[match.status]}</span>}</div><div className="fp-match-main"><a className="fp-teams" href={matchPath(match)}>{match.homeTeam}<span>—</span>{match.awayTeam}</a><a className="fp-detail-link" aria-label={`Statistika: ${match.homeTeam} - ${match.awayTeam}`} href={matchPath(match)}><ChartNoAxesCombined size={17}/><ChevronRight size={15}/></a></div><div className="fp-match-bottom"><Form label="Domaćin · poslednjih 5" form={row.home}/><Form label="Gost · poslednjih 5" form={row.away}/><div className="fp-match-samples"><span>Preokreti HT/FT</span><strong>{row.home.comebacks} / {row.away.comebacks}</strong><small>HT/FT uzorak {row.home.htftSample} / {row.away.htftSample}</small></div></div></article>;
}
function Filters({data,catalog,league}:{data:PublicFootballPageData;catalog:readonly FinderScheduleLeague[];league:string}) {
  const filters=data.filters;
  const leagues = new Map<string, string>(catalog.map(league => [league.slug, league.country ? `${country(league.country)} · ${league.name}` : league.name] as const));
  for (const league of data.leagues) if (!leagues.has(league.slug)) leagues.set(league.slug, league.name);
  for(const [slug,name,region]of auditedFinderLeagueOptions){
    if(!leagues.has(slug))leagues.set(slug,region?`${country(region)} · ${name}`:name);
  }
  const selection=leagues.has(league)?league:leagues.has(filters.league)?filters.league
    :[...leagues.keys()].find(slug=>canonicalHistoricalLeague(slug)===filters.league)??filters.league;
  return <form className="fp-filters" action="/match-finder" method="get"><div className="fp-filter-title"><SlidersHorizontal size={16}/><h2>Pronađi utakmicu</h2></div><div className="fp-filter-grid"><label>Liga<select name="league" defaultValue={selection}><option value="">Pregled dostupnih liga</option>{[...leagues].map(([slug,name])=><option key={slug} value={slug}>{name}</option>)}</select></label><label>Od<input name="from" type="date" defaultValue={filters.from} min={data.today} max={addDays(data.today,30)}/></label><label>Do<input name="to" type="date" defaultValue={filters.to} min={data.today} max={addDays(data.today,30)}/></label><label>Tim<input name="search" type="search" maxLength={60} defaultValue={filters.search} placeholder="Naziv tima"/></label><label>Forma bar jednog tima ≥ %<input name="form" type="number" min="0" max="100" defaultValue={filters.form??''}/></label><label>Over 2.5 oba tima ≥ %<input name="over25" type="number" min="0" max="100" defaultValue={filters.over25??''}/></label><label>GG oba tima ≥ %<input name="btts" type="number" min="0" max="100" defaultValue={filters.btts??''}/></label><label>Ukupno preokreta ≥<input name="comebacks" type="number" min="0" max="5" defaultValue={filters.comeBacks??''}/></label><label>Minimalni uzorak po timu<select name="sample" defaultValue={filters.sample}>{[1,2,3,4,5].map(value=><option key={value} value={value}>{value} od poslednjih 5</option>)}</select></label><div className="fp-filter-actions"><button type="submit" className="fp-button fp-primary"><Search size={15}/>Pronađi</button><a className="fp-button" href="/match-finder">Resetuj</a></div></div><p className="fp-caption">Forma je udeo osvojenih bodova u poslednjih 5 završenih utakmica. Statistički filteri traže dovoljan uzorak za oba tima. Za dodatni raspored pojedinačne lige izaberite je u meniju. Nepoznati podaci nisu nule.</p></form>;
}
function Pagination({data,params,results=false}:{data:PublicFootballPageData;params:URLSearchParams;results?:boolean}) {
  const key=results&&data.page==='overview'?'resultsOffset':!results&&['league','team','pair'].includes(data.page)?'upcomingOffset':'offset';
  const offset=key==='upcomingOffset'||key==='resultsOffset'?Number(params.get(key)||0):data.filters.offset,more=results?data.resultsMore:data.hasMore,total=results?data.resultsTotal:data.total;
  return <div className="fp-pagination">{offset>0?<a className="fp-button" href={query(params,key,String(Math.max(0,offset-30)))}><ChevronLeft size={14}/>Prethodnih 30</a>:<span/>}<span>{total?`${Math.min(offset+1,total)}–${Math.min(offset+30,total)} od ${total}`:'0 utakmica'}</span>{more?<a className="fp-button" href={query(params,key,String(offset+30))}>Sledećih 30<ChevronRight size={14}/></a>:<span/>}</div>;
}
function MatchDetailContent({data}:{data:PublicFootballPageData}) {
  const match=data.match!;
  return <><section className="fp-scoreboard"><div>{status[match.status]&&<span>{status[match.status]}</span>}<strong>{match.homeTeam}</strong></div><div className="fp-score"><b>{score(match.ft)}</b><span>HT {score(match.ht)}</span></div><div><span>{date(match.date)}{match.time?` · ${match.time}`:''}</span><strong>{match.awayTeam}</strong></div></section><div className="fp-team-comparison"><section><h2>{match.homeTeam}</h2><Form label="Poslednjih 10 utakmica" form={data.home10!}/><div className="fp-inline-stats"><Metric label="Golovi dati / primljeni" value={data.home10?.averageFor===null?'—':`${data.home10?.averageFor?.toFixed(2)} / ${data.home10?.averageAgainst?.toFixed(2)}`}/><Metric label="Preokreti" value={data.home10!.comebacks} note={`HT/FT uzorak ${data.home10!.htftSample}`}/></div></section><section><h2>{match.awayTeam}</h2><Form label="Poslednjih 10 utakmica" form={data.away10!}/><div className="fp-inline-stats"><Metric label="Golovi dati / primljeni" value={data.away10?.averageFor===null?'—':`${data.away10?.averageFor?.toFixed(2)} / ${data.away10?.averageAgainst?.toFixed(2)}`}/><Metric label="Preokreti" value={data.away10!.comebacks} note={`HT/FT uzorak ${data.away10!.htftSample}`}/></div></section></div><section className="fp-section"><div className="fp-section-heading"><h2>Međusobni susreti</h2><span>Uzorak {data.h2h.length}</span></div>{data.h2h.length?<ResultTable matches={data.h2h}/>:<p className="fp-empty">Nema ranijih međusobnih susreta u raspoloživom javnom uzorku.</p>}</section></>;
}
function MatchDetail({data}:{data:PublicFootballPageData}) {
  const match=data.match!,home={slug:publicTeamSlug(match.homeTeam,match.league.country)},away={slug:publicTeamSlug(match.awayTeam,match.league.country)};
  return <><nav className="fp-entity-links" aria-label="Statistika timova i međusobnih susreta"><a href={teamPath(home)}>{match.homeTeam}: statistika</a><a href={teamPath(away)}>{match.awayTeam}: statistika</a><a href={pairPath(home,away)}>Međusobni susreti (H2H)</a></nav><MatchDetailContent data={data}/></>;
}
function ScheduleRows({ schedule }: { schedule: FinderSchedule }) {
  return <>
    <p className="fp-caption">Raspored: <a href="https://the-odds-api.com/" rel="noreferrer">The Odds API</a>. Vreme je prikazano po Srbiji. Za ove mečeve nisu prikazani forma, HT/FT ili kvote.</p>
    {schedule.rows.map(row=><article className="fp-match" key={JSON.stringify(row)}><div className="fp-match-meta"><span>{row.league}</span><span>{date(row.date)} · {row.time}</span></div><div className="fp-match-main"><strong className="fp-schedule-teams">{row.home} <span aria-hidden="true">—</span> {row.away}</strong></div></article>)}
  </>;
}
function StandardFootballView({data,params,schedule,catalog,scheduleOffset}:{data:PublicFootballPageData;params:URLSearchParams;schedule?:FinderSchedule;catalog:readonly FinderScheduleLeague[];scheduleOffset:number}) {
  const rawLeague=params.get('league')??'';
  const leagueSelection=canonicalHistoricalLeague(rawLeague)===data.filters.league?rawLeague:data.filters.league;
  const fixtures = !data.total && schedule?.total ? schedule : undefined;
  const supplemental = data.total && schedule?.total ? schedule : undefined;
  const pagination = fixtures ? { ...data, total: fixtures.total, hasMore: fixtures.total > data.filters.offset + 30 } : data;
  const title=data.page==='finder'?'Match Finder':data.league?.name|| (data.match?`${data.match.homeTeam} — ${data.match.awayTeam}`:'Fudbalska statistika');
  return <div className="football-public"><Header finder={data.page==='finder'}/><main className="fp-shell"><div className="fp-page-heading"><div><p className="fp-eyebrow">Elite Tips · Rezultati i istorijski pokazatelji</p><h1>{title}</h1><p>{data.page==='finder'?'Predstojeće utakmice prema dostupnoj formi, golovima i HT/FT uzorku.':data.match?`${data.match.league.name} · ${data.match.season}`:data.page==='overview'?'Detaljna statistika utakmica, klubova i liga.':'Raspored, rezultati i statistika iz otvorenih fudbalskih izvora.'}</p></div><a className="fp-button" href={data.page==='finder'?'/fudbal':'/match-finder'}>{data.page==='finder'?<CalendarDays size={15}/>:<Search size={15}/>} {data.page==='finder'?'Pregled utakmica':'Match Finder'}</a></div><div className="fp-layout"><LeagueNav data={data}/><div className="fp-content">{data.match?<MatchDetail data={data}/>:<>{data.page==='finder'?<Filters data={data} catalog={catalog} league={leagueSelection}/>:<><div className="fp-metrics"><Metric label="Završene utakmice" value={data.aggregate.finished.toLocaleString('sr-Latn-RS')}/><Metric label="Poznat HT + FT" value={data.aggregate.withHtFt.toLocaleString('sr-Latn-RS')}/><Metric label="Over 2.5 FT" value={percent(data.aggregate.over25Ft.percent)} note={`uzorak ${data.aggregate.over25Ft.sample}`}/><Metric label="GG / oba daju gol" value={percent(data.aggregate.btts.percent)} note={`uzorak ${data.aggregate.btts.sample}`}/></div>{data.league&&<form className="fp-season-filter" method="get"><label>Sezona<select name="season" defaultValue={params.get('season')||''}><option value="">Sve raspoložive sezone</option>{data.league.seasons.map(season=><option key={season}>{season}</option>)}</select></label><button className="fp-button" type="submit">Prikaži</button></form>}</>}
      <section className="fp-section"><div className="fp-section-heading"><h2>Predstojeće utakmice</h2><span>{pagination.total} u izabranom periodu</span></div>{!data.league&&<nav className="fp-date-tabs" aria-label="Izbor dana">{[['Danas',data.today,data.today],['Sutra',addDays(data.today,1),addDays(data.today,1)],['Narednih 7 dana',data.today,addDays(data.today,6)]].map(([label,from,to])=><a key={label} className={data.filters.from===from&&data.filters.to===to?'is-current':''} href={data.page==='finder'?finderDateHref(data.filters,from,to,leagueSelection):`/fudbal?${new URLSearchParams({from,to,...(data.filters.league?{league:data.filters.league}:{})})}`}>{label}</a>)}</nav>}{fixtures ? <ScheduleRows schedule={fixtures}/> : data.rows.length ? data.rows.map(row=><MatchRow key={row.match.id} row={row}/>) : <p className="fp-empty">Trenutno nema dostupnih utakmica za ovaj izbor. Probajte drugi datum ili filter.</p>}<Pagination data={pagination} params={params}/></section>
      {supplemental && <section className="fp-section"><div className="fp-section-heading"><h2>Dodatni raspored</h2><span>{supplemental.total} u izabranom periodu</span></div>
        <ScheduleRows schedule={supplemental}/>
        <div className="fp-pagination">
          {scheduleOffset>0?<a className="fp-button" href={query(params,'scheduleOffset',String(Math.max(0,scheduleOffset-30)))}>Prethodnih 30</a>:<span/>}
          <span>{Math.min(scheduleOffset+1,supplemental.total)}–{Math.min(scheduleOffset+30,supplemental.total)} od {supplemental.total}</span>
          {scheduleOffset+30<supplemental.total?<a className="fp-button" href={query(params,'scheduleOffset',String(scheduleOffset+30))}>Sledećih 30</a>:<span/>}
        </div>
      </section>}
      {data.page!=='finder'&&<><section className="fp-section"><div className="fp-section-heading"><h2>HT/FT prelazi</h2><span>Uzorak {data.aggregate.withHtFt}</span></div><div className="fp-transition-grid">{data.aggregate.htft.map(row=><div key={row.code}><a href={transitionHref(params,data.page,row.code)} aria-label={`Prikaži utakmice sa HT/FT prelazom ${row.code}`} aria-current={params.get('htft')===row.code?'true':undefined} style={{display:'block',color:params.get('htft')===row.code?'#f59e0b':undefined}}><strong>{row.code}</strong><b>{row.count}</b><span>{percent(row.percent)}</span></a></div>)}</div></section><section className="fp-section" id="results"><div className="fp-section-heading"><h2>{params.get('htft')?`Rezultati HT/FT ${params.get('htft')}`:'Poslednji rezultati'}</h2><span>{data.resultsTotal.toLocaleString('sr-Latn-RS')} završenih</span></div>{params.get('htft')&&<a className="fp-button" href={transitionHref(params,data.page,params.get('htft')!)}>Svi rezultati</a>}{data.results.length?<ResultTable matches={data.results}/>:<p className="fp-empty">Za ovaj izbor nema javno raspoloživih konačnih rezultata.</p>}{(data.league||params.has('htft'))&&<Pagination data={data} params={params} results/>}</section></>}
      </>}<div className="fp-data-note"><p>Statistika prikazuje istorijski uzorak i odvojena je od evidencije objavljenih tipova.</p></div></div></div></main><Sources/></div>;
}
function PublicDayRows({rows,results=false}:{rows:PublicDayMatch[];results?:boolean}) {
  return <div className="fp-results">{rows.map(row=><article className="fp-match" key={row.id}>
    <div className="fp-match-meta"><span>{row.league}</span><span>{date(row.date)} · {row.time}</span></div>
    <div className="fp-match-main"><strong className="fp-schedule-teams">{row.homeTeam} <span aria-hidden="true">—</span> {row.awayTeam}</strong>
      {results&&row.score&&<strong>{row.score.home} : {row.score.away}</strong>}</div>
  </article>)}</div>;
}
export function PublicFootballView({data,params,schedule,catalog=[],scheduleOffset=0,daily}:{data:PublicFootballPageData;params:URLSearchParams;schedule?:FinderSchedule;catalog?:readonly FinderScheduleLeague[];scheduleOffset?:number;daily?:DailySupplement}) {
  const seo=publicPageSeo(data,params);
  if(['overview','finder','league','match'].includes(data.page))return <StandardFootballView data={data} params={params} schedule={schedule} catalog={catalog} scheduleOffset={scheduleOffset}/>;
  const title=data.team?`${data.team.name} — statistika`:data.pair?`${data.pair.first.name} — ${data.pair.second.name}: H2H`
    :data.page==='teams'?'Statistika fudbalskih timova':data.page==='h2h'?'H2H — međusobni susreti':'Analize utakmica danas';
  return <div className="football-public"><Header/><main className="fp-shell">
    <nav className="fp-breadcrumbs" aria-label="Putanja stranice">{seo.crumbs.map((crumb,index)=><React.Fragment key={crumb.path}>{index>0&&<span aria-hidden="true">/</span>}<a href={crumb.path} aria-current={index===seo.crumbs.length-1?'page':undefined}>{crumb.name}</a></React.Fragment>)}</nav>
    <div className="fp-page-heading"><div><p className="fp-eyebrow">Elite Tips · Javna fudbalska statistika</p><h1>{title}</h1><p>{data.page==='today'?`${date(data.today)} · Raspored i istorijski pokazatelji, bez otkrivanja zaključanih VIP prognoza.`:seo.description}</p></div><a className="fp-button" href="/match-finder"><Search size={15}/>Match Finder</a></div>
    {data.page==='today'&&<nav className="fp-date-tabs" aria-label="Raspored i rezultati po danu">
      <a href={`/live-results?date=${addDays(data.today,-1)}`}>Juče</a><a href="/analize-danas" className="is-current" aria-current="page">Danas</a>
      <a href={`/live-results?date=${addDays(data.today,1)}`}>Sutra</a></nav>}
    <div className="fp-layout"><LeagueNav data={data}/><div className="fp-content">
      {data.page==='teams'||data.page==='h2h'?<DirectoryView data={data} params={params}/>:<>
        {data.team&&<><TeamOverview data={data}/><form className="fp-season-filter" method="get"><label>Sezona<select name="season" defaultValue={params.get('season')||''}><option value="">Sve raspoložive sezone</option>{data.team.seasons.map(season=><option key={season}>{season}</option>)}</select></label><button className="fp-button" type="submit">Prikaži</button></form></>}
        {data.pair&&<><PairOverview data={data}/><Pagination data={data} params={params} results/></>}
        {(data.page==='today'||data.team||data.rows.length>0)&&<section className="fp-section"><div className="fp-section-heading"><h2>{data.page==='today'?'Današnje utakmice':'Predstojeće utakmice'}</h2><span>{data.total+(daily?.fixtures.length||0)+(daily?.schedule?.total||0)} u dostupnom rasporedu</span></div>
          {data.rows.length?data.rows.map(row=><MatchRow key={row.match.id} row={row}/>):!daily?.fixtures.length&&!daily?.schedule?.rows.length?<p className="fp-empty">Za ovaj izbor trenutno nema potvrđenog javnog rasporeda. To ne znači da se utakmice ne igraju; izvor može imati nepotpunu pokrivenost.</p>:null}
          {!!daily?.fixtures.length&&<PublicDayRows rows={daily.fixtures}/>}
          {daily?.schedule&&<ScheduleRows schedule={daily.schedule}/>}
          {(data.page!=='today'||data.total>0)&&<Pagination data={data} params={params}/>}
        </section>}
        {!data.pair&&<section className="fp-section"><div className="fp-section-heading"><h2>{data.page==='today'?'Današnji završeni susreti':'Poslednji rezultati'}</h2><span>Uzorak {data.resultsTotal+(daily?.results.length||0)}</span></div>
          {data.results.length?<ResultTable matches={data.results}/>:!daily?.results.length?<p className="fp-empty">Nema potvrđenih konačnih rezultata za ovaj izbor u javnom uzorku.</p>:null}
          {!!daily?.results.length&&<PublicDayRows rows={daily.results} results/>}
          {data.team&&<Pagination data={data} params={params} results/>}
        </section>}
        {data.page!=='today'&&<section className="fp-section"><div className="fp-section-heading"><h2>HT/FT ishodi utakmica u uzorku</h2><span>Uzorak {data.aggregate.withHtFt}</span></div><div className="fp-transition-grid">{data.aggregate.htft.map(row=><div key={row.code}><strong>{row.code}</strong><b>{row.count}</b><span>{percent(row.percent)}</span></div>)}</div></section>}
      </>}
      <div className="fp-data-note"><p>Statistika opisuje raspoloživi istorijski uzorak, a ne verovatnoću ili garanciju budućeg ishoda. Ovaj pregled ne objavljuje privatne prognoze, kvote ili VIP analize.</p>
        <p>Podaci koji nedostaju nisu zamenjeni nulama. <a href="/fudbal">Pogledajte pokrivenost liga i dostupne sezone.</a></p>
        {daily&&[...daily.fixtures,...daily.results].some(row=>row.source==='football-data.org')&&
          <p>Football data provided by the <a href="https://www.football-data.org/" rel="noreferrer">Football-Data.org API</a>.</p>}
        {daily&&[...daily.fixtures,...daily.results].some(row=>row.source==='TheSportsDB')&&
          <p>Dopunski raspored i rezultati: <a href="https://www.thesportsdb.com/" rel="noreferrer">TheSportsDB</a>.</p>}
      </div>
    </div></div>
  </main><Sources/></div>;
}
const escape=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
export function renderPublicFootball(data:PublicFootballPageData,params:URLSearchParams,schedule?:FinderSchedule,catalog:readonly FinderScheduleLeague[]=[],scheduleOffset=0,daily?:DailySupplement) {
  const {path,title,description,structured,noindex}=publicPageSeo(data,params);
  return `<!doctype html><html lang="sr-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#0b0b0b"><title>${escape(title)} | Elite VIP Tips</title><meta name="description" content="${escape(description)}"><meta name="robots" content="${noindex?'noindex,follow':'index,follow'}"><link rel="canonical" href="${ORIGIN+path}"><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/football.css"><meta property="og:type" content="website"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${ORIGIN+path}"><meta property="og:image" content="${ORIGIN}/elite-football-hero.png"><script type="application/ld+json">${JSON.stringify(structured).replace(/</g,'\\u003c')}</script></head><body>${renderToStaticMarkup(<PublicFootballView data={data} params={params} schedule={schedule} catalog={catalog} scheduleOffset={scheduleOffset} daily={daily}/>)}</body></html>`;
}
export function renderPublicError(message:string,statusCode:number) {
  return `<!doctype html><html lang="sr-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,follow"><title>Fudbalski pregled | Elite VIP Tips</title><link rel="stylesheet" href="/football.css"></head><body><div class="football-public">${renderToStaticMarkup(<><Header/><main className="fp-shell fp-error"><p className="fp-eyebrow">Elite Tips · {statusCode}</p><h1>Fudbalski pregled</h1><p role="alert">{message}</p><a className="fp-button" href="/fudbal">Nazad na pregled</a></main><Sources/></>)}</div></body></html>`;
}
