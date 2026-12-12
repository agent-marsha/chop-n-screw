#!/usr/bin/env python3
"""Synthesize a simple drum loop (kick/snare/hat/bass) to test the tempo detector + chop grid.
Writes a 16-bit WAV. Usage: make_test_track.py OUT.wav [BPM] [SECONDS]"""
import sys, struct, math, random

out = sys.argv[1] if len(sys.argv) > 1 else '/tmp/beat.wav'
bpm = float(sys.argv[2]) if len(sys.argv) > 2 else 90.0
secs = float(sys.argv[3]) if len(sys.argv) > 3 else 24.0
sr = 44100
n = int(sr * secs)
L = [0.0] * n; R = [0.0] * n
beat = 60.0 / bpm
rng = random.Random(7)

def add(t, dur, fn, gl=1.0, gr=1.0):
    s = int(t * sr); m = int(dur * sr)
    for i in range(m):
        if 0 <= s + i < n:
            v = fn(i / sr)
            L[s + i] += v * gl; R[s + i] += v * gr

def kick(x):
    return math.sin(2*math.pi*(48*x + 90*(1-math.exp(-32*x))/32)) * math.exp(-7*x) * 0.95

def snare(x):
    return (rng.random()*2-1)*0.42*math.exp(-16*x) + math.sin(2*math.pi*190*x)*0.28*math.exp(-22*x)

_prev = [0.0]
def hat(x):
    v = rng.random()*2-1; hp = v - _prev[0]; _prev[0] = v
    return hp * 0.10 * math.exp(-60*x)

# 4-bar loop; root notes so there's a chord/bass movement
roots = [55.0, 55.0, 49.0, 41.2]
bars = int(secs / (4*beat))
for b in range(bars + 1):
    t0 = b * 4 * beat
    root = roots[b % 4]
    for k in (0, 2):            # kick on 1 and 3
        add(t0 + k*beat, beat, kick, 1.0, 1.0)
    for k in (1, 3):            # snare on 2 and 4
        add(t0 + k*beat, 0.3, snare, 0.9, 1.0)
    for h in range(8):          # hats on eighths
        add(t0 + h*beat/2, 0.07, hat, 0.6, 1.0)
    for k in (0, 1.5, 2.5):     # bass
        add(t0 + k*beat, beat*0.85,
            (lambda f: (lambda x: (math.sin(2*math.pi*f*x) + 0.3*math.sin(2*math.pi*2*f*x))
                        * 0.34 * min(1, x*180) * math.exp(-2.2*x)))(root), 1.0, 1.0)

peak = max(max(abs(v) for v in L), max(abs(v) for v in R)) or 1.0
g = 0.89 / peak
data = bytearray()
for i in range(n):
    for ch in (L, R):
        v = max(-1.0, min(1.0, ch[i]*g))
        data += struct.pack('<h', int(v*32767))
with open(out, 'wb') as f:
    dl = len(data)
    f.write(b'RIFF' + struct.pack('<I', 36+dl) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 2, sr, sr*4, 4, 16) + b'data' + struct.pack('<I', dl) + bytes(data))
print('wrote', out, secs, 's @', bpm, 'BPM')
