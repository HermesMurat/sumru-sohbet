/**
 * Web Audio Engine for Sumru Hanım Voice Companion
 * - Hardware AEC / Noise Suppression / AGC at 16kHz mono
 * - Continuous full-duplex mic streaming (NEVER muted while AI speaks)
 * - Instant barge-in: stops all AudioBufferSourceNodes & resets nextStartTime
 *   on server `interrupted` OR local voice RMS > 0.035 sustained for 150ms
 * - Smooth 24kHz PCM playback at playbackRate = 0.96 with soft warmth & limiter
 */

const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;
const CHUNK_DURATION_MS = 50; // 800 samples @ 16kHz = 50ms
const BARGE_IN_RMS_THRESHOLD = 0.035;
const BARGE_IN_HOLD_MS = 150;

export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

export function base64ToFloat32Array(base64) {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(len / 2);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export class AudioEngine {
  constructor({
    playbackRate = 0.96,
    onPcmChunk,
    onPlaybackStateChange,
    onAudioLevel,
    onLocalBargeIn
  } = {}) {
    this.playbackRate = playbackRate;
    this.onPcmChunk = onPcmChunk || (() => {});
    this.onPlaybackStateChange = onPlaybackStateChange || (() => {});
    this.onAudioLevel = onAudioLevel || (() => {});
    this.onLocalBargeIn = onLocalBargeIn || (() => {});

    this.audioCtx = null;
    this.mediaStream = null;
    this.sourceNode = null;
    this.workletNode = null;
    this.scriptNode = null;
    this.silentSink = null;

    // Playback conditioning chain
    this.warmthFilter = null;
    this.softCompressor = null;
    this.masterGain = null;
    this.outputAnalyser = null;
    this.currentTurnGain = null;

    this.activeSources = new Set();
    this.nextStartTime = 0;
    this.isPlaying = false;
    this.isCapturing = false;
    this.bargeInDurationMs = 0;
    this.rafId = null;
    this.outputData = null;

    // ScriptProcessor fallback state (50ms = 800 samples)
    this._fallbackPos = 0;
    this._fallbackBuf = new Int16Array(800);
    this._fallbackIdx = 0;
    this._fallbackEnergy = 0;
  }

  setPlaybackRate(rate) {
    const clamped = Math.max(0.84, Math.min(1.08, Number(rate) || 0.96));
    this.playbackRate = clamped;
  }

  /**
   * Must be invoked synchronously inside a user tap/click handler (iOS Safari requirement).
   */
  async initContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      this.audioCtx = new AudioCtx({ latencyHint: 'interactive' });
      this._buildPlaybackChain();
    }
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }
  }

  _buildPlaybackChain() {
    const ctx = this.audioCtx;

    // Gentle warmth filter to avoid harsh high-frequency sibilance
    this.warmthFilter = ctx.createBiquadFilter();
    this.warmthFilter.type = 'lowpass';
    this.warmthFilter.frequency.value = 7600;
    this.warmthFilter.Q.value = 0.6;

    // Soft dynamics limiter to prevent sudden loud peaks
    this.softCompressor = ctx.createDynamicsCompressor();
    this.softCompressor.threshold.value = -18;
    this.softCompressor.knee.value = 18;
    this.softCompressor.ratio.value = 4;
    this.softCompressor.attack.value = 0.01;
    this.softCompressor.release.value = 0.22;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.94;

    this.outputAnalyser = ctx.createAnalyser();
    this.outputAnalyser.fftSize = 256;
    this.outputAnalyser.smoothingTimeConstant = 0.72;
    this.outputData = new Uint8Array(this.outputAnalyser.frequencyBinCount);

    this.warmthFilter.connect(this.softCompressor);
    this.softCompressor.connect(this.masterGain);
    this.masterGain.connect(this.outputAnalyser);
    this.outputAnalyser.connect(ctx.destination);

    this._createFreshTurnGain();
  }

  _createFreshTurnGain() {
    if (!this.audioCtx || !this.warmthFilter) return;
    const gain = this.audioCtx.createGain();
    gain.gain.setValueAtTime(1.0, this.audioCtx.currentTime);
    gain.connect(this.warmthFilter);
    this.currentTurnGain = gain;
  }

  async startCapture() {
    await this.initContext();

    // Hardware acoustic echo cancellation, noise suppression, AGC at 16kHz mono
    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate: INPUT_SAMPLE_RATE,
        channelCount: 1
      }
    });

    this.sourceNode = this.audioCtx.createMediaStreamSource(this.mediaStream);

    // Silent sink keeps capture active on Safari without feeding mic into speakers
    this.silentSink = this.audioCtx.createGain();
    this.silentSink.gain.value = 0;
    this.silentSink.connect(this.audioCtx.destination);

    if (this.audioCtx.audioWorklet && window.isSecureContext) {
      try {
        await this.audioCtx.audioWorklet.addModule('./audio-processor.js');
        this.workletNode = new AudioWorkletNode(this.audioCtx, 'pcm-capture-processor');
        this.workletNode.port.onmessage = (event) => {
          if (!this.isCapturing) return;
          const { pcm, rms } = event.data;
          this._handleCapturedPcm(pcm, rms);
        };
        this.sourceNode.connect(this.workletNode);
        this.workletNode.connect(this.silentSink);
      } catch (err) {
        console.warn('AudioWorklet fallback to ScriptProcessorNode:', err);
        this._setupScriptProcessorFallback();
      }
    } else {
      this._setupScriptProcessorFallback();
    }

    this.isCapturing = true;
    this._startOutputMeterLoop();
  }

  _setupScriptProcessorFallback() {
    const bufferSize = 2048;
    this.scriptNode = this.audioCtx.createScriptProcessor(bufferSize, 1, 1);
    const ratio = this.audioCtx.sampleRate / INPUT_SAMPLE_RATE;

    this.scriptNode.onaudioprocess = (event) => {
      if (!this.isCapturing) return;
      const input = event.inputBuffer.getChannelData(0);

      while (this._fallbackPos < input.length) {
        const idx = Math.floor(this._fallbackPos);
        const frac = this._fallbackPos - idx;
        const s0 = input[idx];
        const s1 = idx + 1 < input.length ? input[idx + 1] : s0;
        const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
        this._fallbackEnergy += sample * sample;
        this._fallbackBuf[this._fallbackIdx++] =
          sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);

        if (this._fallbackIdx >= 800) {
          const rms = Math.sqrt(this._fallbackEnergy / 800);
          const copy = this._fallbackBuf.buffer.slice(0);
          this._handleCapturedPcm(copy, rms);
          this._fallbackIdx = 0;
          this._fallbackEnergy = 0;
        }
        this._fallbackPos += ratio;
      }
      this._fallbackPos -= input.length;
    };

    this.sourceNode.connect(this.scriptNode);
    this.scriptNode.connect(this.silentSink);
  }

  _handleCapturedPcm(pcmBuffer, rms) {
    // Full-duplex: NEVER mute or pause mic packets while AI is speaking.
    // Always stream 16kHz PCM to WebSocket so server VAD reacts immediately.
    if (!this.isPlaying) {
      const normalized = Math.min(1, rms * 6.5);
      this.onAudioLevel(normalized, 'input');
      this.bargeInDurationMs = 0;
    } else {
      // Local barge-in detector: RMS > 0.035 sustained for 150ms -> immediate stop
      if (rms > BARGE_IN_RMS_THRESHOLD) {
        this.bargeInDurationMs += CHUNK_DURATION_MS;
        if (this.bargeInDurationMs >= BARGE_IN_HOLD_MS) {
          this.bargeInDurationMs = 0;
          this.stopPlaybackImmediately();
          this.onLocalBargeIn();
        }
      } else {
        this.bargeInDurationMs = 0;
      }
    }

    const base64 = arrayBufferToBase64(pcmBuffer);
    this.onPcmChunk(base64);
  }

  /**
   * Queue a 24kHz 16-bit PCM mono Base64 chunk for smooth, continuous playback.
   */
  enqueuePcmBase64(base64) {
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }

    const floatSamples = base64ToFloat32Array(base64);
    if (floatSamples.length === 0) return;

    const buffer = this.audioCtx.createBuffer(1, floatSamples.length, OUTPUT_SAMPLE_RATE);
    buffer.copyToChannel(floatSamples, 0);

    const now = this.audioCtx.currentTime;
    const startingNewUtterance = this.nextStartTime <= now + 0.015 || this.activeSources.size === 0;

    if (startingNewUtterance) {
      // Tight 30ms jitter cushion + gentle 18ms de-click fade-in for crisp responsiveness
      this.nextStartTime = now + 0.03;
      if (!this.currentTurnGain) {
        this._createFreshTurnGain();
      } else {
        const g = this.currentTurnGain.gain;
        g.cancelScheduledValues(now);
        g.setValueAtTime(0.001, now);
        g.linearRampToValueAtTime(1.0, this.nextStartTime + 0.018);
      }
    }

    const source = this.audioCtx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.playbackRate;
    source.connect(this.currentTurnGain);

    const startTime = this.nextStartTime;
    const effectiveDuration = buffer.duration / this.playbackRate;
    this.nextStartTime = startTime + effectiveDuration;

    this.activeSources.add(source);
    if (!this.isPlaying) {
      this.isPlaying = true;
      this.onPlaybackStateChange(true);
    }

    source.onended = () => {
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch (_) {}

      if (this.activeSources.size === 0 && this.isPlaying) {
        this.isPlaying = false;
        this.onPlaybackStateChange(false);
        this.onAudioLevel(0, 'output');
      }
    };

    source.start(startTime);
  }

  /**
   * Immediately stops every queued/playing AudioBufferSourceNode, resets nextStartTime,
   * and returns immediately to listening state (real-time barge-in).
   */
  stopPlaybackImmediately() {
    if (!this.audioCtx) return;

    const oldGain = this.currentTurnGain;
    const sourcesToStop = Array.from(this.activeSources);

    this.activeSources.clear();
    this.nextStartTime = 0;
    this.bargeInDurationMs = 0;

    // Immediately stop and detach all queued AudioBufferSourceNodes
    for (const src of sourcesToStop) {
      src.onended = null;
      try {
        src.stop();
      } catch (_) {}
      try {
        src.disconnect();
      } catch (_) {}
    }

    if (oldGain) {
      try {
        oldGain.disconnect();
      } catch (_) {}
    }

    // Prepare a clean gain node ready for the next model response
    this._createFreshTurnGain();

    if (this.isPlaying) {
      this.isPlaying = false;
      this.onPlaybackStateChange(false);
      this.onAudioLevel(0, 'output');
    }
  }

  _startOutputMeterLoop() {
    const tick = () => {
      if (!this.isCapturing) return;
      if (this.isPlaying && this.outputAnalyser && this.outputData) {
        this.outputAnalyser.getByteTimeDomainData(this.outputData);
        let sum = 0;
        for (let i = 0; i < this.outputData.length; i++) {
          const v = (this.outputData[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / this.outputData.length);
        this.onAudioLevel(Math.min(1, rms * 4.5), 'output');
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stopAll() {
    this.isCapturing = false;
    this.bargeInDurationMs = 0;

    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.stopPlaybackImmediately();

    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch (_) {}
      this.workletNode = null;
    }

    if (this.scriptNode) {
      try {
        this.scriptNode.onaudioprocess = null;
        this.scriptNode.disconnect();
      } catch (_) {}
      this.scriptNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch (_) {}
      this.sourceNode = null;
    }

    if (this.silentSink) {
      try {
        this.silentSink.disconnect();
      } catch (_) {}
      this.silentSink = null;
    }

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }

    this.onAudioLevel(0, 'idle');
  }
}
