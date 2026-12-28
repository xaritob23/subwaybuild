/**
 * Procedural soundtrack & sound effects for the animation, synthesised with the Web Audio API.
 * No audio files are needed; everything is generated in the browser.
 */

import { t } from '../i18n';

export type MusicTrackId = 'none' | 'ambient' | 'pulse' | 'curious' | (string & {});

export interface TrackDef {
  id: Exclude<MusicTrackId, 'none'>;
  name: string;
  /** description shown in settings */
  hint: string;
  /** root frequency (Hz) */
  root: number;
  /** scale intervals (semitones) */
  scale: number[];
  /** beats per minute */
  bpm: number;
  /** waveform for the pad */
  padWave: OscillatorType;
  /** waveform for plucks */
  leadWave: OscillatorType;
  /** how much lead activity, 0..1 */
  density: number;
  /** filter cutoff for the pad (Hz) */
  cutoff: number;
}

export const MUSIC_TRACKS: TrackDef[] = [
  { id: 'ambient', name: 'Ambient', hint: t('Slow warm pads, sparse bells'), root: 55, scale: [0, 3, 5, 7, 10], bpm: 60, padWave: 'sine', leadWave: 'sine', density: 0.35, cutoff: 900 },
  { id: 'pulse', name: 'Pulse', hint: t('Soft pulsing bass and arpeggio'), root: 49, scale: [0, 2, 3, 7, 9], bpm: 84, padWave: 'triangle', leadWave: 'triangle', density: 0.6, cutoff: 1200 },
  { id: 'curious', name: 'Curious', hint: t('Light marimba-like melody'), root: 65, scale: [0, 2, 4, 7, 9], bpm: 96, padWave: 'sine', leadWave: 'sine', density: 0.75, cutoff: 1500 },
];

/** Kind of UI event the player reports for sound effects. */
export type SfxKind = 'open' | 'close' | 'reopen' | 'rename' | 'relocate' | 'transfer' | 'align' | 'shared' | 'note';

