/**
 * Gemini Multimodal Live API WebSocket Client (BidiGenerateContent)
 * - Direct WebSocket streaming: 16kHz PCM mono audio in, 24kHz PCM mono audio out
 * - Automatic model fallback if a preview/legacy model ID is unavailable
 * - Native server-side barge-in (interrupted) + gentle VAD tuned for elderly speech cadence
 */

const LIVE_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const DEFAULT_MODEL = 'models/gemini-2.5-flash-native-audio-latest';

export const FALLBACK_MODELS = [
  'models/gemini-2.5-flash-native-audio-latest',
  'models/gemini-2.5-flash-native-audio-preview-12-2025',
  'models/gemini-2.5-flash-native-audio',
  'models/gemini-2.0-flash-exp'
];

export class GeminiLiveClient {
  constructor({
    apiKey,
    model = DEFAULT_MODEL,
    voiceName = 'Sulafat',
    systemInstruction = '',
    onReady,
    onAudioChunk,
    onInterrupted,
    onTurnComplete,
    onError,
    onClose
  }) {
    this.apiKey = (apiKey || '').trim();
    this.preferredModel = model || DEFAULT_MODEL;
    this.voiceName = voiceName || 'Sulafat';
    this.systemInstruction = systemInstruction;

    this.onReady = onReady || (() => {});
    this.onAudioChunk = onAudioChunk || (() => {});
    this.onInterrupted = onInterrupted || (() => {});
    this.onTurnComplete = onTurnComplete || (() => {});
    this.onError = onError || (() => {});
    this.onClose = onClose || (() => {});

    this.ws = null;
    this.isSetupComplete = false;
    this.isManualClose = false;
    this.activeModel = this.preferredModel;
    this._attemptQueue = [];
  }

  connect() {
    this.isManualClose = false;
    this.isSetupComplete = false;

    // Build deduplicated fallback attempts: preferred model first (with VAD config, then minimal),
    // then other active Live audio models if preferred model is unavailable.
    const uniqueModels = [
      this.preferredModel,
      ...FALLBACK_MODELS.filter((m) => m !== this.preferredModel)
    ];

    this._attemptQueue = [];
    uniqueModels.forEach((modelName) => {
      this._attemptQueue.push({ model: modelName, includeRealtimeConfig: true });
      this._attemptQueue.push({ model: modelName, includeRealtimeConfig: false });
    });

    this._tryNextAttempt();
  }

