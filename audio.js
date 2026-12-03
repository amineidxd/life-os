/* ==========================================================================
   LIFE OS — audio.js
   Web Audio synth engine. Every sound is generated in code: no MP3s.
   Exposes a global `SFX` object. All calls respect the mute toggle.
   ========================================================================== */

const SFX = (() => {
  const MUTE_KEY = "lifeos.muted";
  let ctx = null;
  let master = null;
  let muted = localStorage.getItem(MUTE_KEY) === "1";

  function getCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.ratio.value = 4;
      master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(comp).connect(ctx.destination);
    }
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  /** One enveloped oscillator note. `at` is seconds from now. */
  function tone(freq, at, dur, opts = {}) {
    const c = getCtx();
    if (!c) return;
    const { type = "sine", gain = 0.2, slideTo = null, attack = 0.008, detune = 0 } = opts;
    const t0 = c.currentTime + at;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.detune.value = detune;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  /** Short filtered noise burst (impacts). */
  function noise(at, dur, { gain = 0.25, freq = 1200, q = 0.8 } = {}) {
    const c = getCtx();
    if (!c) return;
    const t0 = c.currentTime + at;
    const len = Math.max(1, Math.floor(c.sampleRate * dur));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = c.createBufferSource();
    src.buffer = buf;
    const filt = c.createBiquadFilter();
    filt.type = "bandpass";
    filt.frequency.value = freq;
    filt.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filt).connect(g).connect(master);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  /** A soft two-oscillator "glass" chime. */
  function chime(freq, at, dur = 0.6, gain = 0.16) {
    tone(freq, at, dur, { type: "sine", gain });
    tone(freq * 2, at, dur * 0.6, { type: "sine", gain: gain * 0.35, detune: 4 });
  }

  function play(fn) {
    if (muted) return;
    try { fn(); } catch (e) { /* audio must never break the app */ }
  }

  return {
    /** Call on the first user gesture so mobile browsers allow audio. */
    unlock() { try { getCtx(); } catch (e) {} },

    isMuted: () => muted,
    setMuted(v) {
      muted = !!v;
      localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
    },
    toggle() { this.setMuted(!muted); return muted; },

    questComplete() {
      play(() => {
        chime(987.77, 0, 0.35, 0.15);     // B5
        chime(1318.51, 0.08, 0.5, 0.14);  // E6
      });
    },

    questUndo() {
      play(() => tone(520, 0, 0.18, { type: "triangle", gain: 0.1, slideTo: 300 }));
    },

    bossHit() {
      play(() => {
        noise(0, 0.14, { gain: 0.35, freq: 900, q: 0.7 });
        tone(180, 0, 0.22, { type: "square", gain: 0.09, slideTo: 55 });
        tone(90, 0.01, 0.25, { type: "sine", gain: 0.22, slideTo: 40 });
      });
    },

    bossDefeat() {
      play(() => {
        noise(0, 0.25, { gain: 0.3, freq: 600 });
        const notes = [392.0, 523.25, 659.25, 783.99, 1046.5]; // G4 C5 E5 G5 C6
        notes.forEach((f, i) => tone(f, 0.06 + i * 0.09, 0.4, { type: "sawtooth", gain: 0.06 }));
        notes.forEach((f, i) => chime(f, 0.06 + i * 0.09, 0.5, 0.1));
        chime(1046.5, 0.55, 1.4, 0.16);
        chime(1567.98, 0.6, 1.2, 0.1);
      });
    },

    levelUp() {
      play(() => {
        tone(130.81, 0, 1.2, { type: "sawtooth", gain: 0.05, slideTo: 261.63 });
        const arp = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98];
        arp.forEach((f, i) => chime(f, i * 0.07, 0.55, 0.13));
        chime(2093.0, 0.45, 1.6, 0.09);
        chime(1046.5, 0.45, 1.6, 0.12);
      });
    },

    timerStart() {
      play(() => {
        tone(440, 0, 0.12, { type: "square", gain: 0.06 });
        tone(660, 0.1, 0.12, { type: "square", gain: 0.06 });
        tone(880, 0.2, 0.35, { type: "triangle", gain: 0.12, slideTo: 1320 });
      });
    },

    dungeonClear() {
      play(() => {
        [659.25, 783.99, 987.77, 1318.51].forEach((f, i) => chime(f, i * 0.12, 0.7, 0.14));
        chime(1975.53, 0.5, 1.4, 0.07);
      });
    },

    click() {
      play(() => tone(1400, 0, 0.04, { type: "square", gain: 0.03 }));
    },

    /** Two-tone red-alert klaxon for entering the Penalty Zone. */
    penaltyAlarm() {
      play(() => {
        [0, 0.36, 0.72].forEach((t) => {
          tone(740, t, 0.16, { type: "square", gain: 0.06 });
          tone(494, t + 0.17, 0.16, { type: "square", gain: 0.06 });
        });
        tone(110, 0, 1.1, { type: "sawtooth", gain: 0.05, slideTo: 70 });
      });
    },

    /** Rising "system restored" chime for escaping the Penalty Zone. */
    penaltyClear() {
      play(() => {
        tone(220, 0, 0.6, { type: "sawtooth", gain: 0.04, slideTo: 440 });
        [523.25, 783.99, 1046.5, 1567.98].forEach((f, i) => chime(f, 0.1 + i * 0.1, 0.8, 0.14));
        chime(2093.0, 0.55, 1.6, 0.08);
      });
    },
  };
})();
