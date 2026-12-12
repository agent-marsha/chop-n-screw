/* Chop & Screw — UI. Depends on Engine (src/engine.js). */
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  var LAME_URL = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';
  var $ = function (id) { return document.getElementById(id); };

  var S = {
    ctx: null, src: null, name: '', base: '', tempo: null,
    result: null, schedule: null, rendering: false, stale: false,
    playing: null, raf: 0, lame: 'idle', peaks: new WeakMap(), queued: false, gridCache: null,
    screwTouched: false // true once the user moves the Screw slider; from then on we never override it
  };

  // Default Screw targets the tempo measured on a real 1997 DJ Screw tape (screw-study.md):
  // 70–78 BPM out, rate ≈0.78. Aim for the middle of that band.
  var SCREW_TARGET_BPM = 74, SCREW_FALLBACK_RATE = 0.78, SCREW_MIN = 0.5, SCREW_MAX = 1;
  function defaultScrewRate(srcBpm) {
    if (!(srcBpm > 0) || !isFinite(srcBpm)) return SCREW_FALLBACK_RATE;
    var r = Math.max(SCREW_MIN, Math.min(SCREW_MAX, SCREW_TARGET_BPM / srcBpm));
    return Math.round(r * 100) / 100; // slider step is 0.01
  }

  var el = {
    landing: $('landing'), studio: $('studio'), drop: $('drop'), file: $('file'), file2: $('file2'),
    demo: $('demo'), loadErr: $('loadErr'), trackName: $('trackName'), trackMeta: $('trackMeta'),
    screw: $('screw'), screwOut: $('screwOut'), bpm: $('bpm'), bpmOut: $('bpmOut'), bpmHint: $('bpmHint'),
    gridOff: $('gridOff'), gridOffOut: $('gridOffOut'),
    chop: $('chop'), chopOut: $('chopOut'), bass: $('bass'), bassOut: $('bassOut'),
    texture: $('texture'), seed: $('seed'), reseed: $('reseed'), render: $('render'), status: $('status'),
    cvOrig: $('cvOrig'), cvRes: $('cvRes'), playOrig: $('playOrig'), playRes: $('playRes'),
    timeOrig: $('timeOrig'), timeRes: $('timeRes'), resMeta: $('resMeta'),
    wav: $('wav'), mp3: $('mp3'), mp3Wrap: $('mp3Wrap'), mp3Note: $('mp3Note'), resultCard: $('resultCard')
  };
  var typeBoxes = {};
  Engine.CHOP_TYPES.forEach(function (k) { typeBoxes[k] = $('t-' + k); });

  // ------------------------------------------------------------ helpers
  function fmt(t) {
    if (!isFinite(t)) return '0:00';
    t = Math.max(0, t);
    var m = Math.floor(t / 60), s = Math.floor(t % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function getCtx() {
    if (!S.ctx) {
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) throw new Error('Web Audio is not supported in this browser.');
      S.ctx = new C();
    }
    return S.ctx;
  }
  function decode(ctx, ab) {
    return new Promise(function (res, rej) {
      var p = ctx.decodeAudioData(ab, res, rej);
      if (p && p.then) p.then(res, rej);
    });
  }
  function nextFrame() { return new Promise(function (r) { requestAnimationFrame(function () { setTimeout(r, 0); }); }); }
  function setStatus(msg, busy, isErr) {
    el.status.textContent = msg;
    el.status.classList.toggle('busy', !!busy);
    el.status.classList.toggle('err', !!isErr);
  }
  // Tiers follow the measured tape: it ran at ≈0.78–0.79, so "screwed" is centred there and
  // anything below 0.72 is heavier than any track measured on it.
  function screwLabel(r) {
    if (r >= 0.95) return 'barely touched';
    if (r >= 0.87) return 'leaning';
    if (r >= 0.82) return 'slowed';
    if (r >= 0.72) return 'screwed';
    return 'throwed · past the tape';
  }
  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  // ------------------------------------------------------------ settings
  function readSettings() {
    var types = {};
    Engine.CHOP_TYPES.forEach(function (k) { types[k] = typeBoxes[k].checked; });
    var ov = parseFloat(el.bpm.value);
    return {
      rate: +el.screw.value, intensity: +el.chop.value, types: types,
      bassDb: +el.bass.value, texture: el.texture.checked,
      seed: el.seed.value.trim() || '713',
      gridOff: clampOff(+el.gridOff.value),
      bpmOverride: isFinite(ov) && ov >= 30 && ov <= 250 ? ov : null
    };
  }

  function clampOff(x) { return isFinite(x) ? Math.max(-0.5, Math.min(0.5, x)) : 0; }

  // Base grid (detected, manual BPM fitted to the onsets, or a default),
  // then the user's by-ear nudge in beats.
  function resolveGrid(st) {
    var t = S.tempo, g;
    if (st.bpmOverride) {
      if (!S.gridCache || S.gridCache.bpm !== st.bpmOverride || S.gridCache.tempo !== t) {
        S.gridCache = { bpm: st.bpmOverride, tempo: t, g: Engine.gridFor(t, st.bpmOverride) };
      }
      g = { srcBpm: st.bpmOverride, phase: S.gridCache.g.phase, residualMs: S.gridCache.g.residualMs, source: 'manual' };
    } else if (t && t.bpm) g = { srcBpm: t.bpm, phase: t.phase, residualMs: t.residualMs, source: 'detected' };
    else g = { srcBpm: 70 / st.rate, phase: 0, residualMs: null, source: 'default' }; // ~70 BPM screwed grid
    var beat = 60 / g.srcBpm;
    g.beat = beat;
    g.phase = g.phase + st.gridOff * beat;
    return g;
  }

  function updateLabels() {
    var st = readSettings();
    var pct = Math.round((1 - st.rate) * 100);
    var semis = 12 * Math.log(st.rate) / Math.LN2;
    var g0 = S.src ? resolveGrid(st) : null;
    var outBpm = g0 && g0.source !== 'default' ? ' · ≈' + Math.round(g0.srcBpm * st.rate) + ' BPM' : '';
    el.screwOut.textContent = st.rate.toFixed(2) + '×' + outBpm + ' · −' + pct + '% · ' +
      semis.toFixed(1).replace('-', '−') + ' st · ' + screwLabel(st.rate);
    el.screw.setAttribute('aria-valuetext', el.screwOut.textContent);
    el.chopOut.textContent = st.intensity === 0 ? 'off' : String(st.intensity);
    el.bassOut.textContent = '+' + st.bassDb + ' dB';
    if (S.src) {
      var g = resolveGrid(st);
      if (g.source === 'default') {
        el.bpmOut.textContent = 'default grid · 70 BPM';
        el.bpmHint.textContent = 'No clear pulse detected, so chops use a 70 BPM eighth-note grid. Enter the track BPM to lock it in.';
      } else {
        el.bpmOut.textContent = Math.round(g.srcBpm) + ' → ' + Math.round(g.srcBpm * st.rate) + ' BPM';
        var fit = g.residualMs != null ? ' Grid fits the hits to ±' + Math.max(1, Math.round(g.residualMs)) + ' ms.' : '';
        el.bpmHint.textContent = (g.source === 'manual'
          ? 'Using your BPM, phase locked to the drum hits.'
          : 'Detected and locked to the drum hits. If it sounds off, enter the track BPM (half or double often fixes it).') + fit;
      }
      var ms = Math.round(st.gridOff * g.beat * 1000);
      el.gridOffOut.textContent = (st.gridOff === 0 ? '0' : (st.gridOff > 0 ? '+' : '−') + Math.abs(st.gridOff).toFixed(2)) +
        ' beat · ' + (ms > 0 ? '+' : ms < 0 ? '−' : '') + Math.abs(ms) + ' ms';
    } else {
      el.gridOffOut.textContent = '0 beat';
    }
    el.gridOff.setAttribute('aria-valuetext', el.gridOffOut.textContent);
    var ok = st.intensity > 0 && Engine.CHOP_TYPES.some(function (k) { return st.types[k]; });
    el.chop.setAttribute('aria-valuetext', ok ? st.intensity + ' of 100' : 'off');
  }

  // Set the Screw default from the track's tempo, unless the user has already chosen a value.
  function applyDefaultScrew() {
    if (S.screwTouched) return;
    var t = S.tempo, ov = readSettings().bpmOverride;
    var src = ov || (t && t.bpm) || null;
    el.screw.value = String(defaultScrewRate(src));
  }

  function markStale() {
    updateLabels();
    if (!S.result || S.rendering) return;
    S.stale = true;
    setStatus('Settings changed. Screw it again to hear them.');
  }

  // ------------------------------------------------------------ loading
  function showError(msg) {
    el.loadErr.textContent = msg;
    el.loadErr.hidden = !msg;
  }

  function enterStudio() {
    el.landing.hidden = true;
    el.studio.hidden = false;
  }

  function loadFile(file) {
    if (!file) return;
    showError('');
    var okExt = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|aif|aiff)$/i.test(file.name);
    if (file.type && !/^audio\//.test(file.type) && !okExt) {
      return failLoad('That does not look like an audio file. Try an MP3.');
    }
    stopPlayback();
    setStatus('Decoding ' + file.name + '…', true);
    var ctx;
    try { ctx = getCtx(); } catch (err) { return failLoad(err.message); }
    file.arrayBuffer().then(function (ab) { return decode(ctx, ab); }).then(function (buf) {
      setTrack(buf, file.name);
    }).catch(function () {
      failLoad('Could not decode “' + file.name + '”. The file may be damaged or in a format this browser cannot read. MP3 is the safest bet.');
    });
  }

  function failLoad(msg) {
    setStatus('');
    if (S.src) { setStatus(msg, false, true); } else { showError(msg); }
  }

  function loadDemo() {
    showError('');
    var sr = 44100, d = Engine.synthDemo(sr), buf;
    try { buf = new AudioBuffer({ length: d.length, numberOfChannels: 2, sampleRate: sr }); }
    catch (err) { buf = getCtx().createBuffer(2, d.length, sr); }
    buf.getChannelData(0).set(d.channels[0]);
    buf.getChannelData(1).set(d.channels[1]);
    setTrack(buf, 'demo-beat-92bpm');
  }

  function setTrack(buf, name) {
    S.src = buf; S.name = name;
    S.base = name.replace(/\.[^./\\]+$/, '').replace(/[\\/:*?"<>|]+/g, '-') || 'track';
    S.result = null; S.schedule = null; S.gridCache = null;
    el.gridOff.value = '0';
    var chs = [];
    for (var c = 0; c < Math.min(2, buf.numberOfChannels); c++) chs.push(buf.getChannelData(c));
    S.tempo = Engine.estimateTempo(chs, buf.sampleRate);
    applyDefaultScrew();
    el.trackName.textContent = name;
    el.trackMeta.textContent = fmt(buf.duration) + ' · ' + (buf.numberOfChannels > 1 ? 'stereo' : 'mono') + ' · ' +
      (buf.sampleRate / 1000).toFixed(1) + ' kHz' + (S.tempo.bpm ? ' · ~' + Math.round(S.tempo.bpm) + ' BPM' : '');
    enterStudio();
    updateLabels();
    drawAll();
    doRender();
  }

  // ------------------------------------------------------------ render
  function setBusy(b) {
    S.rendering = b;
    el.render.disabled = b; el.reseed.disabled = b;
    el.render.setAttribute('aria-busy', b ? 'true' : 'false');
    var hasRes = !!S.result && !b;
    el.wav.disabled = !hasRes; el.playRes.disabled = !hasRes;
    if (S.lame !== 'failed') el.mp3.disabled = !hasRes;
  }

  // Render now, or once more as soon as the current render finishes.
  function requestRender() {
    if (!S.src) return;
    if (S.rendering) { S.queued = true; return; }
    doRender();
  }
  function afterRender() {
    if (S.queued) { S.queued = false; doRender(); }
  }

  function doRender() {
    if (!S.src || S.rendering) return;
    stopPlayback();
    var st = readSettings(), grid = resolveGrid(st);
    setBusy(true);
    setStatus('Rendering…', true);
    var t0 = performance.now();
    var sched;
    nextFrame().then(function () {
      sched = Engine.buildSchedule({ duration: S.src.duration, rate: st.rate, srcBpm: grid.srcBpm,
        phase: grid.phase, intensity: st.intensity, types: st.types, seed: st.seed });
      return Engine.render(S.src, sched, st, function (p) { setStatus('Rendering… ' + Math.round(p * 100) + '%', true); });
    }).then(function (out) {
      S.result = out; S.schedule = sched; S.stale = false;
      setBusy(false);
      var n = sched.events.length;
      el.resMeta.textContent = '· ' + n + ' chop' + (n === 1 ? '' : 's') + ' · ' + Math.round(sched.screwedBpm) + ' BPM · seed ' + st.seed;
      setStatus('Rendered in ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s.');
      drawAll();
      if (window.matchMedia('(max-width: 1023px)').matches && document.activeElement === el.render) {
        var rect = el.resultCard.getBoundingClientRect();
        if (rect.top > window.innerHeight) {
          el.resultCard.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
        }
      }
      afterRender();
    }).catch(function (err) {
      setBusy(false);
      setStatus('Render failed: ' + (err && err.message ? err.message : 'unknown error') + '.', false, true);
      afterRender();
    });
  }

  function newSeed() {
    var words = ['713', '281', 'southside', 'cartel', 'swang', 'candy', 'paint', 'lean', 'grey', 'tape', 'slab', 'third-coast'];
    var n = (Math.random() * 1e4) | 0; // UI-only randomness: picks a new seed, the seed then drives everything
    return words[n % words.length] + '-' + (n % 997);
  }

  // ------------------------------------------------------------ playback
  function stopPlayback() {
    if (S.playing) {
      var n = S.playing.node;
      S.playing = null;
      try { n.onended = null; n.stop(); } catch (err) { /* already stopped */ }
    }
    cancelAnimationFrame(S.raf);
    syncPlayButtons();
    drawAll();
  }

  function play(which, at) {
    var buf = which === 'orig' ? S.src : S.result;
    if (!buf) return;
    stopPlayback();
    var ctx = getCtx();
    if (ctx.state === 'suspended') ctx.resume();
    var node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(ctx.destination);
    at = Math.max(0, Math.min(at || 0, buf.duration - 0.05));
    node.start(0, at);
    S.playing = { which: which, node: node, t0: ctx.currentTime, offset: at };
    node.onended = function () { if (S.playing && S.playing.node === node) stopPlayback(); };
    syncPlayButtons();
    tick();
  }

  function position() {
    if (!S.playing) return 0;
    return S.playing.offset + (S.ctx.currentTime - S.playing.t0);
  }

  function tick() {
    drawAll();
    if (S.playing) S.raf = requestAnimationFrame(tick);
  }

  function syncPlayButtons() {
    [['orig', el.playOrig, 'original'], ['res', el.playRes, 'chopped and screwed result']].forEach(function (x) {
      var on = S.playing && S.playing.which === x[0];
      x[1].classList.toggle('on', !!on);
      x[1].setAttribute('aria-label', (on ? 'Stop ' : 'Play ') + x[2]);
      x[1].setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  // ------------------------------------------------------------ waveforms
  function peaksFor(buf, w) {
    var cache = S.peaks.get(buf);
    if (cache && cache.w === w) return cache.p;
    var nc = Math.min(2, buf.numberOfChannels), len = buf.length, p = new Float32Array(w * 2);
    var chs = [];
    for (var c = 0; c < nc; c++) chs.push(buf.getChannelData(c));
    var per = len / w, stride = Math.max(1, Math.floor(per / 256));
    for (var x = 0; x < w; x++) {
      var a = Math.floor(x * per), b = Math.min(len, Math.floor((x + 1) * per)), mn = 0, mx = 0;
      for (c = 0; c < nc; c++) {
        var d = chs[c];
        for (var i = a; i < b; i += stride) { var v = d[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
      }
      p[2 * x] = mn; p[2 * x + 1] = mx;
    }
    S.peaks.set(buf, { w: w, p: p });
    return p;
  }

  var LETTER = { repeat: 'R', backspin: 'B', cut: 'C', juggle: 'J', stutter: 'S' };

  function drawWave(cv, buf, opts) {
    var dpr = Math.max(1, window.devicePixelRatio || 1);
    var cw = cv.clientWidth, ch = cv.clientHeight;
    if (!cw || !ch) return;
    var W = Math.round(cw * dpr), H = Math.round(ch * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    var g = cv.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    var fg2 = cssVar('--fg-2'), fg3 = cssVar('--fg-3'), line = cssVar('--line'), wave = cssVar('--wave'), played = cssVar('--wave-played'), fg = cssVar('--fg'), accent = cssVar('--accent');
    var top = opts.events ? Math.round(14 * dpr) : 0;
    var bot = opts.grid ? Math.round(8 * dpr) : 0; // tick ruler under the Original waveform
    var mid = top + (H - top - bot) / 2, amp = (H - top - bot) / 2 - dpr;
    g.fillStyle = line;
    g.fillRect(0, Math.round(mid), W, Math.max(1, Math.round(dpr / 2)));
    if (!buf) return;
    var span = Math.max(1, Math.round(W * (opts.scale || 1)));
    if (opts.grid) {
      // Beat grid behind the waveform: hairlines, downbeats a step brighter.
      var gb = opts.grid.beat, pxb = gb / buf.duration * span, hw = Math.max(1, Math.round(dpr / 2));
      if (pxb >= 3 * dpr || pxb * 4 >= 6 * dpr) {
        var k0 = Math.ceil(-opts.grid.phase / gb);
        for (var k = k0; opts.grid.phase + k * gb <= buf.duration; k++) {
          var down = ((k % 4) + 4) % 4 === 0;
          if (!down && pxb < 3 * dpr) continue;
          var tx = Math.round((opts.grid.phase + k * gb) / buf.duration * span);
          g.fillStyle = line;
          g.fillRect(tx, top, hw, H - top - bot);
          g.fillStyle = down ? fg2 : fg3;
          var th = down ? bot : Math.round(bot / 2);
          g.fillRect(tx, H - th, Math.max(1, Math.round(dpr)), th);
        }
      }
    }
    var p = peaksFor(buf, span);
    var playX = opts.playhead != null ? Math.round(opts.playhead / buf.duration * span) : -1;
    for (var x = 0; x < span; x++) {
      var y0 = mid - p[2 * x + 1] * amp, y1 = mid - p[2 * x] * amp;
      g.fillStyle = x < playX ? played : wave;
      g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    }
    if (opts.scale < 1) {
      // End-of-source boundary: the screwed result runs longer on the shared time axis.
      g.fillStyle = cssVar('--fg-2');
      g.fillRect(span, top, Math.max(1, Math.round(dpr)), H - top);
      var tail = W - span, pad = Math.round(10 * dpr);
      if (opts.caption && tail > 70 * dpr) {
        g.font = Math.round(11 * dpr) + 'px ' + cssVar('--sans');
        if (g.measureText(opts.caption).width <= tail - 2 * pad) {
          g.textAlign = 'right';
          g.textBaseline = 'middle';
          g.fillText(opts.caption, W - pad, Math.round(mid - 8 * dpr));
          g.textAlign = 'left';
        }
      }
    }
    if (opts.events) {
      g.fillStyle = accent;
      g.font = Math.round(9 * dpr) + 'px ' + cssVar('--sans');
      g.textBaseline = 'top';
      var lastLabel = -1e9;
      opts.events.forEach(function (ev) {
        var ex = Math.round(ev.t / buf.duration * span);
        g.globalAlpha = 0.28;
        g.fillRect(ex, top, Math.max(1, Math.round(dpr / 2)), H - top);
        g.globalAlpha = 1;
        g.fillRect(ex, top - Math.round(4 * dpr), Math.max(1, Math.round(dpr)), Math.round(4 * dpr));
        if (ex - lastLabel > 12 * dpr) { g.fillText(LETTER[ev.kind] || '·', ex + Math.round(2 * dpr), 0); lastLabel = ex; }
      });
    }
    if (playX >= 0) {
      g.fillStyle = fg;
      g.fillRect(playX, 0, Math.max(1, Math.round(dpr)), H);
    }
  }

  function drawAll() {
    if (!S.src) return;
    var pos = S.playing ? position() : null;
    var scale = S.result ? Math.min(1, S.src.duration / S.result.duration) : 1;
    var pct = S.result ? Math.round((S.result.duration / S.src.duration - 1) * 100) : 0;
    var caption = pct > 0 ? '+' + pct + '% longer, screwed' : '';
    var gr = resolveGrid(readSettings());
    drawWave(el.cvOrig, S.src, { scale: scale, caption: caption, grid: { beat: gr.beat, phase: gr.phase }, playhead: S.playing && S.playing.which === 'orig' ? pos : null });
    drawWave(el.cvRes, S.result, { scale: 1, events: S.schedule ? S.schedule.events : [], playhead: S.playing && S.playing.which === 'res' ? pos : null });
    el.timeOrig.textContent = (S.playing && S.playing.which === 'orig' ? fmt(pos) + ' / ' : '') + fmt(S.src.duration);
    el.timeRes.textContent = S.result ? (S.playing && S.playing.which === 'res' ? fmt(pos) + ' / ' : '') + fmt(S.result.duration) : '—';
  }

  function seekFromCanvas(cv, which, ev) {
    var buf = which === 'orig' ? S.src : S.result;
    if (!buf || (which === 'res' && S.rendering)) return;
    var rect = cv.getBoundingClientRect();
    var scale = which === 'orig' && S.result ? Math.min(1, S.src.duration / S.result.duration) : 1;
    var frac = (ev.clientX - rect.left) / (rect.width * scale);
    if (frac < 0 || frac > 1) return;
    play(which, frac * buf.duration);
  }

  // ------------------------------------------------------------ export
  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function loadLame() {
    if (window.lamejs && window.lamejs.Mp3Encoder) return Promise.resolve(window.lamejs);
    if (S.lamePromise) return S.lamePromise;
    S.lamePromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; reject(new Error('timeout')); } }, 15000);
      s.src = LAME_URL; s.async = true;
      s.onload = function () {
        if (done) return; done = true; clearTimeout(timer);
        if (window.lamejs && window.lamejs.Mp3Encoder) resolve(window.lamejs); else reject(new Error('encoder missing'));
      };
      s.onerror = function () { if (done) return; done = true; clearTimeout(timer); reject(new Error('load failed')); };
      document.head.appendChild(s);
    });
    return S.lamePromise;
  }

  function mp3Unavailable() {
    S.lame = 'failed';
    el.mp3.disabled = true;
    el.mp3Wrap.title = 'MP3 encoder unavailable — WAV still works';
    el.mp3Note.hidden = false;
  }

  function encodeMp3(lame, buf) {
    var sr = buf.sampleRate, enc = new lame.Mp3Encoder(2, sr, 128);
    var L = Engine.floatToInt16(buf.getChannelData(0));
    var R = buf.numberOfChannels > 1 ? Engine.floatToInt16(buf.getChannelData(1)) : L;
    var block = 1152, chunks = [], i = 0, len = L.length;
    return new Promise(function (resolve, reject) {
      function step() {
        try {
          var stop = Math.min(len, i + block * 300);
          for (; i < stop; i += block) {
            var out = enc.encodeBuffer(L.subarray(i, i + block), R.subarray(i, i + block));
            if (out.length) chunks.push(new Int8Array(out));
          }
          setStatus('Encoding MP3… ' + Math.round(i / len * 100) + '%', true);
          if (i < len) { setTimeout(step, 0); return; }
          var end = enc.flush();
          if (end.length) chunks.push(new Int8Array(end));
          resolve(new Blob(chunks, { type: 'audio/mpeg' }));
        } catch (err) { reject(err); }
      }
      step();
    });
  }

  function exportMp3() {
    if (!S.result || S.lame === 'failed') return;
    el.mp3.disabled = true;
    setStatus('Loading MP3 encoder…', true);
    loadLame().then(function (lame) {
      S.lame = 'ready';
      return encodeMp3(lame, S.result).then(function (blob) {
        download(blob, S.base + '-screwed.mp3');
        setStatus('MP3 saved.');
        el.mp3.disabled = false;
      }, function (err) {
        el.mp3.disabled = false;
        setStatus('MP3 encoding failed (' + (err && err.message || 'error') + '). WAV still works.', false, true);
      });
    }, function () {
      mp3Unavailable();
      setStatus('MP3 encoder unavailable — WAV still works.', false, true);
    });
  }

  // ------------------------------------------------------------ wiring
  el.file.addEventListener('change', function () { loadFile(el.file.files[0]); el.file.value = ''; });
  el.file2.addEventListener('change', function () { loadFile(el.file2.files[0]); el.file2.value = ''; });
  el.demo.addEventListener('click', loadDemo);

  var dragDepth = 0;
  document.addEventListener('dragenter', function (e) { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
  document.addEventListener('dragleave', function () { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  document.addEventListener('dragover', function (e) { e.preventDefault(); });
  document.addEventListener('drop', function (e) {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  // Programmatic .value changes do not fire 'input', so this only ever sees the user.
  el.screw.addEventListener('input', function () { S.screwTouched = true; });
  [el.screw, el.chop, el.bass].forEach(function (x) { x.addEventListener('input', markStale); });
  // A typed track BPM re-aims the default too (still only while the slider is untouched).
  el.bpm.addEventListener('input', applyDefaultScrew);
  [el.bpm, el.seed].forEach(function (x) { x.addEventListener('input', markStale); });
  // Grid offset: ticks follow the slider live; releasing it re-renders.
  el.gridOff.addEventListener('input', function () { markStale(); drawAll(); });
  el.gridOff.addEventListener('change', requestRender);
  el.bpm.addEventListener('change', function () { drawAll(); });
  el.texture.addEventListener('change', markStale);
  Engine.CHOP_TYPES.forEach(function (k) { typeBoxes[k].addEventListener('change', markStale); });
  el.seed.addEventListener('keydown', function (e) { if (e.key === 'Enter') doRender(); });
  el.bpm.addEventListener('keydown', function (e) { if (e.key === 'Enter') doRender(); });
  el.render.addEventListener('click', doRender);
  el.reseed.addEventListener('click', function () { el.seed.value = newSeed(); updateLabels(); doRender(); });

  el.playOrig.addEventListener('click', function () { if (S.playing && S.playing.which === 'orig') stopPlayback(); else play('orig', 0); });
  el.playRes.addEventListener('click', function () { if (S.playing && S.playing.which === 'res') stopPlayback(); else play('res', 0); });
  el.cvOrig.addEventListener('click', function (e) { seekFromCanvas(el.cvOrig, 'orig', e); });
  el.cvRes.addEventListener('click', function (e) { seekFromCanvas(el.cvRes, 'res', e); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && S.playing) stopPlayback();
  });

  el.wav.addEventListener('click', function () {
    if (!S.result) return;
    download(new Blob([Engine.encodeWav(S.result)], { type: 'audio/wav' }), S.base + '-screwed.wav');
    setStatus('WAV saved.');
  });
  el.mp3.addEventListener('click', exportMp3);

  var rz = 0;
  window.addEventListener('resize', function () { cancelAnimationFrame(rz); rz = requestAnimationFrame(drawAll); });

  updateLabels();
  // test hook (read-only state for automated smoke tests; no side effects)
  window.__chopnscrew = { state: S, render: doRender };
})();