  _tryNextAttempt() {
    if (this.isManualClose) return;

    const attempt = this._attemptQueue.shift();
    if (!attempt) {
      this.onError(new Error('Bağlantı kurulamadı. Lütfen API anahtarını ve internet bağlantısını kontrol edin.'));
      this.onClose({ code: 1006, reason: 'All model attempts exhausted' });
      return;
    }

    this.activeModel = attempt.model;
    this.isSetupComplete = false;

    const url = `${LIVE_WS_ENDPOINT}?key=${encodeURIComponent(this.apiKey)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws || this.isManualClose) {
        ws.close();
        return;
      }

      const setupPayload = this._buildSetupPayload(attempt.model, attempt.includeRealtimeConfig);
      ws.send(JSON.stringify(setupPayload));
    };

    ws.onmessage = async (event) => {
      if (this.ws !== ws || this.isManualClose) return;

      try {
        const rawText =
          event.data instanceof Blob
            ? await event.data.text()
            : typeof event.data === 'string'
              ? event.data
              : new TextDecoder().decode(event.data);

        const message = JSON.parse(rawText);
        this._handleServerMessage(message);
      } catch (err) {
        console.warn('Gemini Live message parse error:', err);
      }
    };

    ws.onerror = () => {
      // Actual error handling happens in onclose so we can inspect code/reason and retry cleanly
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;

      if (this.isManualClose) {
        this.onClose(event);
        return;
      }

      // If closed BEFORE setupComplete, check if it's an API key auth failure vs model/config mismatch
      if (!this.isSetupComplete) {
        const reasonLower = (event.reason || '').toLowerCase();
        const isAuthError =
          reasonLower.includes('api key') ||
          reasonLower.includes('permission') ||
          reasonLower.includes('unauthenticated') ||
          reasonLower.includes('quota');

        if (!isAuthError && this._attemptQueue.length > 0) {
          console.info(
            `Gemini Live setup retry (code=${event.code}, model=${attempt.model}, vad=${attempt.includeRealtimeConfig}):`,
            event.reason
          );
          // Skip minimal retry for same model if model itself is not found
          if (reasonLower.includes('not found') || reasonLower.includes('not supported')) {
            this._attemptQueue = this._attemptQueue.filter((a) => a.model !== attempt.model);
          }
          this._tryNextAttempt();
          return;
        }

        const friendlyError = isAuthError
          ? 'API anahtarı doğrulanamadı. Aile ayarlarından kontrol edin.'
          : event.reason || 'Sesli bağlantı başlatılamadı.';
        this.onError(new Error(friendlyError));
      }

      this.onClose(event);
    };
  }

  _buildSetupPayload(modelName, includeRealtimeConfig) {
    const normalizedModel = modelName.startsWith('models/') ? modelName : `models/${modelName}`;

    const setup = {
      model: normalizedModel,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: this.voiceName
            }
          }
        }
      },
      systemInstruction: {
        parts: [{ text: this.systemInstruction }]
      }
    };

    if (includeRealtimeConfig) {
      // Generous end-of-speech silence window (1100ms) so Sumru Hanım can pause calmly mid-sentence
      // without being interrupted, while START_OF_ACTIVITY_INTERRUPTS enables gentle barge-in.
      setup.realtimeInputConfig = {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
          endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
          prefixPaddingMs: 200,
          silenceDurationMs: 1100
        },
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS'
      };
    }

    return { setup };
  }

  _handleServerMessage(message) {
    if (message.setupComplete !== undefined) {
      this.isSetupComplete = true;
      this.onReady(this.activeModel);
      this._sendGentleOpeningCue();
      return;
    }

    const serverContent = message.serverContent;
    if (!serverContent) return;

    // Server detected Sumru Hanım speaking (barge-in)
    if (serverContent.interrupted) {
      this.onInterrupted();
    }

    const parts = serverContent.modelTurn?.parts;
    if (Array.isArray(parts)) {
      for (const part of parts) {
        const inlineData = part.inlineData;
        if (
          inlineData &&
          inlineData.data &&
          (!inlineData.mimeType || inlineData.mimeType.startsWith('audio/pcm'))
        ) {
          this.onAudioChunk(inlineData.data);
        }
      }
    }

    if (serverContent.turnComplete) {
      this.onTurnComplete();
    }
  }

  /**
   * Invisible cue right after connection opens so the companion warmly greets Sumru Hanım
   * without making her wait in silence.
   */
  _sendGentleOpeningCue() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const hour = new Date().getHours();
    let timeHint = 'gün';
    if (hour >= 5 && hour < 12) timeHint = 'sabah';
    else if (hour >= 12 && hour < 18) timeHint = 'öğleden sonra';
    else timeHint = 'akşam';

    const greetingPrompt =
      `Sumru Hanım sohbeti az önce başlattı (şu an ${timeHint} vakti). ` +
      `Ona çok yumuşak, yavaş ve sıcak bir sesle "Merhaba Sumru Hanım" diyerek içten bir selam ver, ` +
      `hemen ardından tek bir kısa ve huzurlu gözlem paylaş (soru sorma, mavi renkten veya Türk kahvesinden bahsetme) ve sözü ona bırak.`;

    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [
            {
              role: 'user',
              parts: [{ text: greetingPrompt }]
            }
          ],
          turnComplete: true
        }
      })
    );
  }

  /**
   * Streams 16kHz 16-bit PCM mono audio Base64 chunks in real time.
   */
  sendAudioPcmBase64(base64Pcm) {
    if (!this.isSetupComplete || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    // Legacy 2.0-flash-exp expects mediaChunks; 2.5+ native audio accepts audio (and mediaChunks)
    const isLegacy20 = this.activeModel.includes('gemini-2.0');
    const payload = isLegacy20
      ? {
          realtimeInput: {
            mediaChunks: [
              {
                mimeType: 'audio/pcm;rate=16000',
                data: base64Pcm
              }
            ]
          }
        }
      : {
          realtimeInput: {
            audio: {
              mimeType: 'audio/pcm;rate=16000',
              data: base64Pcm
            }
          }
        };

    this.ws.send(JSON.stringify(payload));
  }

  disconnect() {
    this.isManualClose = true;
    this.isSetupComplete = false;
    this._attemptQueue = [];

    if (this.ws) {
      try {
        this.ws.close(1000, 'User ended conversation');
      } catch (_) {}
      this.ws = null;
    }
  }
}
