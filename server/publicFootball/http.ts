import type { IncomingMessage,ServerResponse } from 'node:http';
import { publicSnapshotCache,type PublicSnapshotRead } from './store.js';
import { loadPublicSnapshot } from './databaseRouter.js';
import { buildPublicFootballPage,parseFinderFilters,verifiedScheduleMatches } from './model.js';
import { renderPublicFootball,renderPublicError } from './view.js';
import type { PublicSnapshot,PublicFootballPageData } from '../../src/types/publicFootball.js';
import { createHash } from 'node:crypto';
import { leaguePath,matchPath,pairPath,publicSlug } from './paths.js';
import { publicFootballRoute } from './routes.js';
import { buildLocalOpenFootballFallback } from './localOpenFootballFallback.js';
import { publicFootballSitemap,publicSitemapIndex } from './sitemaps.js';
import { loadFinderSchedule,loadFinderScheduleCatalog,usesFinderStats } from './finderSchedule.js';
import { readPublishedOpenLigaResults } from './publishedOpenLigaResults.js';
import { withOpenLigaResults } from './withOpenLigaResults.js';
import { withFinishedHistory } from './withFinishedHistory.js';
import { readPublicFootballDay } from '../footballProviders/pitchMatchesHandler.js';
import type { PublicDay } from '../footballProviders/publicDayFeeds.js';
import { dailyPageCacheControl,dailySupplement } from './dailySupplement.js';
export { publicFootballSitemap } from './sitemaps.js';

const snapshot=publicSnapshotCache(loadPublicSnapshot,60*60_000,30_000,buildLocalOpenFootballFallback());
export const clearPublicFootballCache=()=>snapshot.clear();
export const publicFootballCacheStats=()=>snapshot.stats();
const isReadResult=(value:PublicSnapshot|PublicSnapshotRead):value is PublicSnapshotRead=>'snapshot'in value&&'stale'in value;

