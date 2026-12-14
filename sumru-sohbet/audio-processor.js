/**
 * AudioWorkletProcessor for Sumru Hanım Voice Companion
 * Captures mono microphone audio, downsamples to 16kHz 16-bit PCM,
 * and posts low-latency 50ms (800-sample) chunks + RMS level to the main thread.
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.chunkSamples = 800; // 50ms at 16kHz (low latency + exact 150ms = 3 chunks barge-in)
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
      for (let i = 0; i < channel.length; i++) {
        this._pushSample(channel[i]);
      }
    } else {
      while (this.resamplePos < channel.length) {
        const idx = Math.floor(this.resamplePos);
        const frac = this.resamplePos - idx;
        const s0 = idx >= 0 ? channel[idx] : this.lastSample;
        const s1 = idx + 1 < channel.length ? channel[idx + 1] : s0;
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
