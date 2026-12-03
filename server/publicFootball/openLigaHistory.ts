import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { openLigaLeagues, openLigaSeason, parseOpenLigaSeason, projectOpenLigaSeason, type OpenLigaCode,
  type OpenLigaSeason } from './openLigaResults.js';

const path = 'data/openligadb/history.json.gz';
let stored: OpenLigaSeason[] | undefined;
let projection: { at:number; rows:ReturnType<typeof projectOpenLigaSeason> } | undefined;
function seasons() {
  if (stored) return stored;
  try {
    const raw = JSON.parse(gunzipSync(readFileSync(resolve(process.cwd(), path)), { maxOutputLength: 1_500_000 }).toString());
    if (raw?.source !== 'OpenLigaDB' || raw.license !== 'ODbL-1.0' || !Array.isArray(raw.seasons) || raw.seasons.length > 30) return stored = [];
    const byLeagueYear = new Map<string, OpenLigaSeason>();
    for (const value of raw.seasons) {
      if (!value || typeof value.league !== 'string' || !Object.hasOwn(openLigaLeagues, value.league)) continue;
      const season = parseOpenLigaSeason(value.league as OpenLigaCode, value);
      if (season) byLeagueYear.set(`${season.league}:${season.season}`, season);
    }
    return stored = [...byLeagueYear.values()];
  } catch { return stored = []; }
}

export function readOpenLigaHistory(now: Date) {
  const at=now.getTime();
  if(projection&&at>=projection.at&&at-projection.at<3_600_000)return projection.rows;
  const current=openLigaSeason(now);
  const rows=seasons().filter(season=>season.season<current)
    .flatMap(season=>projectOpenLigaSeason(season,now).filter(match=>match.status==='finished'));
  projection={at,rows};
  return rows;
}
