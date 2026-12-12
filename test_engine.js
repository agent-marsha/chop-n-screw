const E = require('/root/chop-n-screw/src/engine.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };

const sr = 44100;
const demo = E.synthDemo(sr);
const channels = demo.channels;
const duration = demo.length / sr;
console.log('demo: ' + duration.toFixed(2) + 's, bpm=' + demo.bpm + ', ch=' + channels.length);

const t = E.estimateTempo(channels, sr, {});
console.log('tempo: ' + JSON.stringify({ bpm: t.bpm, conf: +t.confidence.toFixed(3), reason: t.reason }));
ok(t.bpm && Math.abs(t.bpm - 92) < 0.5, 'tempo 92 (got ' + t.bpm + ')');
const phErr = Math.min(Math.abs(t.phase), Math.abs(60 / 92 - t.phase)) * 1000;
ok(phErr <= 10, 'grid phase within 10 ms of the true downbeat (' + phErr.toFixed(2) + ' ms)');

const TYPES = { repeat: 1, cut: 1, backspin: 1, juggle: 1, stutter: 1 };
const srcBeats = duration * 92 / 60;
for (const intensity of [0, 35, 55, 100]) {
  const sch = E.buildSchedule({ duration: duration, rate: 0.65, srcBpm: 92, phase: t.phase || 0,
    intensity: intensity, types: TYPES, seed: '713' });
  const kinds = {};
  for (const ev of sch.events) kinds[ev.kind] = (kinds[ev.kind] || 0) + 1;
  console.log('  intensity ' + intensity + ': ' + sch.events.length + ' chop events, out=' +
    sch.outDuration.toFixed(1) + 's, per20beats=' + (sch.events.length * 20 / srcBeats).toFixed(1) +
    ', segs=' + sch.segments.length + ', kinds=' + JSON.stringify(kinds));
  if (intensity === 0) ok(sch.events.length === 0, 'intensity 0 => zero chop events');
  if (intensity > 0) {
    const st = sch.events.filter(e => e.kind === 'stutter').length;
    ok(st * 2 < sch.events.length || sch.events.length === 0, 'intensity ' + intensity + ': stutter is a minority (' + st + '/' + sch.events.length + ')');
    ok(sch.events.every(e => e.bar > 0), 'intensity ' + intensity + ': nothing in the first bar');
    ok(sch.events.every(e => [0, 2, 0.5, 2.5].includes(e.pos)), 'intensity ' + intensity + ': all events on strong positions');
  }
  // grid check: every segment's output length is a whole number of output eighths
  const e8 = (60 / 92) / 2 / 0.65, ph = sch.phase;
  const offGrid = sch.segments.filter((s, i) => i > 0 && Math.abs((s.out - ph / 0.65) / e8 - Math.round((s.out - ph / 0.65) / e8)) > 1e-6).length;
  ok(offGrid === 0, 'intensity ' + intensity + ': segment starts on eighth grid (' + offGrid + ' off)');
}
const lo = E.buildSchedule({ duration: duration, rate: .65, srcBpm: 92, phase: 0, intensity: 20, types: TYPES, seed: '713' });
const hi = E.buildSchedule({ duration: duration, rate: .65, srcBpm: 92, phase: 0, intensity: 90, types: TYPES, seed: '713' });
ok(hi.events.length > lo.events.length, 'higher intensity => more chops (' + lo.events.length + ' -> ' + hi.events.length + ')');

const a = E.buildSchedule({ duration: duration, rate: .65, srcBpm: 92, phase: 0, intensity: 60, types: TYPES, seed: '713' });
const b = E.buildSchedule({ duration: duration, rate: .65, srcBpm: 92, phase: 0, intensity: 60, types: TYPES, seed: '713' });
const c = E.buildSchedule({ duration: duration, rate: .65, srcBpm: 92, phase: 0, intensity: 60, types: TYPES, seed: '999' });
ok(JSON.stringify(a.segments) === JSON.stringify(b.segments), 'same seed => identical schedule');
ok(JSON.stringify(a.segments) !== JSON.stringify(c.segments), 'different seed => different schedule');

const plain = E.buildSchedule({ duration: duration, rate: .65, srcBpm: 92, phase: 0, intensity: 0, types: {}, seed: 'x' });
const ratio = plain.outDuration / duration;
console.log('  no-chop output/duration ratio = ' + ratio.toFixed(3) + ' (expect ~' + (1/0.65).toFixed(3) + ')');
ok(Math.abs(ratio - 1/0.65) < 0.05, 'playbackRate 0.65 => ~1.54x length (slowed)');

const seen = new Set(hi.events.map(e => e.kind));
console.log('  kinds seen at intensity 90: ' + [...seen].join(', '));
const longMix = {}; for (let i = 0; i < 50; i++) E.buildSchedule({ duration: 240, rate: .65, srcBpm: 92, phase: 0, intensity: 100, types: TYPES, seed: 's' + i }).events.forEach(e => longMix[e.kind] = (longMix[e.kind] || 0) + 1);
console.log('  4-min mix @100 (50 seeds): ' + JSON.stringify(longMix));
ok(E.CHOP_TYPES.every(k => longMix[k] > 0), 'all five gestures occur');
ok(longMix.stutter < longMix.repeat && longMix.stutter < longMix.cut && longMix.stutter < longMix.backspin, 'repeat/cut/backspin outweigh stutter');

const fakeBuf = { numberOfChannels: 2, sampleRate: 44100, length: 1000,
  getChannelData: (c) => new Float32Array(1000).fill(c ? -0.5 : 0.5) };
const ab = E.encodeWav(fakeBuf);
const dv = new DataView(ab);
const tag = (o) => String.fromCharCode(dv.getUint8(o),dv.getUint8(o+1),dv.getUint8(o+2),dv.getUint8(o+3));
ok(tag(0)==='RIFF' && tag(8)==='WAVE' && tag(12)==='fmt ' && tag(36)==='data', 'WAV chunk tags correct');
ok(dv.getUint16(22,true)===2, 'WAV channels = 2');
ok(dv.getUint32(24,true)===44100, 'WAV sample rate = 44100');
ok(dv.getUint16(34,true)===16, 'WAV bits = 16');
ok(ab.byteLength === 44 + 1000*2*2, 'WAV size = header+data (' + ab.byteLength + ')');
ok(dv.getInt16(44,true) === 16383, 'first sample: +0.5 -> 16383');

console.log(fails ? ('CORE TESTS: ' + fails + ' FAIL') : 'CORE TESTS: ALL PASS');
process.exit(fails ? 1 : 0);
