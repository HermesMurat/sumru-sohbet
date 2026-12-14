/**
 * Web Audio Engine for Sumru Hanım Voice Companion
 * - Captures microphone audio -> 16kHz 16-bit PCM mono -> Base64
 * - Plays 24kHz 16-bit PCM mono queue from Gemini Live API at gentle playbackRate (0.90)
 * - Soft warmth filter + DynamicsCompressor (no sudden loud spikes)
 * - Graceful 110ms fade-out on barge-in interruption
 */

const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;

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

export function base64ToInt16Array(base64) {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  // Explicitly parse little-endian 16-bit signed PCM
  const sampleCount = Math.floor(len / 2);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export class AudioEngine {
  constructor({ playbackRate = 0.90, onPcmChunk, onPlaybackStateChange, onAudioLevel, onLocalBargeIn } = {}) {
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

    // Playback audio chain
    this.warmthFilter = null;
    this.softCompressor = null;
    this.masterGain = null;
    this.outputAnalyser = null;
    this.currentTurnGain = null;

    this.activeSources = new Set();
    this.nextPlayTime = 0;
    this.isPlaying = false;
    this.isCapturing = false;
    this.bargeInFrames = 0;
    this.rafId = null;
    this.outputData = null;

    // ScriptProcessor fallback state
    this._fallbackPos = 0;
    this._fallbackBuf = new Int16Array(1600);
    this._fallbackIdx = 0;
    this._fallbackEnergy = 0;
  }

  setPlaybackRate(rate) {
    const clamped = Math.max(0.80, Math.min(1.05, Number(rate) || 0.90));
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

    // Gentle low-pass filter to soften harsh high frequencies for comfortable listening
    this.warmthFilter = ctx.createBiquadFilter();
    this.warmthFilter.type = 'lowpass';
    this.warmthFilter.frequency.value = 7200;
    this.warmthFilter.Q.value = 0.6;

    // Soft dynamics compressor to prevent sudden loud peaks
    this.softCompressor = ctx.createDynamicsCompressor();
    this.softCompressor.threshold.value = -18;
    this.softCompressor.knee.value = 20;
    this.softCompressor.ratio.value = 4;
    this.softCompressor.attack.value = 0.012;
    this.softCompressor.release.value = 0.25;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.92;

    this.outputAnalyser = ctx.createAnalyser();
    this.outputAnalyser.fftSize = 256;
    this.outputAnalyser.smoothingTimeConstant = 0.75;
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

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });

    this.sourceNode = this.audioCtx.createMediaStreamSource(this.mediaStream);

    // Silent sink keeps capture graph active on Safari without feeding mic back to speakers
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
    const bufferSize = 4096;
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

        if (this._fallbackIdx >= 1600) {
          const rms = Math.sqrt(this._fallbackEnergy / 1600);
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
    // Emit live mic level for listening visual animation when AI is not speaking
    if (!this.isPlaying) {
      const normalized = Math.min(1, rms * 6.5);
      this.onAudioLevel(normalized, 'input');
      this.bargeInFrames = 0;
    } else {
      // Conservative client-side barge-in assist (prevents speakerphone echo false triggers
      // while Gemini Live's native server-side VAD handles nuanced interruptions)
      if (rms > 0.11) {
        this.bargeInFrames++;
        if (this.bargeInFrames >= 4) {
          this.bargeInFrames = 0;
          this.stopPlaybackGracefully();
          this.onLocalBargeIn();
        }
      } else {
        this.bargeInFrames = Math.max(0, this.bargeInFrames - 1);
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

    const floatSamples = base64ToInt16Array(base64);
    if (floatSamples.length === 0) return;

    const buffer = this.audioCtx.createBuffer(1, floatSamples.length, OUTPUT_SAMPLE_RATE);
    buffer.copyToChannel(floatSamples, 0);

    const now = this.audioCtx.currentTime;
    const startingNewUtterance = this.nextPlayTime <= now + 0.02 || this.activeSources.size === 0;

    if (startingNewUtterance) {
      // Small 45ms jitter cushion + gentle 25ms fade-in so voice enters softly without pops
      this.nextPlayTime = now + 0.045;
      if (!this.currentTurnGain) {
        this._createFreshTurnGain();
      } else {
        const g = this.currentTurnGain.gain;
        g.cancelScheduledValues(now);
        g.setValueAtTime(0.001, now);
        g.linearRampToValueAtTime(1.0, this.nextPlayTime + 0.025);
      }
    }

    const source = this.audioCtx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.playbackRate;
    source.connect(this.currentTurnGain);

    const startTime = this.nextPlayTime;
    const effectiveDuration = buffer.duration / this.playbackRate;
    this.nextPlayTime = startTime + effectiveDuration;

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
   * Gently fades out currently playing AI speech over 110ms and clears the queue (barge-in).
   */
  stopPlaybackGracefully() {
    if (!this.audioCtx) return;

    const now = this.audioCtx.currentTime;
    const fadingGain = this.currentTurnGain;
    const sourcesToStop = Array.from(this.activeSources);

    this.activeSources.clear();
    this.nextPlayTime = 0;

    // Immediately prepare a fresh gain node for any future AI turn
    this._createFreshTurnGain();

    if (fadingGain && sourcesToStop.length > 0) {
      try {
        const g = fadingGain.gain;
        g.cancelScheduledValues(now);
        g.setValueAtTime(Math.max(0.001, g.value), now);
        g.linearRampToValueAtTime(0.0001, now + 0.11);
      } catch (_) {}

      sourcesToStop.forEach((src) => {
        src.onended = null;
        try {
          src.stop(now + 0.12);
        } catch (_) {}
      });

      setTimeout(() => {
        try {
          fadingGain.disconnect();
        } catch (_) {}
      }, 180);
    }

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
    this.bargeInFrames = 0;

    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.stopPlaybackGracefully();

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
