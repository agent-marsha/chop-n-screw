/* Chop & Screw — audio engine.
 * Pure functions + Web Audio rendering. No DOM access in this file, so the
 * deterministic parts (PRNG, tempo, schedule, WAV) can be smoke-tested in Node.
 */
var Engine = (function () {
  'use strict';

  // ---------------------------------------------------------------- PRNG
  // FNV-1a string hash -> 32-bit seed, then mulberry32. Every random chop
  // decision flows from one of these, so seed + settings => identical output.
  function hashSeed(str) {
    var h = 2166136261 >>> 0;
    str = String(str);
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeRng(seed) {
    var r = mulberry32(hashSeed(seed));
    return {
      next: r,
      int: function (lo, hi) { return lo + Math.floor(r() * (hi - lo + 1)); },
      pick: function (arr) { return arr[Math.floor(r() * arr.length)]; },
      chance: function (p) { return r() < p; }
    };
  }

  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }

  // ---------------------------------------------------------------- tempo
  // Onset-energy envelope at ~100 Hz: log energy (with a first-difference
  // term to emphasise transients), half-wave rectified frame-to-frame rise,
  // minus a local mean.
  function onsetEnvelope(channels, sr, startSec, lenSec) {
    var hop = Math.max(1, Math.round(sr / 100));
    var s0 = Math.floor(startSec * sr);
    var n = Math.min(Math.floor(lenSec * sr), channels[0].length - s0);
    var frames = Math.max(0, Math.floor(n / hop));
    var nc = channels.length;
    var en = new Float32Array(frames);
    var total = 0;
    for (var f = 0; f < frames; f++) {
      var a = s0 + f * hop, b = a + hop, acc = 0;
      for (var c = 0; c < nc; c++) {
        var d = channels[c], prev = a > 0 ? d[a - 1] : 0;
        for (var i = a; i < b; i++) {
          var x = d[i], hp = x - prev;
          prev = x;
          acc += x * x + 4 * hp * hp;
        }
      }
      acc /= hop * nc;
      total += acc;
      en[f] = Math.log(1e-10 + acc);
    }
    var on = new Float32Array(frames);
    for (f = 1; f < frames; f++) on[f] = Math.max(0, en[f] - en[f - 1]);
    // subtract local mean (±0.25 s) so sustained material doesn't dominate
    var w = 25, pre = new Float64Array(frames + 1), env = new Float32Array(frames);
    for (f = 0; f < frames; f++) pre[f + 1] = pre[f] + on[f];
    for (f = 0; f < frames; f++) {
      var lo = Math.max(0, f - w), hi = Math.min(frames, f + w + 1);
      env[f] = Math.max(0, on[f] - (pre[hi] - pre[lo]) / (hi - lo));
    }
    return { env: env, fr: sr / hop, start: s0 / sr, meanEnergy: frames ? total / frames : 0 };
  }

  // Phase (seconds from track start to the first beat) for a given BPM:
  // slide a comb over the envelope and keep the offset with the most energy.
  function beatPhase(E, bpm) {
    var o = E.env, N = o.length, P = 60 * E.fr / bpm;
    if (!N || !(P > 1)) return 0;
    var steps = Math.max(1, Math.floor(P)), best = -1, bestPhi = 0;
    for (var phi = 0; phi < steps; phi++) {
      var s = 0;
      for (var k = phi; k < N - 1; k += P) {
        var r = Math.round(k);
        s += o[r] + 0.5 * ((r > 0 ? o[r - 1] : 0) + o[r + 1]);
      }
      if (s > best) { best = s; bestPhi = phi; }
    }
    var beatSec = 60 / bpm;
    var t = E.start + bestPhi / E.fr;
    return ((t % beatSec) + beatSec) % beatSec;
  }

  // Fine onset function at ~1 kHz (1 ms hop). Used to place individual drum
  // hits with millisecond precision once the coarse grid is known.
  function fineOnsets(channels, sr) {
    var hop = Math.max(1, Math.round(sr / 1000));
    var n = channels[0].length, frames = Math.floor(n / hop), nc = channels.length;
    var L = new Float32Array(frames), A = new Float32Array(frames);
    for (var f = 0; f < frames; f++) {
      var a = f * hop, b = a + hop, acc = 0;
      for (var c = 0; c < nc; c++) {
        var d = channels[c], prev = a > 0 ? d[a - 1] : 0;
        for (var i = a; i < b; i++) { var x = d[i], hp = x - prev; prev = x; acc += x * x + 4 * hp * hp; }
      }
      L[f] = Math.log(1e-10 + acc / (hop * nc));
      A[f] = Math.sqrt(acc / (hop * nc));
    }
    // rise over a 3 ms span (robust to a hit straddling a frame edge)
    var rise = new Float32Array(frames), step = new Float32Array(frames);
    for (f = 1; f < frames; f++) step[f] = Math.max(0, L[f] - L[f - 1]);
    for (f = 3; f < frames; f++) rise[f] = Math.max(0, L[f] - L[f - 3]);
    // Amplitude flux: how LOUD each hit is. The log rise above times a hit
    // precisely but rates a quiet hi-hat almost like a kick, so grid choice
    // (tempo, octave, phase) is scored on amplitude instead.
    var flux = new Float32Array(frames);
    for (f = 3; f < frames; f++) flux[f] = Math.max(0, A[f] - A[f - 3]);
    var cf = 10, cn = Math.floor(frames / cf), cenv = new Float32Array(cn);
    for (var q = 0; q < cn; q++) {
      var m = 0;
      for (var u = q * cf; u < q * cf + cf; u++) if (flux[u] > m) m = flux[u];
      cenv[q] = m;
    }
    return { rise: rise, step: step, flux: flux, fr: sr / hop, lin: { env: cenv, fr: sr / hop / cf } };
  }

  function envAt(o, x) {
    var i = Math.floor(x);
    if (i < 0 || i + 1 >= o.length) return 0;
    var f = x - i;
    return o[i] * (1 - f) + o[i + 1] * f;
  }
  // Mean onset energy landing on a comb of period P frames at offset phi.
  function combScore(o, P, phi) {
    var s = 0, n = 0;
    for (var x = phi; x < o.length - 1; x += P) {
      s += envAt(o, x) + 0.5 * (envAt(o, x - 1) + envAt(o, x + 1));
      n++;
    }
    return n ? s / n : 0;
  }
  function bestComb(o, P, stepFrames) {
    var best = -1, bp = 0;
    for (var phi = 0; phi < P; phi += stepFrames) {
      var s = combScore(o, P, phi);
      if (s > best) { best = s; bp = phi; }
    }
    return { phi: bp, score: best };
  }
  // Energy on the comb's off-beats (half a period later) relative to its on-beats.
  function oddEvenRatio(o, P) {
    var b = bestComb(o, P, 0.5);
    return b.score > 0 ? combScore(o, P, (b.phi + P / 2) % P) / b.score : 0;
  }

  // On-beat minus off-beat (half-period) energy for the best phase: a grid
  // that is the real pulse has loud hits on its beats and quieter ones between.
  function contrast(o, P) {
    var b = bestComb(o, P, 0.5);
    return b.score - combScore(o, P, (b.phi + P / 2) % P);
  }

  /* Least-squares beat fit. For every predicted beat a + k·P, find the
   * strongest fine onset within ±w, keep the strongest ~60%, and fit
   * t_k = a + k·P (or only a, when the period is fixed by the user).
   * Two passes; the second drops outliers. All times in seconds. */
  function lsFit(fine, dur, P, a, wFrac, fixP) {
    var fr = fine.fr, rise = fine.flux, stp = fine.step, n = rise.length, w = wFrac * P;
    var pts = [];
    var k0 = Math.ceil((0.02 - a) / P), k1 = Math.floor((dur - 0.02 - a) / P);
    for (var k = k0; k <= k1; k++) {
      var t = a + k * P, lo = Math.max(4, Math.round((t - w) * fr)), hi = Math.min(n - 1, Math.round((t + w) * fr));
      var bi = -1, bv = 0;
      for (var i = lo; i <= hi; i++) if (rise[i] > bv) { bv = rise[i]; bi = i; }
      if (bi < 0) continue;
      // onset time = log-step-weighted centroid of the frame-to-frame jumps inside the 3 ms rise
      var cs = 0, cw = 0;
      for (var j = bi - 2; j <= bi; j++) { cs += stp[j] * j; cw += stp[j]; }
      pts.push({ k: k, t: (cw > 0 ? cs / cw : bi) / fr, s: bv });
    }
    if (pts.length < 4) return null;
    var sorted = pts.map(function (p) { return p.s; }).sort(function (x, y) { return x - y; });
    var thr = sorted[Math.floor(sorted.length * 0.4)];
    pts = pts.filter(function (p) { return p.s >= thr; });
    var fit = null;
    for (var pass = 0; pass < 2; pass++) {
      var W = 0, mk = 0, mt = 0;
      pts.forEach(function (p) { W += p.s; mk += p.s * p.k; mt += p.s * p.t; });
      if (!(W > 0)) return fit;
      mk /= W; mt /= W;
      var PP = P;
      if (!fixP) {
        var num = 0, den = 0;
        pts.forEach(function (p) { num += p.s * (p.k - mk) * (p.t - mt); den += p.s * (p.k - mk) * (p.k - mk); });
        if (den > 0) PP = num / den;
      }
      var aa = mt - PP * mk, ss = 0;
      pts.forEach(function (p) { var e = p.t - (aa + PP * p.k); ss += p.s * e * e; });
      var rms = Math.sqrt(ss / W);
      fit = { a: aa, P: PP, rmsMs: rms * 1000, n: pts.length };
      var cut = Math.max(0.012, 2.5 * rms);
      var kept = pts.filter(function (p) { return Math.abs(p.t - (aa + PP * p.k)) <= cut; });
      if (kept.length < 4 || kept.length === pts.length) break;
      pts = kept;
    }
    return fit;
  }

  /* Refine (bpm, phase) against the onsets of the whole track:
   * 1. fine-tune the period over ±4% by maximising comb energy on the grid
   *    (skipped when the BPM is fixed by the user),
   * 2. snap the phase to the strongest comb offset (within ±½ beat),
   * 3. least-squares fit period + phase to the strongest individual hits. */
  function refineGrid(T, bpm, fixBpm) {
    var o = T.fine.lin.env, fr = T.fine.lin.fr, P = 60 * fr / bpm;
    var best = bestComb(o, P, 0.5), bestP = P;
    if (!fixBpm) {
      for (var b = bpm * 0.96; b <= bpm * 1.04; b += 0.05) {
        var Pc = 60 * fr / b, c = bestComb(o, Pc, 0.5);
        if (c.score > best.score) { best = c; bestP = Pc; }
      }
    }
    var Ps = bestP / fr, a = best.phi / fr;
    var f1 = lsFit(T.fine, T.duration, Ps, a, 0.2, fixBpm);
    if (f1 && Math.abs(f1.P / Ps - 1) < 0.02) { Ps = f1.P; a = f1.a; }
    var f2 = lsFit(T.fine, T.duration, Ps, a, 0.08, fixBpm);
    if (f2 && Math.abs(f2.P / Ps - 1) < 0.01) { Ps = f2.P; a = f2.a; } else f2 = f1;
    var outBpm = fixBpm ? bpm : Math.round(6000 / Ps) / 100;
    var Pq = 60 / outBpm;
    // re-anchor the phase for the (rounded) period so there is no drift
    if (!fixBpm && f2) {
      var fq = lsFit(T.fine, T.duration, Pq, a, 0.08, true);
      if (fq) { a = fq.a; f2 = fq; }
    }
    var ph = ((a % Pq) + Pq) % Pq;
    if (Pq - ph < 0.003) ph -= Pq; // a hit a hair before t=0: report it as a tiny negative phase
    return { bpm: outBpm, phase: ph, residualMs: f2 ? f2.rmsMs : null, hits: f2 ? f2.n : 0 };
  }

  // Phase/residual for a user-entered BPM (keeps the BPM exactly).
  function gridFor(T, bpm) {
    if (!T || !T.fine) return { bpm: bpm, phase: 0, residualMs: null };
    return refineGrid(T, bpm, true);
  }

  // Autocorrelation tempo estimate, then refinement against the onsets.
  // Returns { bpm: number|null, confidence, phase, residualMs, env, fine }.
  function estimateTempo(channels, sr, opts) {
    opts = opts || {};
    var dur = channels[0].length / sr;
    var fail = function (reason, E) { return { bpm: null, confidence: 0, phase: 0, reason: reason, env: E || null, fine: null, duration: dur }; };
    if (dur < 6) return fail('track too short');
    var lenSec = Math.min(opts.window || 30, dur);
    var startSec = Math.max(0, Math.min(dur * 0.15, dur - lenSec));
    var E = onsetEnvelope(channels, sr, startSec, lenSec);
    if (E.meanEnergy < 1e-8) return fail('near-silent', E);
    var o = E.env, N = o.length, fr = E.fr;
    var mean = 0, i;
    for (i = 0; i < N; i++) mean += o[i];
    mean /= N;
    var z = new Float32Array(N);
    for (i = 0; i < N; i++) z[i] = o[i] - mean;

    var minBpm = opts.minBpm || 55, maxBpm = opts.maxBpm || 190;
    var lagMin = Math.max(2, Math.floor(60 * fr / maxBpm));
    var lagMax = Math.min(Math.ceil(60 * fr / minBpm), Math.floor(N / 2));
    if (lagMax <= lagMin + 2) return fail('window too short', E);
    var acLen = Math.min(2 * lagMax + 2, N - 1);
    var ac = new Float64Array(acLen + 1);
    for (var L = 0; L <= acLen; L++) {
      var s = 0;
      for (i = 0; i + L < N; i++) s += z[i] * z[i + L];
      ac[L] = s / (N - L);
    }
    if (!(ac[0] > 0)) return fail('flat envelope', E);

    var bestL = -1, bestScore = -Infinity;
    for (L = lagMin; L <= lagMax; L++) {
      var bpm = 60 * fr / L;
      var oct = Math.log(bpm / 110) / Math.LN2;
      var prior = Math.exp(-0.5 * (oct / 0.9) * (oct / 0.9));
      var harm = 2 * L <= acLen ? ac[2 * L] : 0;
      var score = (ac[L] + 0.5 * harm) * prior;
      if (score > bestScore) { bestScore = score; bestL = L; }
    }
    var a0 = ac[bestL - 1], a1 = ac[bestL], a2 = ac[bestL + 1];
    var den = a0 - 2 * a1 + a2, delta = den !== 0 ? 0.5 * (a0 - a2) / den : 0;
    if (!isFinite(delta) || Math.abs(delta) > 1) delta = 0;
    var lag = bestL + delta;
    var confidence = a1 / ac[0];
    if (!(confidence >= (opts.minConfidence || 0.1))) return fail('no clear pulse', E);

    // Whole-track envelopes for the refinement (same 100 Hz hop as E).
    var Ef = onsetEnvelope(channels, sr, 0, dur);
    var T = { env: Ef, fine: fineOnsets(channels, sr), duration: dur };
    var bpm0 = 60 * fr / lag, octave = 'kept';
    // Octave / metre robustness, scored on loudness (amplitude flux).
    // 1. Between the estimate and its half-time reading, keep the one whose
    //    beats stand out most from its off-beats (mild prior around 100 BPM).
    //    Never double here: busy eighth-note hats would always win that.
    // 2. Reject a faster reading whose odd beats carry (almost) no energy:
    //    that is the slow pulse counted twice.
    var lo = T.fine.lin.env, lfr = T.fine.lin.fr;
    var rel = [[1, 'kept'], [0.5, 'halved']];
    var bestC = -Infinity, pick = 1;
    rel.forEach(function (rr) {
      var bc = bpm0 * rr[0];
      if (bc < minBpm || bc > maxBpm) return;
      var oc = Math.log(bc / 100) / Math.LN2;
      var cs = contrast(lo, 60 * lfr / bc) * Math.exp(-0.5 * (oc / 1.2) * (oc / 1.2)) * (rr[0] === 1 ? 1.05 : 1);
      if (cs > bestC) { bestC = cs; pick = rr[0]; octave = rr[1]; }
    });
    bpm0 *= pick;
    if (bpm0 / 2 >= minBpm && oddEvenRatio(lo, 2 * 60 * lfr / bpm0) < 0.35) { bpm0 /= 2; octave += '+halved'; }

    var g = refineGrid(T, bpm0, false);
    return { bpm: g.bpm, confidence: confidence, phase: g.phase, residualMs: g.residualMs, hits: g.hits,
      octave: octave, rawBpm: Math.round(600 * fr / lag) / 10, reason: null, env: Ef, fine: T.fine, duration: dur };
  }

  // ---------------------------------------------------------------- chops
  /* Phrase-based motif model.
   * The track is walked in bars (4 beats) grouped into phrases of 4 or 8
   * bars. Each phrase picks ONE motif (a main gesture plus an optional
   * turnaround for the phrase's last bar) and places it on the same strong
   * position of every "answer" bar, so the chop repeats like a pattern
   * instead of firing at random. Gestures (source beats, B = 1 beat):
   *   repeat   run the last 2 beats back twice,
   *            back to back (tape double-back)           +4 beats
   *   backspin reverse 1 beat (½ beat, accelerating),
   *            ½ beat catch, then that beat forward        +2 beats
   *   cut      hard-cut forward 1 bar, or drop out from
   *            the & of 3 and resume on the next downbeat  ±0
   *   juggle   swap in the same bar (or its 2nd half) from
   *            2 or 4 bars earlier/later                   ±0
   *   stutter  3 or 5 eighth-note hits on a downbeat,
   *            eighth rest, resume on the beat              ±0
   * Every gesture adds a whole number of BAR HALVES (0, 2 or 4 beats), so the
   * kick/snare backbeat never flips and the source never drifts off-grid.
   */
  var CHOP_TYPES = ['repeat', 'backspin', 'cut', 'juggle', 'stutter'];
  var MAIN_W = { repeat: 39, cut: 25, backspin: 18, juggle: 18 };
  var TURN_W = { repeat: 22, cut: 24, backspin: 30, juggle: 6, stutter: 26 };
  var ALIASES = { dropout: 'cut' };
  var REPEAT_N = 2;   // run-backs of the 2-beat slice per repeat gesture, back to back (adds 2*N beats)

  // A gesture is on unless explicitly switched off (legacy keys map across).
  function enabledTypes(t) {
    return CHOP_TYPES.filter(function (k) {
      if (!t) return true;
      if (Object.prototype.hasOwnProperty.call(t, k)) return !!t[k];
      for (var al in ALIASES) if (ALIASES[al] === k && Object.prototype.hasOwnProperty.call(t, al)) return !!t[al];
      return true;
    });
  }

  /* o = { duration, rate, srcBpm, phase, intensity (0..100), types{}, seed }
   * seg.src/seg.len in SOURCE seconds; seg.out/seg.outLen in OUTPUT seconds.
   * Every segment's output length is a whole number of eighths. */
  function buildSchedule(o) {
    var dur = o.duration, r = o.rate;
    var B = 60 / o.srcBpm, e = B / 2, bar = 4 * B;
    var rng = makeRng(o.seed);
    var segs = [], events = [], out = 0;
    var types = enabledTypes(o.types);
    var d = clamp(+o.intensity || 0, 0, 100) / 100;
    var on = d > 0 && types.length > 0;
    var g0 = (((+o.phase || 0) % B) + B) % B;
    if (g0 < 0.002 || B - g0 < 0.002) g0 = 0;

    function push(seg) { seg.out = out; segs.push(seg); out += seg.outLen; return seg; }
    function play(src, len, kind, extra) {
      kind = kind || 'play';
      src = Math.max(0, src);
      len = Math.min(len, dur - src);
      if (!(len > 1e-4)) return null;
      extra = extra || {};
      var from = extra.rateFrom || 1, to = extra.rateTo || 1;
      var outLen = len / (r * (from + to) / 2);
      var last = segs[segs.length - 1];
      if (kind === 'play' && last && last.kind === 'play' && Math.abs(last.src + last.len - src) < 1e-6) {
        last.len += len; last.outLen += outLen; out += outLen;
        return last;
      }
      return push({ kind: kind, src: src, len: len, outLen: outLen,
        reverse: !!extra.reverse, rateFrom: from, rateTo: to, gain: extra.gain || 1 });
    }
    function gap(outLen) { push({ kind: 'gap', src: 0, len: 0, outLen: outLen, reverse: false, rateFrom: 1, rateTo: 1, gain: 0 }); }

    function pickW(pool, W) {
      var tot = 0, i;
      for (i = 0; i < pool.length; i++) tot += W[pool[i]] || 0;
      if (!(tot > 0)) return pool[0];
      var x = rng.next() * tot;
      for (i = 0; i < pool.length; i++) { x -= W[pool[i]] || 0; if (x < 0) return pool[i]; }
      return pool[pool.length - 1];
    }

    var nb = Math.max(0, Math.floor((dur - g0) / bar + 1e-9));
    var gridEnd = g0 + nb * bar;
    var phraseBars = d >= 0.5 ? 4 : 8;
    var every = d < 0.3 ? 4 : (d < 0.7 ? 2 : 1);

    // A gesture's shape is chosen once per motif, then repeated verbatim.
    function gesture(kind) {
      switch (kind) {
        case 'repeat': return rng.chance(0.6) ? { kind: kind, pos: 2, detail: 'run back beats 1–2 ×2' }
                                              : { kind: kind, pos: 0, detail: 'run back beats 3–4 ×2' };
        case 'backspin': return rng.chance(0.5) ? { kind: kind, pos: 0, detail: 'rewind beat 4' }
                                                : { kind: kind, pos: 2, detail: 'rewind beat 2' };
        case 'cut': return rng.chance(0.5) ? { kind: kind, pos: 0, bar: true, detail: 'cut +1 bar' }
                                           : { kind: kind, pos: 2.5, bar: false, detail: 'drop from & of 3' };
        case 'juggle': {
          var half = rng.chance(0.5), k = rng.chance(0.5) ? 4 : 2;
          return { kind: kind, pos: half ? 2 : 0, half: half, k: k, detail: (half ? 'beats 3–4 ' : 'bar ') + '∓' + k + ' bars' };
        }
        default: {
          var n = rng.chance(0.65) ? 3 : 5;
          return { kind: 'stutter', pos: 0, n: n, detail: n + '× 1/8 on the one' };
        }
      }
    }

    var plan = [], motifs = [];
    for (var i0 = 0; i0 < nb; i0++) plan.push(null);
    if (on) {
      var mainPool = types.filter(function (k) { return k !== 'stutter'; });
      if (!mainPool.length) mainPool = types;
      for (var p0 = 0, pi = 0; p0 < nb; p0 += phraseBars, pi++) {
        var active = pi === 0 || rng.chance(Math.min(1, 0.45 + d));
        var main = gesture(pickW(mainPool, MAIN_W));
        var pool2 = types.filter(function (k) { return k !== main.kind; });
        var turn = pool2.length && rng.chance(0.2 + 0.5 * d) ? gesture(pickW(pool2, TURN_W)) : null;
        motifs.push({ phrase: pi, startBar: p0, bars: phraseBars, active: active, main: main.kind + ' (' + main.detail + ')',
          turn: turn ? turn.kind + ' (' + turn.detail + ')' : null });
        if (!active) continue;
        for (var j = 0; j < phraseBars && p0 + j < nb; j++) {
          var bi = p0 + j;
          if (bi === 0) continue;                          // never in the first bar
          if ((j + 1) % every) continue;                   // answer bars only
          if (pi === 0 && j < phraseBars / 2) continue;    // warm-up: first phrase starts late
          plan[bi] = (j === phraseBars - 1 && turn) ? turn : main;
        }
      }
    }

    function mark(g, srcAt, b) {
      events.push({ t: out, kind: g.kind, detail: g.detail, src: srcAt, bar: b, pos: g.pos });
    }

    // Emit one bar with gesture g. Returns bars consumed (0 = not possible here).
    function emit(g, b, s) {
      switch (g.kind) {
        case 'repeat':
          // Two consecutive run-backs of the same 2-beat slice (the tape
          // double-back): +4 beats = one whole bar, so the backbeat holds.
          if (g.pos === 2) {
            play(s, 2 * B); mark(g, s + 2 * B, b);
            for (var rr = 0; rr < REPEAT_N; rr++) play(s, 2 * B, 'repeat');
            play(s + 2 * B, 2 * B);
          } else {
            if (s - 2 * B < 0) return 0;
            mark(g, s, b);
            for (var rr2 = 0; rr2 < REPEAT_N; rr2++) play(s - 2 * B, 2 * B, 'repeat');
            play(s, bar);
          }
          return 1;
        case 'backspin': {
          var at = s + g.pos * B;
          if (at - B < 0) return 0;
          if (g.pos) play(s, g.pos * B);
          mark(g, at, b);
          // reversed, accelerating 0.8x -> 3.2x (avg 2x): one beat of content in one eighth
          play(at - B, B, 'backspin', { reverse: true, rateFrom: 0.8, rateTo: 3.2, gain: 0.9 });
          gap(e / r);                    // the catch: lands the re-entry on the beat
          play(at - B, B, 'replay');     // ...and let that beat ride back in
          play(at, s + bar - at);
          return 1;
        }
        case 'cut':
          if (g.bar) {
            if (b + 1 >= nb) return 0;
            mark(g, s, b); play(s + bar, bar, 'cut');
            return 2;
          }
          play(s, 2 * B + e); mark(g, s + 2 * B + e, b); gap(1.5 * B / r);
          return 1;
        case 'juggle': {
          var span = g.half ? 2 * B : bar, off = g.half ? 2 * B : 0;
          var from = s + off - g.k * bar;
          if (from < g0 - 1e-9) from = s + off + g.k * bar;
          if (from + span > gridEnd + 1e-9) return 0;
          if (off) play(s, off);
          mark(g, s + off, b); play(from, span, 'juggle');
          return 1;
        }
        case 'stutter': {
          var resume = g.n === 3 ? 2 : 3;
          mark(g, s, b);
          for (var q = 0; q < g.n; q++) play(s, e, 'stutter');
          gap(e / r);
          play(s + resume * B, bar - resume * B);
          return 1;
        }
      }
      return 0;
    }

    if (g0 > 0) play(0, g0);
    for (var bb = 0; bb < nb;) {
      var s0 = g0 + bb * bar, used = plan[bb] ? emit(plan[bb], bb, s0) : 0;
      if (!used) { play(s0, bar); used = 1; }
      bb += used;
    }
    if (dur - gridEnd > 1e-4) play(gridEnd, dur - gridEnd);

    return { segments: segs, events: events, motifs: motifs, outDuration: out, srcBpm: o.srcBpm,
      screwedBpm: o.srcBpm * r, beat: B, rate: r, phase: g0, phraseBars: phraseBars };
  }

  // ---------------------------------------------------------------- render
  function makeOffline(ch, length, sr) {
    var C = (typeof OfflineAudioContext !== 'undefined') ? OfflineAudioContext
      : (typeof webkitOfflineAudioContext !== 'undefined' ? webkitOfflineAudioContext : null);
    if (!C) throw new Error('OfflineAudioContext is not supported in this browser.');
    return new C(ch, length, sr);
  }

  function crackleBuffer(ctx, ch, seed) {
    var sr = ctx.sampleRate, n = Math.floor(sr * 3.7);
    var buf = ctx.createBuffer(ch, n, sr);
    for (var c = 0; c < ch; c++) {
      var rng = makeRng(seed + '|crackle|' + c), d = buf.getChannelData(c);
      for (var i = 0; i < n; i++) d[i] = (rng.next() * 2 - 1) * 0.012; // hiss bed
      var pops = Math.floor(3.7 * 9);
      for (var p = 0; p < pops; p++) {
        var at = Math.floor(rng.next() * n), amp = (0.15 + 0.6 * Math.pow(rng.next(), 3)) * (rng.chance(0.5) ? 1 : -1);
        var tail = 4 + Math.floor(rng.next() * 40);
        for (var k = 0; k < tail && at + k < n; k++) d[at + k] += amp * Math.exp(-k / (tail / 4)) * (k % 2 ? -0.6 : 1);
      }
    }
    return buf;
  }

  function sliceReversed(ctx, buffer, srcStart, len) {
    var sr = buffer.sampleRate, ch = buffer.numberOfChannels;
    var a = Math.floor(srcStart * sr), n = Math.max(1, Math.min(Math.ceil(len * sr), buffer.length - a));
    var out = ctx.createBuffer(ch, n, sr);
    for (var c = 0; c < ch; c++) {
      var s = buffer.getChannelData(c), d = out.getChannelData(c);
      for (var i = 0; i < n; i++) d[i] = s[a + n - 1 - i];
    }
    return out;
  }

  /* Render the schedule through the full chain in an OfflineAudioContext at
   * the source's sample rate. settings = { rate, bassDb, texture, seed }.
   */
  function render(buffer, schedule, settings, onProgress) {
    var sr = buffer.sampleRate, ch = Math.min(2, buffer.numberOfChannels);
    var total = schedule.outDuration + 0.3;
    var ctx = makeOffline(ch, Math.ceil(total * sr), sr);
    var r = settings.rate, F = 0.004;

    var bus = ctx.createGain(); bus.gain.value = 0.85;
    var shelf = ctx.createBiquadFilter();
    shelf.type = 'lowshelf'; shelf.frequency.value = 110; shelf.gain.value = clamp(+settings.bassDb || 0, 0, 12);
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -6; comp.knee.value = 6; comp.ratio.value = 8;
    comp.attack.value = 0.003; comp.release.value = 0.25;
    bus.connect(shelf); shelf.connect(comp); comp.connect(ctx.destination);

    var wow = null;
    if (settings.texture) {
      // wow: slow LFO, ±0.6% of rate; flutter: faster, smaller
      wow = ctx.createGain(); wow.gain.value = 1;
      var o1 = ctx.createOscillator(), g1 = ctx.createGain();
      o1.frequency.value = 0.55; g1.gain.value = r * 0.006;
      var o2 = ctx.createOscillator(), g2 = ctx.createGain();
      o2.frequency.value = 6.3; g2.gain.value = r * 0.0012;
      o1.connect(g1); g1.connect(wow); o2.connect(g2); g2.connect(wow);
      o1.start(0); o2.start(0);

      var cr = ctx.createBufferSource();
      cr.buffer = crackleBuffer(ctx, ch, settings.seed); cr.loop = true;
      var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1200;
      var cg = ctx.createGain(); cg.gain.value = 0.35;
      cr.connect(hp); hp.connect(cg); cg.connect(comp);
      cr.start(0); cr.stop(total);
    }

    var segs = schedule.segments;
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      if (s.kind === 'gap') continue;
      var t0 = s.out, t1 = s.out + s.outLen;
      var node = ctx.createBufferSource();
      var offset = s.src;
      if (s.reverse) { node.buffer = sliceReversed(ctx, buffer, s.src, s.len); offset = 0; }
      else node.buffer = buffer;
      node.playbackRate.setValueAtTime(r * s.rateFrom, t0);
      if (s.rateTo !== s.rateFrom) node.playbackRate.linearRampToValueAtTime(r * s.rateTo, t1);
      if (wow && !s.reverse) wow.connect(node.playbackRate);
      var g = ctx.createGain();
      var f = Math.min(F, s.outLen / 4);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(s.gain, t0 + f);
      g.gain.setValueAtTime(s.gain, t1);
      g.gain.linearRampToValueAtTime(0, t1 + f); // overlaps next segment's fade-in: equal-gain crossfade
      node.connect(g); g.connect(bus);
      node.start(t0, Math.min(offset, Math.max(0, node.buffer.duration - 1e-3)));
      node.stop(t1 + f + 0.002);
    }

    // Progress where the browser supports suspend(time) on offline contexts.
    if (onProgress && typeof ctx.suspend === 'function') {
      for (var q = 1; q < 10; q++) {
        (function (frac) {
          try {
            ctx.suspend(total * frac).then(function () { onProgress(frac); ctx.resume(); }, function () {});
          } catch (err) { /* unsupported: spinner only */ }
        })(q / 10);
      }
    }

    return new Promise(function (resolve, reject) {
      var done = false;
      var finish = function (buf) { if (!done) { done = true; resolve(safetyNormalize(buf)); } };
      ctx.oncomplete = function (ev) { finish(ev.renderedBuffer); };
      var p;
      try { p = ctx.startRendering(); } catch (err) { reject(err); return; }
      if (p && p.then) p.then(finish, reject);
    });
  }

  // The compressor is not a brickwall limiter; at extreme bass settings a few
  // peaks can pass 0 dBFS. Scale the whole buffer so the WAV never clips.
  function safetyNormalize(buf) {
    var peak = 0, c, i, d;
    for (c = 0; c < buf.numberOfChannels; c++) {
      d = buf.getChannelData(c);
      for (i = 0; i < d.length; i++) { var a = d[i] < 0 ? -d[i] : d[i]; if (a > peak) peak = a; }
    }
    if (peak > 0.98) {
      var g = 0.98 / peak;
      for (c = 0; c < buf.numberOfChannels; c++) { d = buf.getChannelData(c); for (i = 0; i < d.length; i++) d[i] *= g; }
    }
    return buf;
  }

  // ---------------------------------------------------------------- WAV
  // 16-bit PCM, interleaved, little-endian. Accepts an AudioBuffer or any
  // { numberOfChannels, sampleRate, length, getChannelData(i) }.
  function encodeWav(buf) {
    var nc = Math.min(2, buf.numberOfChannels), sr = buf.sampleRate, len = buf.length;
    var blockAlign = nc * 2, dataSize = len * blockAlign;
    var ab = new ArrayBuffer(44 + dataSize), dv = new DataView(ab);
    function str(off, s) { for (var i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); dv.setUint32(4, 36 + dataSize, true); str(8, 'WAVE');
    str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
    dv.setUint16(22, nc, true); dv.setUint32(24, sr, true);
    dv.setUint32(28, sr * blockAlign, true); dv.setUint16(32, blockAlign, true);
    dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, dataSize, true);
    var chans = [];
    for (var c = 0; c < nc; c++) chans.push(buf.getChannelData(c));
    var off = 44;
    for (var i = 0; i < len; i++) {
      for (c = 0; c < nc; c++) {
        var x = chans[c][i];
        x = x > 1 ? 1 : (x < -1 ? -1 : (x === x ? x : 0));
        dv.setInt16(off, x < 0 ? x * 0x8000 : x * 0x7FFF, true);
        off += 2;
      }
    }
    return ab;
  }

  function floatToInt16(f) {
    var out = new Int16Array(f.length);
    for (var i = 0; i < f.length; i++) {
      var x = f[i];
      x = x > 1 ? 1 : (x < -1 ? -1 : (x === x ? x : 0));
      out[i] = x < 0 ? x * 0x8000 : x * 0x7FFF;
    }
    return out;
  }

  // ---------------------------------------------------------------- demo
  // A seeded 8-bar, 92 BPM loop so the app can be tried without a file.
  function synthDemo(sr) {
    var bpm = 92, beat = 60 / bpm, bars = 8;
    var len = Math.ceil((bars * 4 * beat + 0.8) * sr);
    var Lc = new Float32Array(len), Rc = new Float32Array(len);
    var rng = makeRng('demo-713');
    var TAU = Math.PI * 2;
    function add(t, dur, gl, gr, fn) {
      var s = Math.floor(t * sr), n = Math.floor(dur * sr);
      for (var i = 0; i < n && s + i < len; i++) { var v = fn(i / sr); Lc[s + i] += v * gl; Rc[s + i] += v * gr; }
    }
    var kick = function (x) { return Math.sin(TAU * (45 * x + 80 * (1 - Math.exp(-30 * x)) / 30)) * Math.exp(-6 * x) * 0.9; };
    var snare = function (x) { return (rng.next() * 2 - 1) * 0.45 * Math.exp(-18 * x) + Math.sin(TAU * 185 * x) * 0.3 * Math.exp(-25 * x); };
    var hatPrev = 0;
    var hat = function (x) { var n = rng.next() * 2 - 1, v = n - hatPrev; hatPrev = n; return v * 0.09 * Math.exp(-55 * x); };
    var roots = [55, 55, 43.65, 49, 55, 55, 41.2, 49];
    var chords = { 55: [220, 261.63, 329.63], 43.65: [174.61, 220, 261.63], 49: [196, 246.94, 293.66], 41.2: [164.81, 196, 246.94] };
    var lead = [440, 523.25, 587.33, 659.25, 783.99, 880];
    for (var b = 0; b < bars; b++) {
      var t = b * 4 * beat, root = roots[b];
      [0, 2.5].forEach(function (k) { add(t + k * beat, beat * 1.2, 1, 1, kick); });
      [1, 3].forEach(function (k) { add(t + k * beat, 0.35, 0.95, 1, snare); });
      for (var h = 0; h < 8; h++) add(t + h * beat / 2, 0.08, 0.7, 1, hat);
      [0, 1.5, 2.5].forEach(function (k) {
        add(t + k * beat, beat * 0.9, 1, 1, function (x) {
          var env = Math.min(1, x * 200) * Math.exp(-2.5 * x);
          return (Math.sin(TAU * root * x) + 0.3 * Math.sin(TAU * 2 * root * x)) * 0.38 * env;
        });
      });
      chords[root].forEach(function (fq, idx) {
        add(t, 4 * beat, idx === 0 ? 1 : 0.8, idx === 2 ? 1 : 0.8, function (x) {
          var env = Math.min(1, x * 3) * Math.min(1, (4 * beat - x) * 4);
          return (Math.sin(TAU * fq * x) + 0.25 * Math.sin(TAU * 2 * fq * x) + 0.1 * Math.sin(TAU * 3 * fq * x)) * 0.045 * env;
        });
      });
      for (var q = 0; q < 8; q++) {
        if (!rng.chance(q % 2 ? 0.35 : 0.7)) continue;
        var fq = rng.pick(lead);
        add(t + q * beat / 2, beat * 0.45, 1, 0.65, (function (fq2) {
          return function (x) { return (Math.sin(TAU * fq2 * x) + 0.33 * Math.sin(TAU * 3 * fq2 * x)) * 0.11 * Math.exp(-7 * x) * Math.min(1, x * 400); };
        })(fq));
      }
    }
    var peak = 0;
    for (var i = 0; i < len; i++) peak = Math.max(peak, Math.abs(Lc[i]), Math.abs(Rc[i]));
    var g = peak > 0 ? 0.89 / peak : 1;
    for (i = 0; i < len; i++) { Lc[i] *= g; Rc[i] *= g; }
    return { sampleRate: sr, length: len, channels: [Lc, Rc], bpm: bpm };
  }

  return {
    hashSeed: hashSeed, mulberry32: mulberry32, makeRng: makeRng,
    onsetEnvelope: onsetEnvelope, beatPhase: beatPhase, estimateTempo: estimateTempo,
    gridFor: gridFor, buildSchedule: buildSchedule, render: render, encodeWav: encodeWav,
    floatToInt16: floatToInt16, synthDemo: synthDemo, CHOP_TYPES: CHOP_TYPES,
    enabledTypes: enabledTypes
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
