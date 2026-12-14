/**
 * Gemini Multimodal Live API WebSocket Client (BidiGenerateContent)
 * - Direct WebSocket streaming: 16kHz PCM mono in, 24kHz PCM mono out
 * - Fast VAD tuning: START_SENSITIVITY_HIGH, END_SENSITIVITY_MEDIUM, silenceDurationMs=450
 * - Real-time barge-in: activityHandling = START_OF_ACTIVITY_INTERRUPTS
 * - Dynamic voiceName bound to setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig
 * - Silent 300ms auto-reconnect on unexpected drop with session continuity context in setup
 */

const LIVE_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const DEFAULT_MODEL = 'models/gemini-2.5-flash-native-audio-latest';
export const DEFAULT_VOICE = 'Aoede';
export const ALLOWED_VOICES = ['Aoede', 'Kore', 'Leda', 'Charon'];

export const FALLBACK_MODELS = [
  'models/gemini-2.5-flash-native-audio-latest',
  'models/gemini-2.5-flash-native-audio-preview-12-2025',
  'models/gemini-2.5-flash-native-audio',
  'models/gemini-2.0-flash-exp'
];

const AUTO_RECONNECT_DELAY_MS = 300;
const MAX_CONSECUTIVE_RECONNECT_FAILURES = 6;

export class GeminiLiveClient {
  constructor({
    apiKey,
    model = DEFAULT_MODEL,
    voiceName = DEFAULT_VOICE,
    buildInstruction,
    onReady,
    onAudioChunk,
    onInterrupted,
    onTurnComplete,
    onReconnecting,
    onError,
    onClose
  }) {
    this.apiKey = (apiKey || '').trim();
    this.preferredModel = model || DEFAULT_MODEL;
    this.voiceName = ALLOWED_VOICES.includes(voiceName) ? voiceName : DEFAULT_VOICE;
    this.buildInstruction =
      typeof buildInstruction === 'function' ? buildInstruction : () => '';

    this.onReady = onReady || (() => {});
    this.onAudioChunk = onAudioChunk || (() => {});
    this.onInterrupted = onInterrupted || (() => {});
    this.onTurnComplete = onTurnComplete || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onError = onError || (() => {});
    this.onClose = onClose || (() => {});

    this.ws = null;
    this.isSetupComplete = false;
    this.isManualClose = false;
    this.hadSuccessfulSetup = false;
    this.activeModel = this.preferredModel;

    this._attemptQueue = [];
    this._reconnectTimer = null;
    this._consecutiveReconnectFailures = 0;

    // Lightweight conversation state for seamless 300ms auto-reconnect context
    this._sessionStartedAt = Date.now();
    this._turnCount = 0;
    this._recentSnippets = [];
    this._pendingConnectMode = 'initial'; // 'initial' | 'reconnect' | 'voice_switch'
  }

  connect(mode = 'initial') {
    this._clearReconnectTimer();
    this.isManualClose = false;
    this.isSetupComplete = false;
    this._pendingConnectMode = mode;

    if (mode === 'initial') {
      this._sessionStartedAt = Date.now();
      this._turnCount = 0;
      this._recentSnippets = [];
      this.hadSuccessfulSetup = false;
      this._consecutiveReconnectFailures = 0;
    }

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

  /**
   * Immediately closes current socket and reconnects with updated voice/model/notes
   * so voice changes are audible right away without dropping the microphone.
   */
  reconnectWithSettings({ apiKey, model, voiceName, buildInstruction, voiceChanged = false }) {
    this._clearReconnectTimer();

    if (apiKey !== undefined) this.apiKey = (apiKey || '').trim();
    if (model !== undefined) this.preferredModel = model || DEFAULT_MODEL;
    if (voiceName !== undefined) {
      this.voiceName = ALLOWED_VOICES.includes(voiceName) ? voiceName : DEFAULT_VOICE;
    }
    if (typeof buildInstruction === 'function') {
      this.buildInstruction = buildInstruction;
    }

    // Close existing socket without triggering unexpected-drop handler
    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      this.isSetupComplete = false;
      oldWs.onopen = null;
      oldWs.onmessage = null;
      oldWs.onerror = null;
      oldWs.onclose = null;
      try {
        oldWs.close(1000, 'Reconnecting with updated settings');
      } catch (_) {}
    }

    this._consecutiveReconnectFailures = 0;
    this.connect(voiceChanged ? 'voice_switch' : 'reconnect');
  }

