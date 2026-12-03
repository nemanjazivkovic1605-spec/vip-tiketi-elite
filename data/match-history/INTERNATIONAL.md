# International completed-match archive

- Source: [OpenFootball football.json, pinned revision](https://github.com/openfootball/football.json/tree/e0819dc1af0f2e38c95e7c402529725d16316b71), [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- File: `international-history.json.gz`. Seasons: 2023/24, 2024/25, 2025/26 where verified. Every row is a completed regular-time result with a date and two teams. HT is optional and never made up. No logos, odds, xG, or user data are included.
- 24 league-seasons passed the minimum coverage and date checks: 7,735 FT, 7,185 with HT. The eligible subsets are not necessarily complete; the download script reports each missing or insufficiently covered season.
- Reproduce with the reviewed revision: `node --import tsx scripts/backfill-openfootball-history.ts e0819dc1af0f2e38c95e7c402529725d16316b71`. A changed dataset should be reviewed before replacing this file.
- The separately licensed German historical archive lives under `data/openligadb` and is not combined with this downloadable CC0 file.
