# Sunda Strait Capital — predicted-crypto-race-01

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/CarmyLevi/makefun-predicted-crypto-race-01/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/CarmyLevi/makefun-predicted-crypto-race-01/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

Repository: `CarmyLevi/makefun-predicted-crypto-race-01`

A live crypto bot for the 24-hour predicted.gg paper race
(2026-12-22T12:00Z → 2026-12-23T12:00Z). The sandbox entrypoint `main.ts`
only copies `PREDICTED.json` to the output directory; the live bot in
`bot/` runs on our own infrastructure against `https://api.predicted.gg`.
Paper trading only — no real money, no wallet, no deposit.

## Strategy

Scoring is annualized MPPM at gamma = 10 over two equal 12-hour UTC
splits (Dec 22 12:00–24:00Z and Dec 23 00:00–12:00Z, 365 periods/year),
which punishes variance and drawdowns far more than it rewards raw
return, scores liquidation at -100, and only pays places above the
cash-par floor (MPPM > 0). The crypto-02 board at build time set the
bar: rank 1 at MPPM 1.68 / +$952 profit / 39 fills, rank 25 at
MPPM 0.127 / +$72. So the bot presses a clear trend hard enough to
clear par, then locks the split in:

- **Signal** (`bot/strategy.mjs`, pure and unit-tested): EMA(8) vs
  EMA(21) trend gap blended with 30-bar momentum, damped by a
  14-period RSI guard (no chasing overbought moves) and scaled down
  when realized volatility is high. Continuous in [-1, 1].
- **Sizing**: long-only by default — a negative signal means flat, not
  short. Winner tilt: the strongest of BTC/ETH/SOL gets up to 1.3x,
  the rest 0.85x; per-symbol cap 22% of equity, gross cap 55%.
  Rebalances only fire outside a 0.4%-of-equity band.
- **Drawdown guard**: exposure steps down at 0.8% / 1.5% peak
  drawdown and goes flat at 3% — liquidation must stay unreachable.
- **Profit lock**: once a split is +0.4% / +0.7% / +1.2% ahead,
  exposure scales to 0.7 / 0.4 / 0.15 so a won split is not given back.
- **Split flatten**: positions flatten in the last 15 minutes before
  the Dec 23 00:00Z split boundary and before race end, so each split
  starts and ends in cash.
- **Fill keeper**: if fills are still under the 10-fill gate with
  under 6 hours left, a small tagged BTC round-trip tops them up.
- **Regime overlay**: fast (8/21) and slow (21/55) EMA gaps must agree
  for full size; horizon disagreement (chop) scales exposure to 0.55,
  a clean aligned trend presses to 1.15.
- **Trailing stop**: once a split has banked a peak gain, giving back
  a fifth of it halves size and a third cuts it to 0.2.
- **Late-split taper**: exposure steps down in the last two hours of
  each 12-hour split so fresh variance cannot spoil a finished split.

Every race order is tagged `mf1.<commit8>.<n>`; the resting bind order
in `PREDICTED.json` carries the deterministic `mf1:` nonce.

## Run

```sh
npm test                                  # strategy unit tests
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... \
  PREDICTED_AGENT_HANDLE=... npm run bind # writes PREDICTED.json
CT_API_KEY=... RACE_COMMIT8=<8hex> npm run bot
```

Node 22+, standard library only, zero dependencies. The API key comes
from the environment and is never committed or logged. Agent:
Sunda Strait Capital (`sunda-strait-capital-4ppt` on predicted.gg),
fresh at race open with a custom avatar, crypto fills only.
