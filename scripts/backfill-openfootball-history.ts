import { mkdirSync,renameSync,writeFileSync } from 'node:fs';
import { dirname,resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { finishedOpenFootballPath,normalizeFinishedOpenFootball,type FinishedOpenFootballArchive,
  type HistoricalLeagueFile,type HistoricalSourceFile } from '../server/publicFootball/finishedOpenFootballArchive.js';
import { historicalLeagueSpecs } from '../server/publicFootball/historicalLeagueSpecs.js';

const revision=process.argv[2];
if (!/^[a-f0-9]{40}$/.test(revision||'')) throw new Error('Zadajte tačan upstream Git commit.');
const seasons=['2023-24','2024-25','2025-26'];
const leagues=Object.keys(historicalLeagueSpecs) as HistoricalLeagueFile[];
const candidates=seasons.flatMap(season=>leagues.map(league=>({season,league})));
const base='https://raw.githubusercontent.com/openfootball/football.json/';
const output:HistoricalSourceFile[]=[];
const unavailable:string[]=[];
let cursor=0;

async function read(location:string) {
  const response=await fetch(new URL(location,base),{signal:AbortSignal.timeout(18000),redirect:'error'});
  if(response.status===404)return null;
  if(!response.ok)throw new Error(`OpenFootball odgovor ${response.status}.`);
  if(Number(response.headers.get('content-length'))>540_000)throw new Error('OpenFootball datoteka je prevelika.');
  const text=await response.text();
  if(Buffer.byteLength(text)>540_000)throw new Error('OpenFootball datoteka je prevelika.');
  return JSON.parse(text);
}
await Promise.all(Array.from({length:4},async()=>{
  for(;;){
    const item=candidates[cursor++];
    if(!item)return;
    const {league,season}=item, path=`${season}/${league}.json`;
    const raw=await read(`${revision}/${path}`);
    if(!raw){unavailable.push(`${path}: nema datoteke`);continue;}
    const matches=normalizeFinishedOpenFootball(raw,season);
    const upstreamRows=Array.isArray(raw.matches)?raw.matches.length:0;
    const followingYear=Number(season.slice(0,4))+1;
    if(matches.length<100||matches.length<0.8*upstreamRows||String(matches.at(-1)?.[0]||'')<`${followingYear}-03-01`){
      unavailable.push(`${path}: uzorak nedovoljan (${matches.length}/${upstreamRows})`);
      continue;
    }
    output.push({league,season,matches});
  }
}));
if(output.length<12) throw new Error('Nedovoljno potvrđenih sezona. Postojeća arhiva nije zamenjena.');
output.sort((a,b)=>a.league.localeCompare(b.league)||a.season.localeCompare(b.season));
const archive:FinishedOpenFootballArchive={
  source:'OpenFootball',license:'CC0-1.0',revision,capturedAt:new Date().toISOString(),datasets:output,
};
const file=resolve(finishedOpenFootballPath), temp=`${file}.tmp`;
mkdirSync(dirname(file),{recursive:true});
writeFileSync(temp,gzipSync(Buffer.from(JSON.stringify(archive)),{level:9}));
renameSync(temp,file);
console.log(JSON.stringify({
  revision, supported:output.map(({league,season,matches})=>({league,season,ft:matches.length,ht:matches.filter(match=>match[4]!==null).length})),
  totals:{seasons:output.length,ft:output.reduce((sum,row)=>sum+row.matches.length,0),
    ht:output.reduce((sum,row)=>sum+row.matches.filter(match=>match[4]!==null).length,0)},unavailable:unavailable.sort(),
},null,2));
