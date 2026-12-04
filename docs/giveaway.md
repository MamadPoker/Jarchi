[← Jarchi](../README.md) · [Docs](README.md)

# Giveaway

A prize wheel, giveaways from Kick and Twitch chat, and a coin flip, on three tabs: **Wheel**, **Giveaway**, **Coin flip**. They live in the panel (there's no OBS link for them). **Pop out** opens the page in its own window for a second monitor, in the panel's language and with its own **فا | EN** switch (it changes only that window's language), and **Always on top** keeps it above other windows. Everything is saved in `data/luck.json`.

## Wheel

- **My wheels**: up to 30, each with its own name. New installs start with three samples: Punishments, Next game and Sub prizes. Jarchi's own names and slices (the samples', a new wheel's and slice's) follow the panel's language until you change them; what you write or change stays as you wrote it.
- **Slices**: 2 to 60, each with its text and, with **Separate chance per slice** on, its own chance: very low, low, normal or high. Off, every slice has the same chance. A slice's text shows in full on the wheel: smaller, or on two lines, when it's long (very long text in a thin slice is still cut with "…").
- **Tick sound** as it passes each slice, and **Remove the winner after** for prizes there's only one of. **Restore slices** (shown once one is out) puts every slice it took out back in its place, with its chance.
- **Spin**, the result, and the last 5 spins.

## Giveaway

Viewers join by typing a word in Kick or Twitch chat.

1. Set it up:
   - **Entry word** (`!join` by default) and **Who can join**: everyone or subs only.
   - **Subs get double chance**: each sub counts twice in the draw.
   - **Entry timer**: manual, 1, 2 or 5 minutes.
   - **How long names spin**: 3, 5 or 10 seconds, or type your own in **Custom**: whole seconds from 2 to 180 (Persian digits work too). The winner's name spins that long, a loser's a little less. A long spin rolls at full speed and slows down over its last few seconds.
   - **Winners** (1–5) and **Losers** (0–5, just for suspense). **Order**: losers first, then the winner, or random. **After each name**: pause until **Next name**, or back to back.
   - **Previous winners can't join**.
2. **Start giveaway**: the **Entrants** list fills live as viewers type the word, everyone who joined with the newest on top (subs marked **SUB ×2**). **Close entries** by hand, or let the timer close them.
3. **Draw**: the draw area grows to fill the window, the page dimmed behind it, and the names spin in large type and land one by one, losers struck through, winners in gold. **Close** (or Esc) lands the rest at once. With Windows' or Jarchi's **Reduce animations**, it doesn't grow or spin: it fades in and shows each name.
4. A few seconds after the last winner, the draw area goes back to its place and keeps the winners there. Under **Entrants**, the losers are struck through and the winners are gold. **Winners' next messages in chat** show under the result, so you know they're watching. Press **Draw** again to draw from the same entrants (without this round's winners while **Previous winners can't join** is on).

## Coin flip

**Flip** a Jarchi coin: heads or tails, a score since the start of the stream (**Reset** sets it back to 0 and clears the flips) and the last 6 flips.
