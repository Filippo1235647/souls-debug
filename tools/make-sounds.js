'use strict';

// Synthesizes the built-in sound effects into media/*.wav.
// Everything is generated from scratch here (oscillators, noise, a small reverb),
// so the extension ships no third-party audio.
// Usage: node tools/make-sounds.js

const fs = require('fs');
const path = require('path');

const SR = 44100;
const TAU = Math.PI * 2;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buffer(seconds) {
  return new Float32Array(Math.round(seconds * SR));
}

function lowpassCoef(fc) {
  return 1 - Math.exp((-TAU * fc) / SR);
}

// Additive tone: sum of harmonics with 1/n^tilt amplitude, optional detune.
function addTone(out, { start = 0, freq, dur, amp, attack = 0.01, tau = 1, harmonics = 1, tilt = 1, detune = 0 }) {
  const s0 = Math.round(start * SR);
  const n = Math.round(dur * SR);
  for (let h = 1; h <= harmonics; h++) {
    const hAmp = amp / Math.pow(h, tilt);
    for (const d of detune ? [-detune, detune] : [0]) {
      const f = freq * h * (1 + d);
      if (f > SR / 2.2) continue;
      const phase0 = Math.random() * TAU;
      const voiceAmp = detune ? hAmp / 2 : hAmp;
      for (let i = 0; i < n && s0 + i < out.length; i++) {
        const t = i / SR;
        const env = Math.min(1, t / attack) * Math.exp(-t / tau);
        out[s0 + i] += voiceAmp * env * Math.sin(phase0 + TAU * f * t);
      }
    }
  }
}

// Inharmonic bell / toll.
function addBell(out, { start = 0, freq, amp, tau = 2 }) {
  const partials = [
    [0.5, 0.5, 1.3],
    [1.0, 1.0, 1.0],
    [1.19, 0.45, 0.8],
    [1.5, 0.35, 0.7],
    [2.0, 0.3, 0.55],
    [2.74, 0.18, 0.4],
    [3.76, 0.1, 0.3],
  ];
  for (const [ratio, a, decay] of partials) {
    addTone(out, { start, freq: freq * ratio, dur: tau * 3, amp: amp * a, attack: 0.004, tau: tau * decay });
  }
}

// Sine whose pitch glides exponentially from f0 to f1.
function addSweep(out, { start = 0, f0, f1, glide, dur, amp, attack = 0.005, tau = 0.8, drive = 1 }) {
  const s0 = Math.round(start * SR);
  const n = Math.round(dur * SR);
  let phase = 0;
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    const t = i / SR;
    const k = Math.min(1, t / glide);
    const f = f0 * Math.pow(f1 / f0, k);
    phase += (TAU * f) / SR;
    const env = Math.min(1, t / attack) * Math.exp(-t / tau);
    out[s0 + i] += amp * env * Math.tanh(drive * Math.sin(phase)) / Math.tanh(drive);
  }
}

// Filtered noise with a cutoff that follows fcAt(t) and amplitude envAt(t).
function addNoise(out, rand, { start = 0, dur, amp, fcAt, envAt }) {
  const s0 = Math.round(start * SR);
  const n = Math.round(dur * SR);
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    const t = i / SR;
    const a = lowpassCoef(fcAt(t));
    const x = rand() * 2 - 1;
    y1 += a * (x - y1);
    y2 += a * (y1 - y2);
    out[s0 + i] += amp * envAt(t) * y2 * 2.2;
  }
}

function addCrackles(out, rand, { start, end, count, amp }) {
  for (let c = 0; c < count; c++) {
    // more crackles later in the window
    const when = start + (end - start) * Math.sqrt(rand());
    const s0 = Math.round(when * SR);
    const len = Math.round((0.002 + rand() * 0.006) * SR);
    const a = amp * (0.3 + rand() * 0.7);
    let y = 0;
    for (let i = 0; i < len && s0 + i < out.length; i++) {
      const x = (rand() * 2 - 1) * Math.exp(-i / (len / 4));
      y += 0.6 * (x - y);
      out[s0 + i] += a * y;
    }
  }
}

function lowpass(signal, fc) {
  const a = lowpassCoef(fc);
  let y = 0;
  for (let i = 0; i < signal.length; i++) {
    y += a * (signal[i] - y);
    signal[i] = y;
  }
  return signal;
}

// Small Schroeder-style reverb: parallel damped combs into series allpasses.
function reverb(dry, { wet = 0.35, size = 1, damp = 0.35, feedback = 0.84 }) {
  const combs = [1557, 1617, 1491, 1422, 1277, 1356].map((d) => Math.round(d * size));
  const allpasses = [556, 441, 341].map((d) => Math.round(d * size));
  const out = new Float32Array(dry.length);
  for (const d of combs) {
    const line = new Float32Array(d);
    let idx = 0;
    let store = 0;
    for (let i = 0; i < dry.length; i++) {
      const y = line[idx];
      store = y * (1 - damp) + store * damp;
      line[idx] = dry[i] * 0.015 + store * feedback;
      out[i] += y;
      idx = (idx + 1) % d;
    }
  }
  for (const d of allpasses) {
    const line = new Float32Array(d);
    let idx = 0;
    for (let i = 0; i < out.length; i++) {
      const buf = line[idx];
      const y = -out[i] + buf;
      line[idx] = out[i] + buf * 0.5;
      out[i] = y;
      idx = (idx + 1) % d;
    }
  }
  const mixed = new Float32Array(dry.length);
  for (let i = 0; i < dry.length; i++) {
    mixed[i] = dry[i] * (1 - wet * 0.5) + out[i] * wet * 6;
  }
  return mixed;
}

