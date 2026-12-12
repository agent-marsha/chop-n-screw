# Chop & Screw

A small, self-contained web app that turns an MP3 into a Houston-style **chopped & screwed** remix,
in the spirit of DJ Screw. Drop in a track and it gets slowed down (pitch falls with tempo, the way a
slowed record sounds), chopped on a beat grid (stutters, backspins, drops, juggles), and pushed toward
the bass. Then compare it with the original and download WAV or MP3. Everything runs in your browser
with the Web Audio API. Nothing is uploaded, and there is no backend.

**Use it:** open `index.html` directly (works from `file://`) or serve the folder from any static host
such as GitHub Pages. The only network request it can ever make is the optional MP3 encoder (lamejs)
from jsDelivr, fetched the first time you click *Download MP3*. WAV export works fully offline.

Built as an educational tool for CSC35 (Dr. Chris Crawford, UA CS).

---

## What is chopped & screwed?

**Chopped and screwed** is a remix style from **Houston, Texas**, created by
**DJ Screw (Robert Earl Davis Jr.)** in the early 1990s. Screw made mixtapes that slowed records far
below their normal speed and manipulated the beat live on turntables. The result was heavy, syrupy and
hypnotic, and became the signature sound of Houston rap. Fans bought his tapes ("Screw tapes" or
"grey tapes") directly from him on the south side of the city. Local rappers freestyled over the
slowed beats on those tapes, and that circle became known as the **Screwed Up Click**.

Through the 1990s the tapes spread across the South largely by hand, outside the major-label system.
North Houston's **Swishahouse** (Michael "5000" Watts, OG Ron C) built its own chopped-and-slowed
mixtape scene. In the 2000s the style crossed into the mainstream, with "chopped & screwed" editions
of commercial albums. DJ Screw died in Houston in 2000. His influence runs through Southern hip-hop,
vaporwave, and today's "slowed + reverb" edits.

Facts above, verified against primary/secondary sources (22 Dec 2026):

- DJ Screw = **Robert Earl Davis Jr.**, born **20 July 1971** (Smithville, Texas; some sources say
  Bastrop), died **16 November 2000** in Houston, aged 29.
- His death was ruled **accidental** — the Harris County coroner reported a **codeine overdose with
  mixed drug intoxication**. He is credited with roughly **350 mixtapes**.
- He made the slowed tapes from the early 1990s on Houston's south side; the **Screwed Up Click
  (S.U.C.)** — the loose circle of rappers who freestyled over his beats — is named for him.
- **Screwed Up Records & Tapes**, the shop he ran, is at 3538 W. Fuqua St, Houston, TX 77045.
- **Swishahouse** (North Houston) was founded in **1997** by Michael “5000” Watts and OG Ron C, as the
  Northside answer to the Southside Screwed Up Click.
- The S.U.C. line-up was loose and is disputed; commonly named members include Fat Pat, Big Hawk,
  Lil' Keke, Big Moe, E.S.G., Z-Ro and Big Pokey.

### Glossary

| Term | Meaning |
|---|---|
| **Screwed** | Slowed down. The record (or tape) plays slower, so tempo *and pitch* both drop: voices get deep and the beat drags. It is not pitch-preserving time-stretch. |
| **Chopped** | Beat manipulation on top of the slowdown. Screw ran two copies of the same record and cut between them to repeat a word or phrase, skip ahead, or pull a line back. This app models it as stutters/repeats, backspins (rewinds), drop-outs/cuts and juggles (re-inserting a slice from elsewhere). |
| **Throwed** | Houston slang, roughly "out of it" or "on another level"; also means unconventional and stylish (as in "throwed in the game"). The app's eyebrow uses "slowed & throwed". |
| **Screw tape** | One of DJ Screw's mixtapes, often numbered and titled by chapter. |

---

## How the app emulates it

The pipeline runs entirely on the Web Audio API and renders in an `OfflineAudioContext`, so what you
hear is exactly what you download.

