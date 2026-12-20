# Engine versions

The studio writes the engine it used into every recall string (`engine`, 12 hex characters) and onto the QC sheet.
To repeat a master exactly with an older engine: find its hash below, `git checkout <tag>`, then
`node bin/fam-master.mjs your-mix.wav out.wav --recall <string>`. The CLI warns when the string was made with another engine.

| Engine (sha256, first 12) | Release tags with exactly this engine |
|---|---|
| `6f6ce5454022` | v2026.12.3 |
| `aa97bb9efe40` | v2026.12.4 |
| `eb60754817aa` | v2026.12.4-2, v2026.12.5 |
| `26410e428ae6` | v2026.12.5-2 |
| `f58bbbcc6df7` | v2026.12.6 |
| `268fea9d8a71` | v2026.12.8 |
| `2df1e06f180a` | v2026.12.8-2 |
| `ba733640002d` | v2026.12.10 |
| `02f5746eb8ad` | v2026.12.12 |
| `416ba6de129b` | v2026.12.20 |