function finish(signal, { peak = 0.89, fadeOut = 0.25 } = {}) {
  let max = 0;
  for (const v of signal) max = Math.max(max, Math.abs(v));
  const gain = max > 0 ? peak / max : 1;
  const fadeN = Math.round(fadeOut * SR);
  for (let i = 0; i < signal.length; i++) {
    const tail = signal.length - i;
    const f = tail < fadeN ? tail / fadeN : 1;
    signal[i] *= gain * f;
  }
  return signal;
}

function writeWav(file, signal) {
  const data = Buffer.alloc(signal.length * 2);
  for (let i = 0; i < signal.length; i++) {
    const v = Math.max(-1, Math.min(1, signal[i]));
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

// --- the four effects -------------------------------------------------------

function death() {
  const rand = mulberry32(7);
  const s = buffer(4.6);
  // Heavy impact: low sine diving in pitch, slightly driven.
  addSweep(s, { f0: 120, f1: 36, glide: 0.6, dur: 3, amp: 0.9, tau: 0.9, drive: 2.2 });
  addNoise(s, rand, {
    dur: 0.6,
    amp: 0.55,
    fcAt: (t) => 900 * Math.exp(-t / 0.08) + 120,
    envAt: (t) => Math.exp(-t / 0.09),
  });
  // Dark minor drone (D minor, low register), slow fade.
  for (const f of [73.42, 87.31, 110.0, 146.83]) {
    addTone(s, { start: 0.05, freq: f, dur: 4.4, amp: 0.13, attack: 0.35, tau: 1.6, harmonics: 7, tilt: 1.2, detune: 0.004 });
  }
  // Deep toll underneath.
  addBell(s, { start: 0.02, freq: 98, amp: 0.22, tau: 1.6 });
  const wet = reverb(lowpass(s, 2200), { wet: 0.5, size: 1.25, damp: 0.45, feedback: 0.86 });
  return finish(wet, { fadeOut: 0.5 });
}

function victory() {
  const rand = mulberry32(11);
  const s = buffer(4.6);
  addSweep(s, { f0: 90, f1: 50, glide: 0.4, dur: 1.5, amp: 0.4, tau: 0.5, drive: 1.5 });
  // Bright major swell (D major), slow attack.
  for (const f of [146.83, 185.0, 220.0, 293.66, 440.0]) {
    addTone(s, { start: 0.05, freq: f, dur: 4.4, amp: 0.1, attack: 0.9, tau: 2.2, harmonics: 6, tilt: 1.4, detune: 0.003 });
  }
  // Shimmering chimes on top.
  addBell(s, { start: 0.25, freq: 587.33, amp: 0.1, tau: 1.2 });
  addBell(s, { start: 0.55, freq: 880.0, amp: 0.07, tau: 1.0 });
  addNoise(s, rand, {
    dur: 1.6,
    amp: 0.12,
    fcAt: (t) => 400 + 3000 * Math.min(1, t / 0.9),
    envAt: (t) => Math.min(1, t / 0.8) * Math.exp(-Math.max(0, t - 0.8) / 0.25),
  });
  const wet = reverb(lowpass(s, 5200), { wet: 0.45, size: 1.2, damp: 0.3, feedback: 0.85 });
  return finish(wet, { fadeOut: 0.6 });
}

function start() {
  const rand = mulberry32(23);
  const s = buffer(3.4);
  // Ignition whoosh.
  addNoise(s, rand, {
    dur: 2.2,
    amp: 0.6,
    fcAt: (t) => (t < 0.45 ? 200 + 2600 * (t / 0.45) : 600 + 2200 * Math.exp(-(t - 0.45) / 0.3)),
    envAt: (t) => (t < 0.45 ? Math.pow(t / 0.45, 2) : Math.exp(-(t - 0.45) / 0.45)),
  });
  addSweep(s, { start: 0.4, f0: 95, f1: 55, glide: 0.3, dur: 1.5, amp: 0.55, tau: 0.35, drive: 1.6 });
  // Fire crackle.
  addCrackles(s, rand, { start: 0.35, end: 3.0, count: 70, amp: 0.5 });
  // Warm low glow (A, E).
  for (const f of [110.0, 164.81, 220.0]) {
    addTone(s, { start: 0.4, freq: f, dur: 3.0, amp: 0.09, attack: 0.5, tau: 1.3, harmonics: 5, tilt: 1.5, detune: 0.003 });
  }
  const wet = reverb(s, { wet: 0.3, size: 0.9, damp: 0.4, feedback: 0.8 });
  return finish(wet, { fadeOut: 0.4 });
}

function breakpoint() {
  const s = buffer(2.6);
  addBell(s, { freq: 196.0, amp: 0.5, tau: 0.9 });
  const wet = reverb(lowpass(s, 3500), { wet: 0.4, size: 1.0, damp: 0.4, feedback: 0.82 });
  return finish(wet, { peak: 0.7, fadeOut: 0.4 });
}

const outDir = path.join(__dirname, '..', 'media');
fs.mkdirSync(outDir, { recursive: true });
for (const [name, make] of Object.entries({ death, victory, start, breakpoint })) {
  const file = path.join(outDir, `${name}.wav`);
  const signal = make();
  writeWav(file, signal);
  let sumSq = 0;
  for (const v of signal) sumSq += v * v;
  const rmsDb = 10 * Math.log10(sumSq / signal.length);
  console.log(`${name}.wav  ${(signal.length / SR).toFixed(2)}s  rms ${rmsDb.toFixed(1)} dBFS`);
}