1. **Load:** `File.arrayBuffer()` → `AudioContext.decodeAudioData()` → `AudioBuffer`.
2. **Tempo:** an onset-energy envelope (100 Hz frames, log-energy rise with transient emphasis) is
   autocorrelated over up to 30 s of the track. A log-Gaussian prior near 110 BPM plus a 2×-lag harmonic
   term picks the beat period, and a half/double-time check rejects an octave with no energy on its odd
   beats. The result is then **refined against the drum hits**: the BPM is fine-tuned over ±4%, the
   phase snapped to the nearest strong onset, and period + phase least-squares fitted to the loudest
   hits (≈0.3 ms on the demo). If there is no clear pulse it falls back to a 70 BPM (screwed-tempo)
   eighth-note grid. A **Grid offset** slider nudges the grid by hand and the **BPM override** replaces
   the detected tempo; a tick ruler under the Original waveform shows where the grid sits.
3. **Screw:** every source node plays at `playbackRate = Screw` (0.50–1.00). By default the rate is
   chosen so the result lands near **74 BPM**: `clamp(74 / trackBpm, 0.50, 1.00)`, or **0.78** (≈ −22%,
   about −4.3 semitones) when the tempo is unknown. See *Where the defaults come from* below. There
   is no pitch correction, which is the authentic part.
4. **Chop:** the track is cut into **bars**, grouped into 4- or 8-bar **phrases**. Each phrase picks one
   or two **gestures once** (seeded) and repeats them on the same strong beat, so the chopping lands as
   a deliberate pattern rather than a coin flip every beat. Every gesture ends on a beat boundary and
   adds an even number of beats (a half-bar or a whole bar), so the kick/snare never swap and the
   downbeat phase never drifts. Nothing is chopped in the first bar, and the first phrase only chops in
   its second half. Each gesture's construction is in the controls table below.
5. **Bass:** a low-shelf `BiquadFilter` at 110 Hz, then a `DynamicsCompressor`. A final
   peak-normalise step keeps exports from clipping.
6. **Texture (optional):** a seeded, looped crackle buffer (hiss plus decaying pops, high-passed) and
   two LFOs on every source's `playbackRate`: wow (0.55 Hz, ±0.6%) and flutter (6.3 Hz, ±0.12%).
7. **Render:** the whole schedule runs through an `OfflineAudioContext` at the source sample rate.
   Each segment gets 4 ms fades that overlap the next segment, giving a click-free crossfade.
8. **Export:** a hand-written 16-bit PCM WAV encoder (mono or stereo, matching the source). MP3 uses
   lamejs (`Mp3Encoder(2, sampleRate, 128)`), lazy-loaded from jsDelivr.

**Determinism:** the same file, seed and settings always produce a bit-identical render. Every random
choice (chop placement and type, crackle) comes from `mulberry32` seeded by an FNV-1a hash of the seed
text. *New variation* only picks a new seed string.

## Controls reference

| Control | Range / default | Technique |
|---|---|---|
| **Screw** | 0.50–1.00×, default **targets ≈74 BPM out** | Default = `clamp(74 / trackBpm, 0.50, 1.00)` (92 BPM demo → 0.80, 100 BPM → 0.74), or **0.78** if no tempo is found. It is set on track load (and when you type a track BPM) **only until you move the slider**; after that your value sticks across new tracks, *Screw it* and *New variation*. `AudioBufferSourceNode.playbackRate`; tempo and pitch drop together. Readout shows rate · resulting BPM · % · semitones · tier: barely touched (≥0.95) → leaning (≥0.87) → slowed (≥0.82) → screwed (≥0.72, where the measured tape sits) → throwed · past the tape (<0.72, heavier than any track measured). |
| **Track BPM override** | blank = auto, 30–250 | Replaces the detected tempo. The chop grid is the eighth note at *track BPM × Screw*. Try half or double if the chops feel off. |
| **Chop intensity** | 0–100, default **55** | How many phrases chop, and how many bars apart their gestures land. 0 = straight screw, no chops. |
| **Repeat (R)** | on | Runs a 2-beat slice back **twice, back to back** (the tape double-back): either beats 1–2 three times in a row then beats 3–4, or the previous 2 beats twice then the bar. Adds exactly one bar, so the backbeat stays put. |
| **Cut (C)** | on | Cuts forward a whole bar (skips it), or drops out from the "&" of 3 and re-enters on the next downbeat. |
| **Backspin (B)** | on | Rewinds one beat in reverse (accelerating 0.8×→3.2×), catches on the beat, then lets that beat ride back in forward. |
| **Juggle (J)** | on | Swaps in beats 3–4 (or a whole bar) taken 2 or 4 bars earlier or later, then carries on. |
| **Stutter (S)** | on | Used sparingly: 3 or 5 eighth-note hits on the downbeat. |
| **Bass** | 0 to +12 dB, default **+4** | Low-shelf at 110 Hz. |
| **Tape texture** | off | Vinyl crackle plus wow and flutter. |
| **Seed** | default `713` | Drives every random decision. *New variation* reseeds and re-renders. |
| **Screw it** | — | Renders offline. Settings changes are only heard after a render. |
| **Play / waveform click** | — | Plays the original or the result. Click a waveform to play from that point. Esc stops. |
| **Download WAV / MP3** | — | `<name>-screwed.wav` / `<name>-screwed.mp3`. |