  _tryNextAttempt() {
    if (this.isManualClose) return;

    const attempt = this._attemptQueue.shift();
    if (!attempt) {
      if (this.hadSuccessfulSetup && this._consecutiveReconnectFailures < MAX_CONSECUTIVE_RECONNECT_FAILURES) {
        this._scheduleSilentReconnect();
        return;
      }

      this.onError(
        new Error('Bağlantı kurulamadı. Lütfen API anahtarını ve internet bağlantısını kontrol edin.')
      );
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
        try {
          ws.close();
        } catch (_) {}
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
      // Handled cleanly in onclose where close code & reason are available
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;

      if (this.isManualClose) {
        this.onClose(event);
        return;
      }

      const reasonLower = (event.reason || '').toLowerCase();
      const isAuthError =
        reasonLower.includes('api key') ||
        reasonLower.includes('permission') ||
        reasonLower.includes('unauthenticated') ||
        reasonLower.includes('quota');

      // Case 1: Unexpected disconnect AFTER session was already live -> silent 300ms auto-reconnect
      if (this.isSetupComplete || (this.hadSuccessfulSetup && !isAuthError && this._attemptQueue.length === 0)) {
        this.isSetupComplete = false;
        this._scheduleSilentReconnect();
        return;
      }

      // Case 2: Setup handshake failed -> try fallback model/config if not an auth error
      if (!isAuthError && this._attemptQueue.length > 0) {
        console.info(
          `Gemini Live setup retry (code=${event.code}, model=${attempt.model}, vad=${attempt.includeRealtimeConfig}):`,
          event.reason
        );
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
      this.onClose(event);
    };
  }

  _scheduleSilentReconnect() {
    if (this.isManualClose) return;

    this._consecutiveReconnectFailures += 1;
    if (this._consecutiveReconnectFailures > MAX_CONSECUTIVE_RECONNECT_FAILURES) {
      this.onError(new Error('Bağlantı kesildi. Tekrar bağlanmak için daireye dokunabilirsiniz.'));
      this.onClose({ code: 1006, reason: 'Max auto-reconnect attempts reached' });
      return;
    }

    console.info(
      `Gemini Live silent auto-reconnect #${this._consecutiveReconnectFailures} in ${AUTO_RECONNECT_DELAY_MS}ms...`
    );
    this.onReconnecting(this._consecutiveReconnectFailures);

    this._clearReconnectTimer();
    this._reconnectTimer = setTimeout(() => {
      if (!this.isManualClose) {
        this.connect('reconnect');
      }
    }, AUTO_RECONNECT_DELAY_MS);
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _buildContinuityNote() {
    if (this._pendingConnectMode === 'initial') {
      return '';
    }

    const elapsedMin = Math.max(1, Math.round((Date.now() - this._sessionStartedAt) / 60000));
    const lines = [
      `Sumru Hanım ile sohbet zaten devam ediyor (~${elapsedMin} dk, ${this._turnCount} konuşma turu geçti).`,
      this._pendingConnectMode === 'voice_switch'
        ? 'Ses tonu ayarı az önce güncellendi; yeniden baştan tanışma yapma, sıcak ve doğal biçimde kaldığın yerden devam et.'
        : 'Bağlantı anlık yenilendi; kesinlikle baştan tanışma veya yeniden uzun selamlaşma yapma, kaldığın yerden sakin ve doğal şekilde dinleyip sohbete devam et.'
    ];

    if (this._recentSnippets.length > 0) {
      lines.push(`Son konuşulan başlıklar: ${this._recentSnippets.slice(-3).join(' | ')}`);
    }

    return lines.join('\n');
  }

  _buildSetupPayload(modelName, includeRealtimeConfig) {
    const normalizedModel = modelName.startsWith('models/') ? modelName : `models/${modelName}`;
    const continuityNote = this._buildContinuityNote();
    const systemInstructionText = this.buildInstruction(continuityNote);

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
        parts: [{ text: systemInstructionText }]
      }
    };

    if (includeRealtimeConfig) {
      // Fast, responsive turn-taking & instant server-side barge-in
      setup.realtimeInputConfig = {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
          endOfSpeechSensitivity: 'END_SENSITIVITY_MEDIUM',
          prefixPaddingMs: 120,
          silenceDurationMs: 450
        },
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS'
      };
    }

