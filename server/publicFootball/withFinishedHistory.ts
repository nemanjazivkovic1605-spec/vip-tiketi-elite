import type { PublicMatch, PublicSnapshot } from '../../src/types/publicFootball.js';
import { teamKey } from '../freeFootballFeeds.js';
import { projectFinishedOpenFootball,readFinishedOpenFootballFile } from './finishedOpenFootballArchive.js';
import { snapshotFromMatches } from './store.js';

const cached = new WeakMap<PublicSnapshot, { at:number; result:PublicSnapshot }>();
const identity = (match: PublicMatch) =>
  `${match.league.slug}:${match.date}:${teamKey(match.homeTeam)}:${teamKey(match.awayTeam)}`;
let projected: { at:number; rows:PublicMatch[] } | undefined;
const readArchive = (now:Date) => {
  const at=now.getTime();
  if(projected&&at>=projected.at&&at-projected.at<3_600_000)return projected.rows;
  const rows=projectFinishedOpenFootball(readFinishedOpenFootballFile(),now);
  projected={at,rows};
  return rows;
};

export function withFinishedHistory(snapshot: PublicSnapshot, now:Date, read = readArchive) {
  const at=now.getTime(), previous=read===readArchive?cached.get(snapshot):undefined;
  if (previous&&at>=previous.at&&at-previous.at<60_000) return previous.result;
  const rows=read(now);
  const existing=new Set(snapshot.matches.map(identity));
  const additions=rows.filter(row=>{
    if(row.status!=='finished'||row.ft.home===null||row.ft.away===null)return false;
    const key=identity(row);
    if(existing.has(key))return false;
    existing.add(key);
    return true;
  });
  const result=additions.length
    ?snapshotFromMatches([...snapshot.matches,...additions],now,snapshot.truncated,snapshot.excluded,snapshot.provenance,snapshot.collectorSync)
    :snapshot;
  if(read===readArchive)cached.set(snapshot,{at,result});
  return result;
}
