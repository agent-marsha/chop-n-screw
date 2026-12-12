# Studying old DJ Screw tapes — what the real thing actually does

*Research note for the [CSC35] "Chop & Screw" web app. 22 Dec 2026.*

Goal: stop guessing what "chopped and screwed" sounds like and **measure a real Screw tape**, then
retune the app's defaults to match. Measurements below were made with this repo's own
`analyze_beat.py` (onset-flux tempo + grid fit) on audio pulled from a public archive.

---

## Sources

**Audio measured** — *DJ Screw Discography* collection, Internet Archive (fan upload):
`archive.org/details/DJScrewChapter001DonDeal1997` — **Chapter 001 (1997)**, 15 tracks. Individual
cuts are titled with the **original song**, which lets us compute the slowdown ratio directly.

**Technique (written sources):**
- Wikipedia, *Chopped and screwed* — "slowing the tempo of a song down to 60 and 70 quarter-note beats
  per minute", plus skipping beats, scratching, stop-time.
- Plugged Supply, *How to Make Chopped and Screwed Remixes* — the clearest description of the method:
  two copies of one record on two turntables, pitch control down, **crossfader cuts between the two
  copies** (the two are offset, so cutting repeats/skips a word or beat), recorded to cassette, then the
  **master cassette slowed again** by the four-track's pitch control. Also "slow by 20–35%, aim for
  60–70 BPM result".
- Red Bull Music Academy Daily, *DJ Screw: A Fast Life In Slow Motion* — "two copies, one just behind
  the other, and he'd chop back and forth between them with his crossfader at moments he wanted to
  bring out…"
- Handbook of Texas (via Plugged Supply) — songs "slowed to half their normal speed or less".
- Houston.com, *DJ Screw and Houston Rap History* — slowed to "roughly 60–70 BPM from original speeds
  of 80–100".

---

## What the technique actually is

1. **Screw = varispeed, not time-stretch.** The pitch falls *with* the tempo. The deep, dragging vocal
   is the point. (The app already does this: `playbackRate`.)
2. **Chop = cutting between two copies that are offset.** Not a filter or an effect — a *playhead jump*.
   With deck B a beat behind deck A, cutting to B repeats the last beat; cutting from B to A skips one.
   That is exactly the app's **repeat** and **cut** gestures.
3. **Two-stage slowdown.** The two-deck performance was recorded to cassette, then the master was
   slowed *further* on a four-track. Total slowdown = both stages multiplied.
4. **Chopping is placed, not constant.** He "chopped back and forth … at moments he wanted to bring
   out" a word or phrase. Chops are phrase-level gestures on a mostly-riding beat, not a per-beat effect.
5. Tapes are **continuous** mixes — songs blend, no silence, with DJ drops and freestyles over the top.

---

## Measurements

Tempo, measured on **three 90-second windows** per track (folded out of double-time readings).

| track (original artist) | windows (BPM) | median |
|---|---|---|
| 101 Spice 1 | 70.4, 70.2 | **70.4** |
| 102 E-40 *Million Dollar Spot* | 72.8, 72.8 | **72.8** |
| 104 UGK *Good Stuff* | 76.7, 76.7, 76.7 | **76.7** |
| 105 Above The Law | 73.7, 73.7, 73.8 | **73.7** |
| 106 LL Cool J *Loungin (Who Do Ya Luv)* | 78.2, 78.2, 78.3 | **78.2** |

**Slowdown ratio** (screwed tempo ÷ the original song's published tempo):

| song | original | screwed | ratio | semitones |
|---|---|---|---|---|
| UGK — *Good Stuff* | **97 BPM** (GetSongBPM) | 76.7 | **0.79×** | −4.0 |
| LL Cool J — *Loungin (Who Do Ya Luv)* | **100 BPM** (SongBPM) | 78.2 | **0.78×** | −4.2 |

### Headline findings

- A 1997 Screw tape sits at **≈70–78 BPM**, and it is *very* stable — repeat windows agree to ±0.1 BPM
  on 4 of 5 tracks.
- The playback rate he used is **≈0.78–0.79×** — a **~21% slowdown, about −4 semitones**.
- **This is milder than the folklore.** The widely repeated "60–70 BPM" / "half speed or less" is the
  *bottom* of the range; the tape I measured sits **above** it. The app's current default of **0.65
  (a 35% slowdown)** is more aggressive than this tape.

---

## What this means for the app

1. **The default Screw is too heavy.** 0.65 on a 92 BPM track gives ~60 BPM — the very bottom of the
   cited range, and well below the measured 70–78. Real Screw ≈ **0.78**.
2. **Better: target an output tempo, not a fixed rate.** Real Screw lands in a narrow band (~70–78 BPM)
   regardless of the source. So the app should set the default rate so the *result* lands in that band
   (clamped to the slider range), rather than always using one rate.
3. **The gesture model is right.** "Two copies offset by a beat" → repeat / cut / juggle is exactly the
   measured mechanism. Keep it.
4. **Sparse, phrase-level chopping is correct** — matches "at moments he wanted to bring out".
5. **The two-stage slowdown** supports keeping an optional second, gentle varispeed pass (the app's
   "tape texture" wow/flutter is a cousin of this).

---

## Limits / honest caveats

- **One tape, five tracks.** It's a single 1997 upload. Screw made ~350 tapes across a decade; tempo
  habits could differ by era (and the "half speed" claim may describe other tapes). Proportions matter
  more than the exact number.
- The **grid-fit scores on these dense mixes are low** (median onset ~70 ms off grid), so these are
  *approximate* tempo readings — but the window-to-window stability (±0.1 BPM) makes the tempo itself
  trustworthy.
- I did **not** measure chop *frequency* from the audio; the audio-based chop-rate estimate is not
  reliable enough to claim. The "phrase-level, deliberate" description comes from the written sources.
- I checked this **by measurement, not by ear.**
- Audio is a **fan upload** used here for analysis only; it is not redistributed and nothing from it is
  shipped in the app.
