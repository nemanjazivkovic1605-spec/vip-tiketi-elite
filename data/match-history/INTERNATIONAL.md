# International completed-match archive

- Source: [OpenFootball football.json, pinned revision](https://github.com/openfootball/football.json/tree/e0819dc1af0f2e38c95e7c402529725d16316b71), [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- File: `international-history.json.gz`. Seasons: 2023/24, 2024/25, 2025/26 where verified. Every row is a completed regular-time result with a date and two teams. HT is optional and never made up. No logos, odds, xG, or user data are included.
- 27 league-seasons passed the minimum coverage and date checks: 8,875 FT, 8,271 with HT. The eligible subsets are not necessarily complete; the download script reports each missing or insufficiently covered season.
- The Premier League (`en.1.json`) is complete for 2023/24, 2024/25 and 2025/26: 380 FT each, with 369, 364 and 353 verified HT respectively. All 20 clubs and 380 distinct ordered pairings are required for a season to be included. Match dates and scores come from the league files; team labels use the same canonical names as the English collector.
- Reproduce with the reviewed revision: `node --import tsx scripts/backfill-openfootball-history.ts e0819dc1af0f2e38c95e7c402529725d16316b71`. A changed dataset should be reviewed before replacing this file. From the preceding 24-dataset archive at the same upstream revision, append only Premier League without rewriting old data with the same command plus `--append-league en.1`.
- The separately licensed German historical archive lives under `data/openligadb` and is not combined with this downloadable CC0 file.