/** Turns a `data:` URL into a blob URL once (base64 → Blob), without touching React state. */
function dataUrlToObjectUrl(dataUrl: string): string | null {
  try {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    const meta = dataUrl.slice(0, comma);
    const body = dataUrl.slice(comma + 1);
    if (!/;base64/i.test(meta)) {
      const text = decodeURIComponent(body);
      return URL.createObjectURL(new Blob([text], { type: meta.slice(5).split(';')[0] || 'audio/mpeg' }));
    }
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: meta.slice(5).split(';')[0] || 'audio/mpeg' }));
  } catch {
    return null;
  }
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private track: TrackDef | null = null;
  private musicTimer: number | null = null;
  private step = 0;
  private nextNoteTime = 0;
  private lookahead = 0.12;
  private padVoices: { osc: OscillatorNode; gain: GainNode }[] = [];
  private noiseBuf: AudioBuffer | null = null;
  private _volume = 0.35;
  private _sfxVolume = 0.6;
  private _enabled = true;
  private _sfxEnabled = true;
  // user-uploaded music: a plain <audio> element routed through the music bus.
  // Streaming instead of decoding the whole file into PCM keeps a 5-minute song from
  // allocating ~50 MB of AudioBuffer and blocking the main thread — that decode spike is
  // what made the animation stutter while a custom track was selected.
  private customEl: HTMLAudioElement | null = null;
  private customId: string | null = null;
  private customToken = 0;
  /**
   * User songs prepared for streaming, keyed by `custom:<id>`. The object URL is created once
   * from the data URL (base64 decoding a multi-megabyte string on every start would jank) and
   * revoked when the track is removed.
   */
  private customCache = new Map<string, { url: string; el: HTMLAudioElement; node: MediaElementAudioSourceNode }>();
  /** Bumped by stopMusic() so a start racing with a stop aborts instead of leaking sound. */
  private musicToken = 0;

  get supported(): boolean {
    return typeof window !== 'undefined' && Boolean(window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  }

  /** Create the context graph if needed (synchronous part of unlock). */
  private ensureCtx(): AudioContext | null {
    if (!this.supported) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this._enabled ? 1 : 0;
      this.master.connect(this.ctx.destination);
      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.value = this._volume;
      this.musicBus.connect(this.master);
      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = this._sfxVolume;
      this.sfxBus.connect(this.master);
      // shared noise buffer for percussive effects
      const len = Math.floor(this.ctx.sampleRate * 0.5);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    return this.ctx;
  }

  /**
   * Must be called from a user gesture at least once.
   * Awaits the context actually running, so scheduled audio is heard from the
   * very first frame instead of starting with a silent gap.
   */
  async unlock(): Promise<void> {
    const ctx = this.ensureCtx();
    if (ctx && ctx.state === 'suspended') {
      try { await ctx.resume(); } catch { /* stays suspended; audio will start on next gesture */ }
    }
  }

  setEnabled(v: boolean): void {
    this._enabled = v;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(v ? 1 : 0, this.ctx.currentTime, 0.05);
    if (!v) this.stopMusic();
  }
  get enabled(): boolean { return this._enabled; }

  setMusicVolume(v: number): void {
    this._volume = Math.max(0, Math.min(1, v));
    if (this.musicBus && this.ctx) this.musicBus.gain.setTargetAtTime(this._volume, this.ctx.currentTime, 0.05);
  }
  get musicVolume(): number { return this._volume; }

  setSfxVolume(v: number): void {
    this._sfxVolume = Math.max(0, Math.min(1, v));
    if (this.sfxBus && this.ctx) this.sfxBus.gain.setTargetAtTime(this._sfxVolume, this.ctx.currentTime, 0.05);
  }
  get sfxVolume(): number { return this._sfxVolume; }

  setSfxEnabled(v: boolean): void { this._sfxEnabled = v; }
  get sfxEnabled(): boolean { return this._sfxEnabled; }

  get currentTrack(): MusicTrackId { return this.track?.id ?? this.customId ?? 'none'; }

  /**
   * Start (or switch) background music. Pass 'none' to stop.
   * Built-in ids ('ambient' | 'pulse' | 'curious') play the generative soundtrack;
   * 'custom:<id>' plays the user-uploaded file whose data URL is passed as `customDataUrl`.
   * Resolves once audio is actually playing (context running, song decoded).
   */
  async startMusic(id: MusicTrackId, customDataUrl?: string): Promise<void> {
    if (!this.supported) return;
    if (id === 'none') { this.stopMusic(); return; }
    if (typeof id === 'string' && id.startsWith('custom:')) {
      await this.startCustomMusic(id, customDataUrl);
      return;
    }
    const def = MUSIC_TRACKS.find((t) => t.id === id) ?? MUSIC_TRACKS[0];
    if (this.track?.id === def.id && this.musicTimer !== null) return;
    this.stopMusic();
    if (!this._enabled) { this.track = def; return; }
    const token = ++this.musicToken;
    await this.unlock();
    if (token !== this.musicToken || !this.ctx) return; // stopped while resuming
    this.track = def;
    this.step = 0;
    this.nextNoteTime = this.ctx.currentTime + 0.05;
    this.padVoices = [];
    const tick = () => {
      if (!this.ctx || !this.track) return;
      const secondsPerBeat = 60 / this.track.bpm;
      const secondsPerStep = secondsPerBeat / 2; // 8th notes
      while (this.nextNoteTime < this.ctx.currentTime + this.lookahead) {
        this.scheduleStep(this.step, this.nextNoteTime, secondsPerStep);
        this.nextNoteTime += secondsPerStep;
        this.step++;
      }
    };
    tick();
    this.musicTimer = window.setInterval(tick, 50);
  }

  /**
   * Prepare a user-uploaded song for streaming: turn the data URL into an object URL once and
   * attach an <audio> element to the music bus. Call it ahead of time (when files are added or
   * the player opens) so playback starts without a hiccup.
   */
  prepareCustomTrack(id: string, dataUrl: string): { el: HTMLAudioElement; node: MediaElementAudioSourceNode } | null {
    const cached = this.customCache.get(id);
    if (cached) return cached;
    const ctx = this.ensureCtx();
    if (!ctx || !this.musicBus) return null;
    try {
      const url = dataUrlToObjectUrl(dataUrl);
      if (!url) return null;
      const el = new Audio();
      el.src = url;
      el.loop = true;
      el.preload = 'auto';
      // Stream, never decode the whole file into memory.
      const node = ctx.createMediaElementSource(el);
      node.connect(this.musicBus);
      const entry = { url, el, node };
      this.customCache.set(id, entry);
      return entry;
    } catch {
      return null;
    }
  }

  /** Forget a cached song (call when the user removes the track). */
  dropCustomTrack(id: string): void {
    const entry = this.customCache.get(id);
    if (!entry) return;
    if (this.customEl === entry.el) this.stopCustomSource();
    try { entry.el.pause(); } catch { /* ignore */ }
    try { entry.node.disconnect(); } catch { /* ignore */ }
    try { URL.revokeObjectURL(entry.url); } catch { /* ignore */ }
    this.customCache.delete(id);
  }

  /** Play a user-uploaded audio file (data URL) looped through the music bus. */
  async startCustomMusic(id: string, dataUrl?: string): Promise<void> {
    if (!this.supported || !(dataUrl || this.customCache.has(id))) return;
    if (this.customId === id && this.customEl && !this.customEl.paused) return; // already playing this track
    const token = ++this.customToken;
    this.stopGenerative();
    this.stopCustomSource();
    this.customId = id;
    const entry = this.customCache.get(id) ?? (dataUrl ? this.prepareCustomTrack(id, dataUrl) : null);
    if (token !== this.customToken || this.customId !== id) return; // superseded by a newer request
    if (!entry) { this.customId = null; return; } // unusable file: stay silent, don't break recording
    await this.unlock();
    if (token !== this.customToken || this.customId !== id) return;
    if (!this._enabled) return;
    this.playCustomElement(entry.el, entry.node);
  }

  private playCustomElement(el: HTMLAudioElement, node: MediaElementAudioSourceNode): void {
    if (!this.musicBus) return;
    this.stopCustomSource();
    try { node.connect(this.musicBus); } catch { /* already connected */ }
    el.currentTime = 0;
    const p = el.play();
    // A rejected play() (autoplay policy) must never break the animation.
    if (p && typeof p.catch === 'function') p.catch(() => undefined);
    this.customEl = el;
  }

  private stopCustomSource(): void {
    if (this.customEl) {
      try { this.customEl.pause(); } catch { /* already paused */ }
      this.customEl = null;
    }
  }

  private stopGenerative(): void {
    if (this.musicTimer !== null) { window.clearInterval(this.musicTimer); this.musicTimer = null; }
    const ctx = this.ctx;
    if (ctx) {
      this.padVoices.forEach(({ osc, gain }) => {
        try {
          gain.gain.cancelScheduledValues(ctx.currentTime);
          gain.gain.setTargetAtTime(0, ctx.currentTime, 0.3);
          osc.stop(ctx.currentTime + 1.2);
        } catch { /* already stopped */ }
      });
    }
    this.padVoices = [];
    this.track = null;
  }

  stopMusic(): void {
    this.musicToken++;
    this.customToken++;
    this.stopGenerative();
    this.stopCustomSource();
    this.customId = null;
  }

  private scheduleStep(step: number, time: number, stepDur: number): void {
    const ctx = this.ctx;
    const bus = this.musicBus;
    const t = this.track;
    if (!ctx || !bus || !t) return;
    const scale = t.scale;
    const bar = Math.floor(step / 8);
    const inBar = step % 8;
    // chord pad every bar: root, fifth, octave(+third alternately)
    if (inBar === 0) {
      const degree = [0, 3, 4, 1][bar % 4];
      const rootSemitone = scale[degree % scale.length] + 12 * Math.floor(degree / scale.length);
      const third = scale[(degree + 2) % scale.length] + 12 * Math.floor((degree + 2) / scale.length);
      const fifth = scale[(degree + 4) % scale.length] + 12 * Math.floor((degree + 4) / scale.length);
      const freqs = [rootSemitone, third, fifth, rootSemitone + 12].map((st) => t.root * Math.pow(2, st / 12) * 2);
      freqs.forEach((f, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.value = t.cutoff;
        osc.type = t.padWave;
        osc.frequency.value = f;
        osc.detune.value = (i - 1.5) * 4;
        gain.gain.setValueAtTime(0, time);
        gain.gain.linearRampToValueAtTime(0.045, time + stepDur * 2.5);
        gain.gain.setValueAtTime(0.045, time + stepDur * 6);
        gain.gain.linearRampToValueAtTime(0, time + stepDur * 8.4);
        osc.connect(filt).connect(gain).connect(bus);
        osc.start(time);
        osc.stop(time + stepDur * 8.6);
        this.padVoices.push({ osc, gain });
      });
      // trim old voices
      this.padVoices = this.padVoices.slice(-8);
    }
    // bass on beats 1 and 3
    if (inBar === 0 || inBar === 4) {
      const degree = [0, 3, 4, 1][bar % 4];
      const st = scale[degree % scale.length];
      this.pluck(ctx, bus, t.root * Math.pow(2, st / 12), time, 0.22, 0.5, 'sine', 220);
    }
    // lead melody: probabilistic, scale-locked
    const r = pseudoRandom(step * 7919 + bar * 104729 + t.id.length);
    if (r < t.density && inBar % 2 === 0 || r < t.density * 0.35) {
      const degIdx = Math.floor(pseudoRandom(step * 31 + 7) * scale.length);
      const octave = pseudoRandom(step * 13 + 3) < 0.3 ? 4 : 2;
      const st = scale[degIdx] + 12 * Math.floor(degIdx / scale.length);
      this.pluck(ctx, bus, t.root * Math.pow(2, st / 12) * octave, time, 0.16, 0.35, t.leadWave, 2400);
    }
  }

  private pluck(ctx: AudioContext, bus: GainNode, freq: number, time: number, dur: number, vol: number, wave: OscillatorType, cutoff: number): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(cutoff, time);
    filt.frequency.exponentialRampToValueAtTime(Math.max(120, cutoff * 0.25), time + dur);
    osc.type = wave;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(vol * 0.5, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, time + dur);
    osc.connect(filt).connect(gain).connect(bus);
    osc.start(time);
    osc.stop(time + dur + 0.05);
  }

  /** Short sound effect for a timeline event. */
  playSfx(kind: SfxKind): void {
    if (!this._enabled || !this._sfxEnabled) return;
    if (!this.supported) return;
    this.unlock();
    const ctx = this.ctx;
    const bus = this.sfxBus;
    if (!ctx || !bus) return;
    const t = ctx.currentTime;
    switch (kind) {
      case 'open': {
        // rising two-note chime
        this.blip(ctx, bus, 523.25, t, 0.09, 0.5);
        this.blip(ctx, bus, 783.99, t + 0.08, 0.14, 0.5);
        break;
      }
      case 'reopen': {
        this.blip(ctx, bus, 659.25, t, 0.1, 0.45);
        this.blip(ctx, bus, 987.77, t + 0.09, 0.16, 0.45);
        break;
      }
      case 'close': {
        // falling muted thud + descending tone
        this.noise(ctx, bus, t, 0.18, 0.35, 900);
        this.blip(ctx, bus, 311.13, t, 0.22, 0.4, 'triangle', 196);
        break;
      }
      case 'rename': {
        this.blip(ctx, bus, 880, t, 0.07, 0.35, 'sine', 880);
        this.blip(ctx, bus, 880, t + 0.1, 0.07, 0.35, 'sine', 880);
        break;
      }
      case 'relocate': {
        this.sweep(ctx, bus, 220, 440, t, 0.3, 0.4, 'sine');
        break;
      }
      case 'transfer': {
        this.blip(ctx, bus, 587.33, t, 0.08, 0.4);
        this.blip(ctx, bus, 880, t + 0.07, 0.08, 0.4);
        this.blip(ctx, bus, 1174.66, t + 0.14, 0.12, 0.4);
        break;
      }
      case 'align': {
        this.sweep(ctx, bus, 300, 180, t, 0.35, 0.3, 'triangle');
        break;
      }
      case 'shared': {
        this.sweep(ctx, bus, 180, 520, t, 0.45, 0.35, 'sine');
        break;
      }
      case 'note': {
        // soft two-note cue for a "Note" overview beat
        this.blip(ctx, bus, 659.25, t, 0.12, 0.35);
        this.blip(ctx, bus, 523.25, t + 0.12, 0.18, 0.35);
        break;
      }
    }
  }

  private blip(ctx: AudioContext, bus: GainNode, freq: number, time: number, dur: number, vol: number, wave: OscillatorType = 'sine', endFreq?: number): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(freq, time);
    if (endFreq && endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(endFreq, time + dur);
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(vol * 0.6, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
    osc.connect(gain).connect(bus);
    osc.start(time);
    osc.stop(time + dur + 0.03);
  }

  private sweep(ctx: AudioContext, bus: GainNode, from: number, to: number, time: number, dur: number, vol: number, wave: OscillatorType): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 1800;
    osc.type = wave;
    osc.frequency.setValueAtTime(from, time);
    osc.frequency.exponentialRampToValueAtTime(to, time + dur);
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(vol * 0.5, time + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
    osc.connect(filt).connect(gain).connect(bus);
    osc.start(time);
    osc.stop(time + dur + 0.05);
  }

  private noise(ctx: AudioContext, bus: GainNode, time: number, dur: number, vol: number, cutoff: number): void {
    if (!this.noiseBuf) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = cutoff;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol * 0.5, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(filt).connect(gain).connect(bus);
    src.start(time);
    src.stop(time + dur + 0.02);
  }

  private recDest: MediaStreamAudioDestinationNode | null = null;

  /**
   * A MediaStream carrying the engine's master output, to be mixed into a video recording.
   * Requires `unlock()` to have been called first; returns null when unavailable.
   */
  createRecordingStream(): MediaStream | null {
    if (!this.ctx || !this.master) return null;
    if (!this.recDest) {
      this.recDest = this.ctx.createMediaStreamDestination();
      this.master.connect(this.recDest);
    }
    return this.recDest.stream;
  }

  /** Stop routing audio to the recorder (keeps the speakers output intact). */
  releaseRecordingStream(): void {
    if (this.recDest && this.master) {
      try { this.master.disconnect(this.recDest); } catch { /* not connected */ }
    }
    this.recDest = null;
  }

  dispose(): void {
    this.stopMusic();
    if (this.ctx) void this.ctx.close().catch(() => undefined);
    this.ctx = null;
  }
}

/** Deterministic pseudo-random in [0,1) so the melody is stable between runs. */
function pseudoRandom(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/** One shared engine for the app. */
export const audioEngine = new AudioEngine();
