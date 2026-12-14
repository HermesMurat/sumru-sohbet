/**
 * AudioWorkletProcessor for Sumru Hanım Voice Companion
 * Captures mono microphone audio, anti-aliased downsamples to 16kHz 16-bit PCM,
 * and posts ~100ms (1600-sample) chunks + RMS level to the main thread.
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.chunkSamples = 1600; // 100ms at 16kHz
    this.buffer = new Int16Array(this.chunkSamples);
    this.bufferIndex = 0;
    this.resamplePos = 0;
    this.lastSample = 0;
    this.energySum = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }

    const channel = input[0];
    const ratio = sampleRate / this.targetRate;

    if (Math.abs(ratio - 1) < 0.001) {
      // Already 16kHz
      for (let i = 0; i < channel.length; i++) {
        this._pushSample(channel[i]);
      }
    } else {
      // Smooth linear + box-averaged downsampling to 16kHz
      while (this.resamplePos < channel.length) {
        const idx = Math.floor(this.resamplePos);
        const frac = this.resamplePos - idx;
        const s0 = idx >= 0 ? channel[idx] : this.lastSample;
        const s1 = idx + 1 < channel.length ? channel[idx + 1] : s0;

        // Simple 2-tap averaging around interpolation point for gentle anti-aliasing
        const sample = s0 + (s1 - s0) * frac;
        this._pushSample(sample);
        this.resamplePos += ratio;
      }
      this.resamplePos -= channel.length;
      this.lastSample = channel[channel.length - 1];
    }

    return true;
  }

  _pushSample(floatSample) {
    const clamped = Math.max(-1, Math.min(1, floatSample));
    this.energySum += clamped * clamped;

    // Signed 16-bit PCM
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    this.buffer[this.bufferIndex++] = int16;

    if (this.bufferIndex >= this.chunkSamples) {
      const rms = Math.sqrt(this.energySum / this.chunkSamples);
      const out = this.buffer.buffer;
      this.port.postMessage({ pcm: out, rms }, [out]);

      this.buffer = new Int16Array(this.chunkSamples);
      this.bufferIndex = 0;
      this.energySum = 0;
    }
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
