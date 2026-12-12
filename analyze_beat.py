#!/usr/bin/env python3
"""Measure how ON-BEAT an audio file is: estimate tempo, then report how well the
strong onsets align to the best grid (mean/std ms off). Usage: analyze_beat.py FILE.wav"""
import sys, wave
import numpy as np

fn = sys.argv[1]
FORCE = None
if '--bpm' in sys.argv:
    FORCE = float(sys.argv[sys.argv.index('--bpm') + 1])
w = wave.open(fn)
sr = w.getframerate(); ch = w.getnchannels(); n = w.getnframes()
raw = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768.0
x = raw.reshape(-1, ch).mean(axis=1) if ch > 1 else raw

# --- onset strength = spectral flux ---
N = 1024; H = 256
frames = 1 + (len(x) - N) // H
win = np.hanning(N).astype(np.float32)
S = np.empty((frames, N // 2 + 1), dtype=np.float32)
for i in range(frames):
    S[i] = np.abs(np.fft.rfft(x[i * H:i * H + N] * win))
flux = np.diff(S, axis=0)
flux = np.maximum(flux, 0).sum(axis=1)
flux = flux - flux.mean()
flux = np.maximum(flux, 0)
fps = sr / H

# --- tempo: best (period, phase) maximizing onset energy on the grid, with a log-tempo prior
# (the prior is what stops the half/double-time octave from winning) ---
def prior(bpm):
    octs = np.log2(bpm / 105.0)
    return np.exp(-0.5 * (octs / 1.1) ** 2)

best = (-1e18, None, None)
for bpm in np.arange(60, 200, 0.05):
    P = 60.0 / bpm * fps
    if P < 4 or P > len(flux) / 4:
        continue
    steps = int(round(P))
    for ph in range(steps):
        idx = np.arange(ph, len(flux) - 1, P)
        idx = np.round(idx).astype(int)
        idx = idx[(idx >= 0) & (idx < len(flux))]
        s = (flux[idx].sum() / max(1, len(idx))) * prior(bpm)
        if s > best[0]:
            best = (s, bpm, ph / fps)
score, bpm, phase = best
if FORCE:
    bpm = FORCE
    # best phase for the forced tempo, plus a contrast metric (grid energy vs phase average)
    P = 60.0 / bpm * fps
    energies = []
    for ph in range(int(round(P))):
        idx = np.round(np.arange(ph, len(flux) - 1, P)).astype(int)
        idx = idx[(idx >= 0) & (idx < len(flux))]
        energies.append(flux[idx].sum() / max(1, len(idx)))
    energies = np.array(energies)
    phase = (int(energies.argmax()) / fps)
    contrast = energies.max() / (energies.mean() or 1e-9)
    print(f'  [forced {bpm:.1f} BPM] grid contrast = {contrast:.2f}x  (1.0 = no alignment)')
P = 60.0 / bpm * fps

# --- residual of detected onsets to the grid ---
thr = flux.mean() + 1.0 * flux.std()
peaks = [i for i in range(1, len(flux) - 1) if flux[i] > thr and flux[i] >= flux[i-1] and flux[i] >= flux[i+1]]
devs = []
for p in peaks:
    off = ((p / fps - phase) % (60.0 / bpm))
    off = min(off, 60.0 / bpm - off) * 1000.0
    devs.append((off, flux[p]))
devs.sort()
d = np.array([a for a, _ in devs]) if devs else np.array([0.0])
print(f'{fn}')
print(f'  est tempo  : {bpm:.1f} BPM   (beat = {60000/bpm:.1f} ms)   phase = {phase*1000:.1f} ms')
print(f'  onsets     : {len(peaks)} above threshold')
print(f'  |offset|   : mean {d.mean():.1f} ms, median {np.median(d):.1f} ms, p90 {np.percentile(d,90):.1f} ms, max {d.max():.1f} ms')
print(f'  within 25ms: {100*(d<25).mean():.0f}%   within 50ms: {100*(d<50).mean():.0f}%')
# grid-lock quality: fraction of onset energy landing within +-30ms of a grid point
g = 30.0/1000.0
on = sum(f for a, f in devs if a < 30)
tot = sum(f for _, f in devs) or 1
print(f'  onset energy within 30ms of grid: {100*on/tot:.0f}%')
