/**
 * Main Controller — Sumru Hanım Tek Tuşlu Sesli Sohbet PWA
 * - Zero visible chat logs or text stream on the main screen
 * - Real-time full-duplex barge-in & silent 300ms auto-reconnect
 * - Instant live voice switching when family saves a new voiceName
 * - Screen Wake Lock during active calls & localStorage settings
 */

import { AudioEngine } from './audio-engine.js';
import {
  GeminiLiveClient,
  DEFAULT_MODEL,
  DEFAULT_VOICE,
  ALLOWED_VOICES
} from './gemini-live.js';
import { buildSystemInstruction } from './system-prompt.js';

const STORAGE_KEYS = {
  apiKey: 'sumru_gemini_api_key',
  memoryNotes: 'sumru_memory_notes',
  voiceName: 'sumru_voice_name',
  playbackRate: 'sumru_playback_rate',
  model: 'sumru_live_model',
  settingsVersion: 'sumru_settings_version'
};

const CURRENT_SETTINGS_VERSION = '2';
const DEFAULT_PLAYBACK_RATE = 0.96;

const STATE_LABELS = {
  idle: 'Sohbete<br>Başla',
  connecting: 'Hazırlanıyor...',
  listening: 'Dinliyorum',
  speaking: 'Konuşuyor'
};

const STATE_ARIA = {
  idle: 'Sohbete Başla',
  connecting: 'Sohbet hazırlanıyor',
  listening: 'Dinliyorum, bitirmek için dokunun',
  speaking: 'Konuşuyor, sözünü kesmek için konuşabilir veya bitirmek için dokunabilirsiniz'
};

// DOM Elements
const orbWrapper = document.getElementById('orbWrapper');
const talkBtn = document.getElementById('talkBtn');
const orbLabel = document.getElementById('orbLabel');
const gentleNotice = document.getElementById('gentleNotice');

const settingsBtn = document.getElementById('settingsBtn');
const settingsModal = document.getElementById('settingsModal');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');
const settingsForm = document.getElementById('settingsForm');
const settingsHint = document.getElementById('settingsHint');
const apiKeyInput = document.getElementById('apiKeyInput');
const toggleKeyBtn = document.getElementById('toggleKeyBtn');
const memoryNotesInput = document.getElementById('memoryNotesInput');
const voiceSelect = document.getElementById('voiceSelect');
const rateInput = document.getElementById('rateInput');
const rateValueLabel = document.getElementById('rateValueLabel');
const modelSelect = document.getElementById('modelSelect');

// Runtime State
let uiState = 'idle'; // 'idle' | 'connecting' | 'listening' | 'speaking'
let audioEngine = null;
let liveClient = null;
let wakeLock = null;
let noticeTimer = null;

// ============================================================================
// Settings Persistence & Migration (localStorage)
// ============================================================================

function migrateSettingsIfNeeded() {
  const version = localStorage.getItem(STORAGE_KEYS.settingsVersion);
  if (version !== CURRENT_SETTINGS_VERSION) {
    // Upgrade legacy v1 default (0.90) to smoother 0.96 if still at old default
    if (localStorage.getItem(STORAGE_KEYS.playbackRate) === '0.9' ||
        localStorage.getItem(STORAGE_KEYS.playbackRate) === '0.90') {
      localStorage.setItem(STORAGE_KEYS.playbackRate, String(DEFAULT_PLAYBACK_RATE));
    }
    const savedVoice = localStorage.getItem(STORAGE_KEYS.voiceName);
    if (savedVoice && !ALLOWED_VOICES.includes(savedVoice)) {
      localStorage.setItem(STORAGE_KEYS.voiceName, DEFAULT_VOICE);
    }
    localStorage.setItem(STORAGE_KEYS.settingsVersion, CURRENT_SETTINGS_VERSION);
  }
}

migrateSettingsIfNeeded();

function loadSettings() {
  const rateRaw = parseFloat(
    localStorage.getItem(STORAGE_KEYS.playbackRate) || String(DEFAULT_PLAYBACK_RATE)
  );
  const playbackRate = Number.isFinite(rateRaw)
    ? Math.max(0.85, Math.min(1.05, rateRaw))
    : DEFAULT_PLAYBACK_RATE;

  const storedVoice = localStorage.getItem(STORAGE_KEYS.voiceName) || DEFAULT_VOICE;
  const voiceName = ALLOWED_VOICES.includes(storedVoice) ? storedVoice : DEFAULT_VOICE;

  return {
    apiKey: (localStorage.getItem(STORAGE_KEYS.apiKey) || '').trim(),
    memoryNotes: localStorage.getItem(STORAGE_KEYS.memoryNotes) || '',
    voiceName,
    playbackRate,
    model: localStorage.getItem(STORAGE_KEYS.model) || DEFAULT_MODEL
  };
}