### Where the defaults come from

The Screw default comes from measurement, not folklore. [`screw-study.md`](screw-study.md) runs
this repo's `analyze_beat.py` over a 1997 DJ Screw tape (*Chapter 001*, Internet Archive fan upload,
analysed only and not redistributed):

- Screwed tracks sit at **≈70–78 BPM**, and the tempo holds steady from window to window (±0.1 BPM).
- Where the original song's tempo is known, the playback rate is **≈0.78–0.79×** (UGK *Good Stuff*
  97 → 76.7 BPM; LL Cool J *Loungin* 100 → 78.2 BPM). That is about **−4 semitones**, gentler than the
  often-quoted "60–70 BPM / half speed". The old default of 0.65 was heavier than anything on the tape.
- Screw slowed things down in **two stages**: the two-turntable mix went to cassette, then the master
  was slowed again on a four-track. The optional tape texture (wow/flutter) nods to that second pass.
- **"Two copies, one just behind the other"**, with crossfader cuts between them, is a playhead jump.
  Cutting to the late copy repeats a beat and cutting to the early one skips a beat. Those are the
  app's **repeat** (run back twice in a row, as on the tapes) and **cut** gestures. The chops are placed at phrase level, not on every beat.

Caveat: this is one tape and five tracks. Screw's tempo habits may have changed over ~350 tapes.

The original waveform is drawn on the same time scale as the result, so you can see how much longer
the screwed version runs. Chop markers (S/B/D/J) sit on top of the result waveform.

---

## Dev

```
index.template.html   editable page; pulls in src/ via <!--INLINE:path--> placeholders
src/styles.css        styles
src/engine.js         audio engine (PRNG, tempo, schedule, render, WAV, demo beat); no DOM access
src/app.js            UI wiring
build_inline.py       stdlib-only inliner → index.html
index.html            GENERATED single-file app (commit it; it is what you deploy)
```

Edit the template or anything in `src/`, then run:

```
python3 build_inline.py
```

This writes `index.html` with every local placeholder replaced by an inline `<style>`/`<script>`.
Remote URLs, and remote `<script src>`/`<link href>` tags, are left untouched. The output is
deterministic: the same inputs give a byte-identical `index.html`. The only dependency is the Python 3
standard library. The build fails loudly if a placeholder file is missing or if any placeholder is
left unresolved.

`engine.js` exports `Engine` under CommonJS when `module` exists, so its pure functions can be
smoke-tested in Node without a browser.

## Browser support & limitations

- Targets current Chromium, Safari and Firefox (Web Audio + `OfflineAudioContext`). Tested only in
  headless Chromium. Safari and Firefox are `TO VERIFY`.
- The render progress percentage appears only where `OfflineAudioContext.suspend()` is supported
  (Chromium). Elsewhere you get a spinner.
- Long files take longer to render and use a lot of memory, because the whole decoded track and the
  (longer) result are held as 32-bit float buffers. WAV export of a long result can be hundreds of MB.
- MP3 export needs the lamejs CDN script. If it can't load (offline, blocked), the MP3 button is
  disabled with "MP3 encoder unavailable — WAV still works". lamejs supports standard MP3 sample
  rates (32/44.1/48 kHz); other rates may fail to encode.
- The tempo estimator is deliberately small. It can land on half or double time, or miss on
  rubato or beatless material. Use the BPM override.
- The page uses no webfonts (offline-first). The condensed wordmark uses the best condensed face the
  device already has (e.g. Roboto Condensed, Avenir Next Condensed, Impact).
- A Content-Security-Policy `<meta>` blocks all network access except scripts from
  `cdn.jsdelivr.net`.
- Screw only what you have the right to. This is a study tool, not a distribution service.