// The public projection never receives operational metadata. Only the authorized
// analytics action calls this read-only diagnostic.
export const readPublicFootballDiagnostics=async(
  load:()=>Promise<PublicSnapshotRead>=()=>snapshot.readWithStatus(),now=new Date(),
)=>{
  try {
    const {snapshot:value,stale}=await load();
    const sync=value.collectorSync;
    const completedAt=Date.parse(sync?.completedAt??'');
    const age=now.getTime()-completedAt;
    const valid=Number.isFinite(age)&&age>=-5*60_000;
    const status=stale?'fallback':!valid?'unverified':sync?.status==='partial'?'partial'
      :sync?.status!=='complete'?'unverified':age>=36*3_600_000?'stale':'fresh';
    return {status,checkedAt:now.toISOString(),lastAttemptAt:valid?new Date(completedAt).toISOString():null,
      lastSuccessfulRefreshAt:valid&&sync?.status==='complete'?new Date(completedAt).toISOString():null,
      latestResultDate:/^\d{4}-\d{2}-\d{2}$/.test(sync?.freshestFinishedDate??'')?sync?.freshestFinishedDate??null:null};
  }catch{
    return {status:'unavailable',checkedAt:now.toISOString(),lastAttemptAt:null,lastSuccessfulRefreshAt:null,latestResultDate:null};
  }
};
export const createPublicFootballHandler=(load:()=>Promise<PublicSnapshot|PublicSnapshotRead>=()=>snapshot.readWithStatus(),
  clock=()=>new Date(),loadSchedule=loadFinderSchedule,loadCatalog=loadFinderScheduleCatalog,
  loadOpenLiga: Parameters<typeof withOpenLigaResults>[2]=readPublishedOpenLigaResults,
  loadDaily?: (date: string) => Promise<PublicDay>,
)=>async(request:IncomingMessage,response:ServerResponse)=>{
  response.setHeader('X-Content-Type-Options','nosniff');response.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  const url=new URL(request.url||'/','https://eliteviptips.com');
  const route=publicFootballRoute(url.pathname);
  if(route)for(const [key,value]of Object.entries(route))url.searchParams.set(key,value);
  const html=url.searchParams.has('page')&&url.searchParams.get('page')!=='sitemap';
  const send=(status:number,data:string,type:string)=>{response.statusCode=status;response.setHeader('Content-Type',type);response.end(request.method==='HEAD'?'':data);};
  const sendCached=(status:number,data:string,type:string)=>{
    const etag=`"${createHash('sha256').update(data).digest('base64url')}"`;
    response.setHeader('ETag',etag);
    const requestTag=request.headers?.['if-none-match'];
    const candidates=(Array.isArray(requestTag)?requestTag:[requestTag]).flatMap((value)=>typeof value==='string'?value.split(',').map(tag=>tag.trim()):[]);
    if((request.method==='GET'||request.method==='HEAD')&&(candidates.includes('*')||candidates.includes(etag))){response.statusCode=304;response.end();return;}
    send(status,data,type);
  };
  const error=(status:number,message:string)=>{response.setHeader('Cache-Control','no-store');send(status,html?renderPublicError(message,status):JSON.stringify({error:message}),html?'text/html; charset=utf-8':'application/json; charset=utf-8');};
  if(!['GET','HEAD'].includes(request.method||''))return error(405,'Ovaj pregled dozvoljava samo čitanje.');
  if((request.url||'').length>2200)return error(400,'Previše dugačak zahtev.');
  const action=url.searchParams.get('page')||url.searchParams.get('action')||'overview';
  if(action==='not-found')return error(404,'Tražena stranica ne postoji. Proverite adresu ili otvorite javni fudbalski pregled.');
  if(!['overview','finder','league','match','sitemap','teams','team','h2h','pair','today','league-alias','match-alias'].includes(action))return error(400,'Nepodržan javni pregled.');
  if(['match','match-alias'].includes(action)&&!/^[a-f0-9]{32}$/.test(url.searchParams.get('id')||''))return error(400,'Neispravan identifikator utakmice.');
  if(['league','league-alias','team'].includes(action)&&!/^[a-z0-9-]{1,160}$/.test(url.searchParams.get('slug')||''))return error(400,'Neispravan naziv lige ili tima.');
  if(action==='pair'&&(!/^[a-z0-9-]{1,160}$/.test(url.searchParams.get('first')||'')||!/^[a-z0-9-]{1,160}$/.test(url.searchParams.get('second')||'')||url.searchParams.get('first')===url.searchParams.get('second')))return error(400,'Neispravni timovi za H2H pregled.');
  if(action==='sitemap'&&url.searchParams.has('segment')&&!/^(stranice|lige|timovi|h2h|utakmice)-[1-9]\d{0,3}$/.test(url.searchParams.get('segment')||''))return error(400,'Neispravna mapa sajta.');
  const now=clock();
  try{parseFinderFilters(action==='overview'||action==='finder'?url.searchParams:new URLSearchParams(),now);}catch(value){return error(400,(value as Error).message);}
  const isDailyHtml=html&&action==='today';
  const finderCatalog=html&&(action==='finder'||isDailyHtml&&loadDaily)?loadCatalog().catch(()=>[]):Promise.resolve([]);
  const liveDay=isDailyHtml&&loadDaily?loadDaily(parseFinderFilters(new URLSearchParams(),now).from).catch(()=>undefined):Promise.resolve(undefined);
  const dailySchedule=isDailyHtml&&loadDaily?finderCatalog.then(catalog=>{
    const {from}=parseFinderFilters(new URLSearchParams(),now);
    const filters=parseFinderFilters(new URLSearchParams({from,to:from}),now);
    return loadSchedule(filters,now,{catalog:catalog.length?catalog:undefined,maxWait:2400});
  }).catch(()=>undefined):Promise.resolve(undefined);
  try{
    const loaded=await load();
    const freshness=isReadResult(loaded)?loaded:null;
    const original=freshness?freshness.snapshot:loaded as PublicSnapshot;
    // Keep the ODbL database separate. Extra matches feed only our attributed HTML
    // application views and never alter the public JSON/sitemap or Turso snapshot.
    const value=html?withFinishedHistory(await withOpenLigaResults(original,now,loadOpenLiga),now):original;
    response.setHeader('Cache-Control','public, max-age=0, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=604800');
    if(action==='sitemap'){
      const segment=url.searchParams.get('segment');
      const xml=segment?publicFootballSitemap(value,now,segment):publicSitemapIndex(value);
      if(xml===null)return error(404,'Tražena mapa sajta ne postoji.');
      return sendCached(200,xml,'application/xml; charset=utf-8');
    }
    const redirect=(path:string)=>{response.statusCode=301;response.setHeader('Location',path);response.end();};
    if(action==='league-alias'){
      const slug=url.searchParams.get('slug'),matches=value.leagues.filter(league=>league.slug===slug||publicSlug(league.name)===slug);
      return matches.length===1?redirect(leaguePath(matches[0].slug)):error(404,'Liga nije pronađena u javnom pregledu.');
    }
    if(action==='match-alias'){
      const match=value.matches.find(match=>match.id===url.searchParams.get('id'));
      return match?redirect(matchPath(match)):error(404,'Utakmica nije pronađena u javnom pregledu.');
    }
    let data:PublicFootballPageData;
    try{data=buildPublicFootballPage(value,action as PublicFootballPageData['page'],url.searchParams,now);}catch(value){return error(400,(value as Error).message);}
    if(action==='league'&&!data.league||action==='match'&&!data.match||action==='team'&&!data.team||action==='pair'&&!data.pair)return error(404,'Za ovaj izbor nema javno dostupnih podataka.');
    if(html&&data.pair&&route&&url.pathname!==pairPath(data.pair.first,data.pair.second))return redirect(pairPath(data.pair.first,data.pair.second));
    if(html){
      response.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
      if(isDailyHtml){
        response.setHeader('Cache-Control',dailyPageCacheControl(now));
        const [live,schedule]=await Promise.all([liveDay,dailySchedule]);
        const daily=dailySupplement(data,live,schedule,now);
        const displayed={...data,rows:data.rows.filter(row=>!daily.supersededUpcoming.has(row.match.id)),
          total:Math.max(0,data.total-daily.supersededUpcoming.size)};
        return sendCached(200,renderPublicFootball(displayed,url.searchParams,undefined,[],0,daily),'text/html; charset=utf-8');
      }
      // Fixture-only data is licensed for presentation here, not the public JSON, sitemap,
      // historical snapshot or statistics. Do not use it to satisfy statistical filters.
      const mayUseSchedule=action==='finder'&&!usesFinderStats(data.filters);
      if(action==='finder')response.setHeader('Cache-Control','public, max-age=0, s-maxage=90, stale-while-revalidate=30');
      const catalog=await finderCatalog;
      const extraOffsetRaw=Number(url.searchParams.get('scheduleOffset')||0);
      const extraOffset=Number.isSafeInteger(extraOffsetRaw)&&extraOffsetRaw>=0&&extraOffsetRaw<=20000?extraOffsetRaw:0;
      let schedule;
      if(mayUseSchedule){
        const verified=verifiedScheduleMatches(value.matches,data.filters,now);
        const selected=data.filters.league;
        schedule=await loadSchedule({ ...data.filters, offset: data.total ? extraOffset : data.filters.offset },now,{
          catalog:catalog.length?catalog:undefined,
          // Keep the broad overview bounded, but don't discard an individual league's
          // supplemental feed just because one match already has verified statistics.
          excludeLeagueSlugs:selected?undefined:new Set(verified.map(match=>match.league.slug)),
          knownFixtures:selected?verified.filter(match=>match.league.slug===selected):undefined,
        }).catch(()=>undefined);
      }
      return sendCached(200,renderPublicFootball(data,url.searchParams,schedule,catalog,extraOffset),'text/html; charset=utf-8');
    }
    response.setHeader('X-Robots-Tag','noindex');
    const publicData=JSON.parse(JSON.stringify(data)) as Record<string,any>;
    for(const key of ['lastUpdatedAt','collectorSync','truncated','dataSnapshotAt','dataStale','dataStaleReason','unavailableLeagues','coverageWarnings'])delete publicData[key];
    const stripCheckTimestamp=(match:Record<string,any>)=>{if(match)delete match.checkedAt;};
    stripCheckTimestamp(publicData.match);
    for(const row of publicData.rows||[]){delete row.missing;stripCheckTimestamp(row.match);}
    for(const match of [...(publicData.results||[]),...(publicData.h2h||[])])stripCheckTimestamp(match);
    return sendCached(200,JSON.stringify(publicData),'application/json; charset=utf-8');
  }catch{return error(503,'Javni fudbalski podaci trenutno nisu dostupni. Pokušajte ponovo kasnije.');}
};
export default createPublicFootballHandler(undefined,undefined,undefined,undefined,undefined,
  date=>readPublicFootballDay(date).then(result=>result.data));