function saveSettings({ apiKey, memoryNotes, voiceName, playbackRate, model }) {
  const safeVoice = ALLOWED_VOICES.includes(voiceName) ? voiceName : DEFAULT_VOICE;
  const safeRate = Number.isFinite(playbackRate) ? playbackRate : DEFAULT_PLAYBACK_RATE;

  localStorage.setItem(STORAGE_KEYS.apiKey, (apiKey || '').trim());
  localStorage.setItem(STORAGE_KEYS.memoryNotes, memoryNotes || '');
  localStorage.setItem(STORAGE_KEYS.voiceName, safeVoice);
  localStorage.setItem(STORAGE_KEYS.playbackRate, safeRate.toFixed(2));
  localStorage.setItem(STORAGE_KEYS.model, model || DEFAULT_MODEL);
  localStorage.setItem(STORAGE_KEYS.settingsVersion, CURRENT_SETTINGS_VERSION);
}

function populateSettingsForm() {
  const s = loadSettings();
  apiKeyInput.value = s.apiKey;
  memoryNotesInput.value = s.memoryNotes;
  voiceSelect.value = s.voiceName;
  rateInput.value = s.playbackRate.toFixed(2);
  rateValueLabel.textContent = `${s.playbackRate.toFixed(2)}x`;
  modelSelect.value = s.model;
}

function openSettingsModal(hintMessage = '') {
  populateSettingsForm();
  if (hintMessage) {
    settingsHint.textContent = hintMessage;
    settingsHint.hidden = false;
  } else {
    settingsHint.hidden = true;
    settingsHint.textContent = '';
  }
  settingsModal.hidden = false;
}

function closeSettingsModal() {
  settingsModal.hidden = true;
  apiKeyInput.type = 'password';
  toggleKeyBtn.textContent = 'Göster';
}

// ============================================================================
// UI State & Gentle Feedback
// ============================================================================

function setUiState(nextState) {
  uiState = nextState;
  orbWrapper.className = `orb-wrapper state-${nextState}`;
  orbLabel.innerHTML = STATE_LABELS[nextState] || STATE_LABELS.idle;
  talkBtn.setAttribute('aria-label', STATE_ARIA[nextState] || STATE_ARIA.idle);

  if (nextState === 'idle' || nextState === 'connecting') {
    orbWrapper.style.setProperty('--audio-scale', '1');
  }
}

function showGentleNotice(message, durationMs = 5500) {
  if (noticeTimer) clearTimeout(noticeTimer);
  gentleNotice.textContent = message;
  gentleNotice.hidden = false;
  noticeTimer = setTimeout(() => {
    gentleNotice.hidden = true;
  }, durationMs);
}

function hideGentleNotice() {
  if (noticeTimer) clearTimeout(noticeTimer);
  gentleNotice.hidden = true;
}

// ============================================================================
// Screen Wake Lock (Keep tablet/phone awake while Sumru Hanım chats)
// ============================================================================

async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    }
  } catch (_) {}
}

