# PerpWatch — demo script (≤3 min, screen recording, no voiceover needed)

Use text overlays / captions instead of a voiceover, or record the narration
below. Total ~2:45. Record at 1280×800 against the live demo (or localhost
with the snapshot + live prices).

## 0:00–0:15 — Hook
- Show the radar top: market cards (SOL/ETH/BTC prices, OI), status line
  "live prices ✓ · on-chain custody ✓".
- Caption: "Every open Jupiter Perps position — and how close it is to getting
  liquidated. Live, from on-chain state."

## 0:15–0:50 — The radar
- Scroll the liquidation map (longs/shorts bars per 1% band).
- Caption: "This is where liquidations cluster. $X liquidates if SOL falls
  another 2% — that's the cascade zone."
- Click SOL filter + "within 5%": table re-sorts to nearest-to-liquidation.
- Point at the top row (e.g. 196x short at 0.30%): "This position dies on a
  0.3% move."

## 0:50–1:20 — Zombies
- Point at the 🧟 chip: "71 zombie positions."
- Caption: "Their borrow fees already ate their collateral. They only survive
  on unrealised profit — one rally wipes them."
- Open one zombie row's owner on Solscan (new tab, briefly).

## 1:20–2:00 — Wallet watch (the cross-check)
- Paste a wallet with open positions (e.g. 8Mtzci2dVHHFe7kVkXFCt9NegD84scFwGLjUp1WRZzoH).
- Show the table: "Jupiter says this $3.56M long liquidates at $52.08.
  Our engine — computed independently from on-chain custody parameters —
  says $52.08. Delta: 0.00%."
- Caption: "We don't ask you to trust our math. Jupiter's own numbers agree."

## 2:00–2:30 — What-if calculator
- Set SOL long, entry = current mark, size $100,000, collateral $10,000.
- Show liquidation price $60.16, distance 9.8%, and the move table:
  "a 10% drop leaves this position 0.2% from liquidation."
- Caption: "Price your liquidation before you open the trade."

## 2:30–2:45 — Close
- Show the footer methodology briefly.
- Caption: "PerpWatch — read-only, no wallet connection, no sign-up.
  Built on public Solana state. GitHub link in the submission."
- End card: repo URL + live demo URL.

## Recording notes
- Use the live demo URL (not localhost) so the video shows real live prices.
- If live prices fail on the recording machine, the snapshot fallback still
  shows real positions — acceptable, but prefer a run where the status line
  shows both ✓.
- Do NOT add a fake voiceover. Text captions only, or Dawei records his own.