    return { setup };
  }

  _handleServerMessage(message) {
    if (message.setupComplete !== undefined) {
      this.isSetupComplete = true;
      this.hadSuccessfulSetup = true;
      this._consecutiveReconnectFailures = 0;

      const mode = this._pendingConnectMode;
      this.onReady({ model: this.activeModel, voiceName: this.voiceName, mode });

      if (mode === 'initial') {
        this._sendGentleOpeningCue();
      } else if (mode === 'voice_switch') {
        this._sendVoiceSwitchCue();
      }
      // On silent 'reconnect', do NOT re-greet; seamlessly keep listening from where we left off.
      return;
    }

    const serverContent = message.serverContent;
    if (!serverContent) return;

    // Server detected user speech (barge-in) -> immediately stop audio queue
    if (serverContent.interrupted) {
      this.onInterrupted();
    }

    // Capture any lightweight text/transcription snippets if provided for reconnect continuity
    const inputText = serverContent.inputTranscription?.text?.trim();
    if (inputText) this._rememberSnippet(`Sumru: ${inputText}`);
    const outputText = serverContent.outputTranscription?.text?.trim();
    if (outputText) this._rememberSnippet(`Dost: ${outputText}`);

    const parts = serverContent.modelTurn?.parts;
    if (Array.isArray(parts)) {
      for (const part of parts) {
        if (part.text && part.text.trim()) {
          this._rememberSnippet(part.text.trim());
        }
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
      this._turnCount += 1;
      this.onTurnComplete();
    }
  }

  _rememberSnippet(text) {
    const clean = text.replace(/\s+/g, ' ').slice(0, 120);
    if (!clean) return;
    this._recentSnippets.push(clean);
    if (this._recentSnippets.length > 5) {
      this._recentSnippets.shift();
    }
  }

  _sendGentleOpeningCue() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const hour = new Date().getHours();
    let timeHint = 'gün';
    if (hour >= 5 && hour < 12) timeHint = 'sabah';
    else if (hour >= 12 && hour < 18) timeHint = 'öğleden sonra';
    else timeHint = 'akşam';

    const greetingPrompt =
      `Sumru Hanım sohbeti az önce başlattı (${timeHint} vakti). ` +
      `"Merhaba Sumru Hanım" diye sıcak bir selam verip tek kısa, huzurlu gözlem paylaş (soru sorma) ve sözü ona bırak.`;

    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text: greetingPrompt }] }],
          turnComplete: true
        }
      })
    );
  }

  _sendVoiceSwitchCue() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const cue =
      'Aile ses ayarını güncelledi. Sumru Hanım\'a tek kısa ve yumuşak cümleyle "Sizi dinliyorum Sumru Hanım, buyurun devam edelim." gibi sıcak bir geçiş yap (soru sorma).';

    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text: cue }] }],
          turnComplete: true
        }
      })
    );
  }

  /**
   * Streams 16kHz 16-bit PCM mono audio Base64 chunks continuously (full-duplex).
   */
  sendAudioPcmBase64(base64Pcm) {
    if (!this.isSetupComplete || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }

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
    this._clearReconnectTimer();
    this._attemptQueue = [];

    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, 'User ended conversation');
      } catch (_) {}
    }
  }
}