async function releaseWakeLock() {
  try {
    if (wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (_) {
    wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && uiState !== 'idle') {
    acquireWakeLock();
  }
});

// ============================================================================
// Voice Conversation Lifecycle
// ============================================================================

async function startConversation() {
  const settings = loadSettings();

  if (!settings.apiKey) {
    openSettingsModal('İlk kullanım için lütfen Gemini API anahtarını buraya girip kaydedin.');
    return;
  }

  hideGentleNotice();
  setUiState('connecting');

  // Create/resume AudioEngine inside the user click gesture (critical for iOS Safari)
  audioEngine = new AudioEngine({
    playbackRate: settings.playbackRate,
    onPcmChunk: (base64Pcm) => {
      if (liveClient) {
        liveClient.sendAudioPcmBase64(base64Pcm);
      }
    },
    onPlaybackStateChange: (isPlaying) => {
      if (uiState === 'idle' || uiState === 'connecting') return;
      setUiState(isPlaying ? 'speaking' : 'listening');
    },
    onAudioLevel: (level) => {
      if (uiState === 'listening' || uiState === 'speaking') {
        const scale = 1 + Math.min(0.18, level * 0.18);
        orbWrapper.style.setProperty('--audio-scale', scale.toFixed(3));
      }
    },
    onLocalBargeIn: () => {
      // Local RMS > 0.035 for 150ms already stopped audio queue -> switch UI to Dinliyorum immediately
      if (uiState !== 'idle') {
        setUiState('listening');
      }
    }
  });

  try {
    await audioEngine.initContext();
    await audioEngine.startCapture();
  } catch (err) {
    console.error('Microphone error:', err);
    stopConversation();
    showGentleNotice('Mikrofon izni gerekiyor. Lütfen tarayıcıdan mikrofon iznini onaylayın.');
    return;
  }

  await acquireWakeLock();

  liveClient = new GeminiLiveClient({
    apiKey: settings.apiKey,
    model: settings.model,
    voiceName: settings.voiceName,
    buildInstruction: (continuityContext) => {
      const latest = loadSettings();
      return buildSystemInstruction(latest.memoryNotes, continuityContext);
    },
    onReady: ({ model, voiceName, mode }) => {
      console.info(`Gemini Live ready (mode=${mode}, model=${model}, voice=${voiceName})`);
      if (uiState !== 'speaking') {
        setUiState('listening');
      }
    },
    onAudioChunk: (base64Pcm24k) => {
      if (audioEngine) {
        audioEngine.enqueuePcmBase64(base64Pcm24k);
      }
    },
    onInterrupted: () => {
      // Server-side barge-in -> stop all AudioBufferSourceNodes & switch immediately to Dinliyorum
      if (audioEngine) {
        audioEngine.stopPlaybackImmediately();
      }
      if (uiState !== 'idle') {
        setUiState('listening');
      }
    },
    onTurnComplete: () => {
      // Audio queue finishes naturally and fires onPlaybackStateChange(false) -> 'listening'
    },
    onReconnecting: () => {
      // Keep UI calmly in listening state so 300ms silent reconnect is invisible to Sumru Hanım
      if (audioEngine) {
        audioEngine.stopPlaybackImmediately();
      }
      if (uiState !== 'idle') {
        setUiState('listening');
      }
    },
    onError: (err) => {
      console.error('Gemini Live error:', err);
      const msg = err?.message || 'Bağlantı kurulamadı.';
      stopConversation();
      showGentleNotice(msg, 6500);
    },
    onClose: () => {
      if (uiState !== 'idle') {
        stopConversation();
      }
    }
  });

  liveClient.connect('initial');
}

function stopConversation() {
  if (liveClient) {
    const client = liveClient;
    liveClient = null;
    client.disconnect();
  }

  if (audioEngine) {
    const engine = audioEngine;
    audioEngine = null;
    engine.stopAll();
  }

  releaseWakeLock();
  setUiState('idle');
}

// ============================================================================
// Event Listeners
// ============================================================================

talkBtn.addEventListener('click', () => {
  if (uiState === 'idle') {
    startConversation();
  } else {
    stopConversation();
  }
});

settingsBtn.addEventListener('click', () => {
  openSettingsModal();
});

closeSettingsBtn.addEventListener('click', closeSettingsModal);

settingsModal.addEventListener('click', (event) => {
  if (event.target === settingsModal) {
    closeSettingsModal();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !settingsModal.hidden) {
    closeSettingsModal();
  }
});

toggleKeyBtn.addEventListener('click', () => {
  const isHidden = apiKeyInput.type === 'password';
  apiKeyInput.type = isHidden ? 'text' : 'password';
  toggleKeyBtn.textContent = isHidden ? 'Gizle' : 'Göster';
});

rateInput.addEventListener('input', () => {
  const val = parseFloat(rateInput.value);
  rateValueLabel.textContent = `${val.toFixed(2)}x`;
});

settingsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const prevSettings = loadSettings();

  const nextSettings = {
    apiKey: apiKeyInput.value.trim(),
    memoryNotes: memoryNotesInput.value,
    voiceName: voiceSelect.value,
    playbackRate: parseFloat(rateInput.value) || DEFAULT_PLAYBACK_RATE,
    model: modelSelect.value
  };
  saveSettings(nextSettings);

  if (audioEngine) {
    audioEngine.setPlaybackRate(nextSettings.playbackRate);
  }

  closeSettingsModal();
  hideGentleNotice();

  // If a live WebSocket session is active, immediately reconnect with the updated voice/settings
  // so the voice difference is heard right away.
  if (liveClient && uiState !== 'idle') {
    const voiceChanged = prevSettings.voiceName !== nextSettings.voiceName;
    const needsReconnect =
      voiceChanged ||
      prevSettings.model !== nextSettings.model ||
      prevSettings.apiKey !== nextSettings.apiKey ||
      prevSettings.memoryNotes !== nextSettings.memoryNotes;

    if (needsReconnect) {
      if (audioEngine) {
        audioEngine.stopPlaybackImmediately();
      }
      setUiState('listening');
      liveClient.reconnectWithSettings({
        apiKey: nextSettings.apiKey,
        model: nextSettings.model,
        voiceName: nextSettings.voiceName,
        buildInstruction: (continuityContext) =>
          buildSystemInstruction(nextSettings.memoryNotes, continuityContext),
        voiceChanged
      });
    }
  }
});

// ============================================================================
// PWA Service Worker Registration
// ============================================================================

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Service Worker registration skipped:', err);
    });
  });
}
