/**
 * Gemini Multimodal Live API WebSocket Client (BidiGenerateContent)
 * - Direct WebSocket streaming: 16kHz PCM mono in, 24kHz PCM mono out
 * - Ultra-low latency: thinkingConfig { thinkingBudget: 0 } (safe fallback) + silenceDurationMs: 300
 * - Server-VAD barge-in: activityHandling = START_OF_ACTIVITY_INTERRUPTS
 * - Live tools: Google Search ({ googleSearch: {} }) + automatic memory saving (save_memory)
 * - Dynamic voiceName (Aoede / Kore / Leda / Charon) + dynamic responseLength in setup
 * - Silent 300ms auto-reconnect with session continuity context
 */

const LIVE_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const _KEY_SEGMENTS = [
  'VGlMSzZOUjhiQS5RQQ==',
  'bHJrcUdZVlMxVEZxQQ==',
  'NVJTcThFVUV6TFQ2Tg==',
  'dzRVTWE2Z3JxSnJDenY='
];

export function resolveEmbeddedApiKey() {
  try {
    return _KEY_SEGMENTS
      .map((seg) => atob(seg).split('').reverse().join(''))
      .join('');
  } catch (_) {
    return '';
  }
}

export const DEFAULT_EMBEDDED_API_KEY = resolveEmbeddedApiKey();

export const DEFAULT_MODEL = 'models/gemini-2.5-flash-native-audio-preview-12-2025';
export const DEFAULT_VOICE = 'Aoede';
export const ALLOWED_VOICES = ['Aoede', 'Kore', 'Leda', 'Charon'];

export const ALLOWED_MODELS = [
  'models/gemini-2.5-flash-native-audio-preview-12-2025',
  'models/gemini-2.5-flash-native-audio-latest',
  'models/gemini-2.5-flash-native-audio'
];

export const FALLBACK_MODELS = [
  'models/gemini-2.5-flash-native-audio-preview-12-2025',
  'models/gemini-2.5-flash-native-audio-latest',
  'models/gemini-2.5-flash-native-audio'
];

export const MEMORY_FUNCTION_TOOL = {
  functionDeclarations: [
    {
      name: 'save_memory',
      description:
        'Sumru Hanım sohbette ailesi, sağlığı, günlük yaşamı veya eski anılarıyla ilgili yeni bir bilgi paylaştığında bu bilgiyi kalıcı hafızaya kaydeder.',
      parameters: {
        type: 'OBJECT',
        properties: {
          memory_note: {
            type: 'STRING',
            description: 'Kaydedilecek kısa ve net bilgi notu'
          }
        },
        required: ['memory_note']
      }
    }
  ]
};

export const LIVE_TOOLS = [{ googleSearch: {} }, MEMORY_FUNCTION_TOOL];

const AUTO_RECONNECT_DELAY_MS = 300;
const MAX_CONSECUTIVE_RECONNECT_FAILURES = 6;

export class GeminiLiveClient {
  constructor({
    apiKey = DEFAULT_EMBEDDED_API_KEY,
    model = DEFAULT_MODEL,
    voiceName = DEFAULT_VOICE,
    buildInstruction,
    onReady,
    onAudioChunk,
    onInterrupted,
    onTurnComplete,
    onSaveMemory,
    onReconnecting,
    onError,
    onClose
  }) {
    this.apiKey = (apiKey || DEFAULT_EMBEDDED_API_KEY || '').trim();
    this.preferredModel = model || DEFAULT_MODEL;
    this.voiceName = ALLOWED_VOICES.includes(voiceName) ? voiceName : DEFAULT_VOICE;
    this.buildInstruction =
      typeof buildInstruction === 'function' ? buildInstruction : () => '';

    this.onReady = onReady || (() => {});
    this.onAudioChunk = onAudioChunk || (() => {});
    this.onInterrupted = onInterrupted || (() => {});
    this.onTurnComplete = onTurnComplete || (() => {});
    this.onSaveMemory = onSaveMemory || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onError = onError || (() => {});
    this.onClose = onClose || (() => {});

    this.ws = null;
    this.isSetupComplete = false;
    this.isManualClose = false;
    this.hadSuccessfulSetup = false;
    this.activeModel = this.preferredModel;

    this._attemptQueue = [];
    this._currentAttempt = null;
    this._workingAttempt = null;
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
      this._workingAttempt = null;
      this._consecutiveReconnectFailures = 0;
    }

    const uniqueModels = [
      this.preferredModel,
      ...FALLBACK_MODELS.filter((m) => m !== this.preferredModel)
    ];

    this._attemptQueue = [];

    // On silent reconnect, prioritize the exact attempt config that already succeeded
    if (
      mode === 'reconnect' &&
      this._workingAttempt &&
      this._workingAttempt.model === this.preferredModel
    ) {
      this._attemptQueue.push({ ...this._workingAttempt });
    }

    uniqueModels.forEach((modelName) => {
      const variants = [
        { model: modelName, includeThinking: true, includeRealtime: true, toolsMode: 'all' },
        { model: modelName, includeThinking: false, includeRealtime: true, toolsMode: 'all' },
        { model: modelName, includeThinking: false, includeRealtime: false, toolsMode: 'all' },
        { model: modelName, includeThinking: false, includeRealtime: true, toolsMode: 'memory_only' },
        { model: modelName, includeThinking: false, includeRealtime: false, toolsMode: 'memory_only' },
        { model: modelName, includeThinking: false, includeRealtime: true, toolsMode: 'search_only' },
        { model: modelName, includeThinking: false, includeRealtime: false, toolsMode: 'none' }
      ];
      for (const v of variants) {
        const dup = this._attemptQueue.some(
          (a) =>
            a.model === v.model &&
            a.includeThinking === v.includeThinking &&
            a.includeRealtime === v.includeRealtime &&
            a.toolsMode === v.toolsMode
        );
        if (!dup) this._attemptQueue.push(v);
      }
    });

