[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/devpras22/token-radar-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/devpras22/token-radar-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar reads the sealed snapshot of 758 protocols, ranks the 178 that record no token by an implied launch value (a least-squares fit of token market cap on TVL and category, times a proportional-hazards estimate of the odds of a launch within 365 days), and gives each one a costed seven-step farm plan.

Run it with Node 22 (standard library only, nothing to install): `mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <the kit>/input/snapshot.json`, then open `out/dashboard/index.html` in a browser.

The page takes its state from the address: `index.html` is the board, `?view=detail&slug=<slug>` one protocol, `?category=&chain=&q=` the board filtered, `?view=method` the fits in full.
