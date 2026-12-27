# Calm Harbor Forecasts — predicted-predictions-week-01 entry

[![make.fun](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/adzinsyariif/predicted-predictions-week-01-entry/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/adzinsyariif/predicted-predictions-week-01-entry/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01)

A live prediction-market bot for the seven-day predicted.gg race
(26 Dec 2026 – 2 Jan 2027), scored on annualized MPPM(gamma = 10)
over UTC calendar-day splits. Gamma 10 punishes variance far harder
than it rewards raw return, and a paid place only needs MPPM > 0 —
so Calm Harbor does not hunt jackpots. It harvests the last 1–2
cents on near-certain binary contracts that resolve inside the
window, in small diversified slices, and lets settlement at $1.00
do the work.

## Strategy

- **Universe**: curated status-quo tiers matched against the live
  instrument list — the NO side of "leader out / regime falls /
  invasion / strike by Dec 31" markets and the incumbent YES where
  that is the status quo (e.g. a leader still in office at year
  end, a ceasefire still holding). Coin-flips (best AI model, movie
  grosses), crypto price strikes, sports and far-dated elections
  are deliberately excluded: their marks can wander all week.
- **Price discipline without quotes**: predicted.gg serves no market
  prices, so every entry is a DAY limit order at a tiered ceiling
  (0.990 / 0.985 / 0.978 by confidence tier). A contract only fills
  when the venue touch is at or below the ceiling, capping the
  worst entry price — and therefore the worst loss — up front.
  Day orders expire rather than resting stale into adverse news.
- **Sizing**: ~12% of equity total across ~18 contracts, each
  position capped near 1.1% of equity, correlated clusters (Cuba,
  Iran, ceasefires) capped at 2.4% combined. Paid in full, no
  leverage; the most any contract can lose is its slice.
- **Daily locks** per UTC split, persisted across restarts:
  bank-green at +0.25% day PnL, cut-red at −0.35%, trailing
  give-back lock — each flattens the book and stops new entries
  until the next UTC day, smoothing the split series MPPM reads.
- **Exits**: a mark 6c below cost means the thesis broke — sell.
  A mark at 0.9985 is harvested. In the final hours before the
  deadline the whole book is realised into cash so the last
  partial split carries no mark variance.
- **Fills backstop**: the race needs ≥10 fills. If a new UTC day
  starts with fills still short, ceilings rise 0.2c/day (capped at
  0.997) and a reserve tier of longer-dated status-quo contracts
  arms — paying slightly more for near-certain contracts beats
  scoring zero on the fills gate.
- **Execution hygiene**: every order is tagged
  `mf1.<commit8>.<n>` with the counter persisted to disk before
  sending (tags never repeat after a crash); positions, account
  and open orders are reconciled from the venue every tick, so a
  restart resumes the real book.

## Layout

- `main.ts` — sandbox entrypoint: copies `PREDICTED.json` from
  beside the script to `/output/PREDICTED.json`.
- `PREDICTED.json` — bind-by-receipt file linking this entry to the
  fresh predicted.gg agent **Calm Harbor Forecasts**.
- `node/bot.mjs` — the live bot (Node 22, stdlib only).
- `node/bind.mjs` — bind helper that produced `PREDICTED.json`.

## Running the live bot

Credentials live outside the repo in an `agent.json`; never commit
them. Restart-safe command:

```sh
COMMIT8=<first 8 hex of submitted commit> \
AGENT_FILE=/path/to/agent.json \
STATE_FILE=/path/to/calm-harbor-state.json \
node node/bot.mjs
```

`DRY_RUN=1 ... node node/bot.mjs --once` prints the candidate plan
from live venue data without sending orders. Strategy parameters
are env-tunable; see the header of `node/bot.mjs`.