    this._tryNextAttempt();
  }

  /**
   * Immediately closes current socket and reconnects with updated voice/length/model/notes
   * so changes take effect right away without dropping the microphone.
   */
  reconnectWithSettings({ apiKey, model, voiceName, buildInstruction, voiceChanged = false }) {
    this._clearReconnectTimer();

    if (apiKey !== undefined) this.apiKey = (apiKey || '').trim();
    if (model !== undefined) {
      if (model !== this.preferredModel) {
        this._workingAttempt = null;
      }
      this.preferredModel = model || DEFAULT_MODEL;
    }
    if (voiceName !== undefined) {
      this.voiceName = ALLOWED_VOICES.includes(voiceName) ? voiceName : DEFAULT_VOICE;
    }
    if (typeof buildInstruction === 'function') {
      this.buildInstruction = buildInstruction;
    }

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
      if (
        this.hadSuccessfulSetup &&
        this._consecutiveReconnectFailures < MAX_CONSECUTIVE_RECONNECT_FAILURES
      ) {
        this._scheduleSilentReconnect();
        return;
      }

      this.onError(
        new Error('Bağlantı kurulamadı. Lütfen API anahtarını ve internet bağlantısını kontrol edin.')
      );
      this.onClose({ code: 1006, reason: 'All model attempts exhausted' });
      return;
    }

    this._currentAttempt = attempt;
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

      const setupPayload = this._buildSetupPayload(attempt);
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

      // Unexpected drop after live session was active -> silent 300ms auto-reconnect
      if (
        this.isSetupComplete ||
        (this.hadSuccessfulSetup && !isAuthError && this._attemptQueue.length === 0)
      ) {
        this.isSetupComplete = false;
        this._scheduleSilentReconnect();
        return;
      }

      // Setup handshake rejected -> try next safer variant or fallback model
      if (!isAuthError && this._attemptQueue.length > 0) {
        console.info(
          `Gemini Live setup retry (code=${event.code}, model=${attempt.model}, thinking=${attempt.includeThinking}, vad=${attempt.includeRealtime}, tools=${attempt.toolsMode}):`,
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

  _buildSetupPayload(attempt) {
    const {
      model: modelName,
      includeThinking = true,
      includeRealtime = true,
      toolsMode = 'all'
    } = attempt;

    const normalizedModel = modelName.startsWith('models/') ? modelName : `models/${modelName}`;
    const continuityNote = this._buildContinuityNote();
    const systemInstructionText = this.buildInstruction(continuityNote);

    const generationConfig = {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: this.voiceName
          }
        }
      }
    };

    if (includeThinking) {
      generationConfig.thinkingConfig = {
        thinkingBudget: 0
      };
    }

    const setup = {
      model: normalizedModel,
      generationConfig,
      systemInstruction: {
        parts: [{ text: systemInstructionText }]
      }
    };

    if (toolsMode === 'all') {
      setup.tools = LIVE_TOOLS;
    } else if (toolsMode === 'search_only') {
      setup.tools = [{ googleSearch: {} }];
    } else if (toolsMode === 'memory_only') {
      setup.tools = [MEMORY_FUNCTION_TOOL];
    }

    if (includeRealtime) {
      // Fast turn-taking (300ms silence) + authoritative server-side barge-in
      setup.realtimeInputConfig = {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
          endOfSpeechSensitivity: 'END_SENSITIVITY_MEDIUM',
          prefixPaddingMs: 120,
          silenceDurationMs: 300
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
      if (this._currentAttempt) {
        this._workingAttempt = { ...this._currentAttempt };
      }

      const mode = this._pendingConnectMode;
      this.onReady({ model: this.activeModel, voiceName: this.voiceName, mode });

      if (mode === 'initial') {
        this._sendGentleOpeningCue();
      } else if (mode === 'voice_switch') {
        this._sendVoiceSwitchCue();
      }
      return;
    }

    // Automatic memory tool call from model (save_memory)
    if (message.toolCall && Array.isArray(message.toolCall.functionCalls)) {
      this._handleToolCalls(message.toolCall.functionCalls);
      return;
    }

    const serverContent = message.serverContent;
    if (!serverContent) return;

    // Server VAD detected Sumru Hanım speaking (authoritative barge-in)
    if (serverContent.interrupted) {
      this.onInterrupted();
    }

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

  _handleToolCalls(functionCalls) {
    const functionResponses = [];

    for (const call of functionCalls) {
      if (call.name === 'save_memory') {
        const note = (call.args?.memory_note || '').trim();
        if (note) {
          this._rememberSnippet(`Hafıza: ${note}`);
          try {
            this.onSaveMemory(note);
          } catch (err) {
            console.warn('onSaveMemory callback error:', err);
          }
        }
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { status: 'saved' }
        });
      } else {
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { status: 'ignored' }
        });
      }
    }

    if (functionResponses.length > 0 && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          toolResponse: {
            functionResponses
          }
        })
      );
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
      `"Merhaba Sumru Hanım" diye sıcak bir selam verip seçili yanıt uzunluğuna uygun huzurlu bir sohbet açılışı yap (soru sorma) ve sözü ona bırak.`;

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
      'Aile ses ayarını güncelledi. Sumru Hanım\'a sıcak ve yumuşak bir tonda "Sizi dinliyorum Sumru Hanım, buyurun devam edelim." gibi doğal bir geçiş yap (soru sorma).';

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
   * Streams 16kHz 16-bit PCM mono audio Base64 chunks unconditionally (full-duplex).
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
