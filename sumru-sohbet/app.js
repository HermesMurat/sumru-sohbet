/**
 * Main Controller — Sumru Hanım Tek Tuşlu Sesli Sohbet PWA
 * - Default Warm Dark Mode (#1A1614) with Dark/Light toggle persisted in localStorage
 * - Speaking speed presets & slider (default 1.05x Akıcı) applied live to AudioEngine
 * - Automatic memory saving via Gemini Live `save_memory` function calling
 * - Server-VAD-only barge-in & silent 300ms auto-reconnect
 * - Instant live voice switching when family saves a new voiceName
 */

import { AudioEngine } from './audio-engine.js';
import {
  GeminiLiveClient,
  DEFAULT_EMBEDDED_API_KEY,
  DEFAULT_MODEL,
  ALLOWED_MODELS,
  DEFAULT_VOICE,
  ALLOWED_VOICES
} from './gemini-live.js';
import {
  buildSystemInstruction,
  DEFAULT_RESPONSE_LENGTH,
  ALLOWED_RESPONSE_LENGTHS,
  appendMemoryEntry,
  buildMemoryBackupJson,
  buildMemoryBackupTxt,
  mergeImportedMemories
} from './system-prompt.js';

const STORAGE_KEYS = {
  apiKey: 'sumru_gemini_api_key',
  memoryNotes: 'sumru_memory_notes',
  voiceName: 'sumru_voice_name',
  playbackRate: 'sumru_playback_rate',
  responseLength: 'sumru_response_length',
  model: 'sumru_live_model',
  theme: 'sumru_theme',
  settingsVersion: 'sumru_settings_version'
};

const CURRENT_SETTINGS_VERSION = '8';
const DEFAULT_PLAYBACK_RATE = 1.05;
const DEFAULT_THEME = 'dark';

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
const themeColorMeta = document.getElementById('themeColorMeta');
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
const themeSelect = document.getElementById('themeSelect');
const memoryNotesInput = document.getElementById('memoryNotesInput');
const exportJsonBtn = document.getElementById('exportJsonBtn');
const exportTxtBtn = document.getElementById('exportTxtBtn');
const importMemoryBtn = document.getElementById('importMemoryBtn');
const importMemoryInput = document.getElementById('importMemoryInput');
const memoryStatusMsg = document.getElementById('memoryStatusMsg');
const voiceSelect = document.getElementById('voiceSelect');
const rateInput = document.getElementById('rateInput');
const rateValueLabel = document.getElementById('rateValueLabel');
const speedPills = Array.from(document.querySelectorAll('.speed-pill'));
const responseLengthSelect = document.getElementById('responseLengthSelect');
const modelSelect = document.getElementById('modelSelect');

// Runtime State
let uiState = 'idle'; // 'idle' | 'connecting' | 'listening' | 'speaking'
let audioEngine = null;
let liveClient = null;
let wakeLock = null;
let noticeTimer = null;

// ============================================================================
// Theme Management (Warm Dark Mode Default, Zero Blue)
// ============================================================================

function applyTheme(theme) {
  const safeTheme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', safeTheme);
  if (themeColorMeta) {
    themeColorMeta.setAttribute('content', safeTheme === 'light' ? '#FAF6F0' : '#1A1614');
  }
}

// ============================================================================
// Settings Persistence, Migration & Speed Helpers (localStorage)
// ============================================================================

function migrateSettingsIfNeeded() {
  const version = localStorage.getItem(STORAGE_KEYS.settingsVersion);
  if (version !== CURRENT_SETTINGS_VERSION) {
    const savedRate = localStorage.getItem(STORAGE_KEYS.playbackRate);
    if (!savedRate || savedRate === '0.9' || savedRate === '0.90' || savedRate === '0.96') {
      localStorage.setItem(STORAGE_KEYS.playbackRate, DEFAULT_PLAYBACK_RATE.toFixed(2));
    }
    const savedVoice = localStorage.getItem(STORAGE_KEYS.voiceName);
    if (!savedVoice || !ALLOWED_VOICES.includes(savedVoice)) {
      localStorage.setItem(STORAGE_KEYS.voiceName, DEFAULT_VOICE);
    }
    if (!localStorage.getItem(STORAGE_KEYS.theme)) {
      localStorage.setItem(STORAGE_KEYS.theme, DEFAULT_THEME);
    }
    if (!localStorage.getItem(STORAGE_KEYS.responseLength)) {
      localStorage.setItem(STORAGE_KEYS.responseLength, DEFAULT_RESPONSE_LENGTH);
    }
    // Seed default embedded API key if missing or blank
    if (!(localStorage.getItem(STORAGE_KEYS.apiKey) || '').trim() && DEFAULT_EMBEDDED_API_KEY) {
      localStorage.setItem(STORAGE_KEYS.apiKey, DEFAULT_EMBEDDED_API_KEY);
    }
    // Pin stable live audio model (migrates legacy gemini-4-live / older entries)
    localStorage.setItem(STORAGE_KEYS.model, DEFAULT_MODEL);
    localStorage.setItem(STORAGE_KEYS.settingsVersion, CURRENT_SETTINGS_VERSION);
  } else {
    // Guard against missing API key or unsupported model/voice even after migration
    if (!(localStorage.getItem(STORAGE_KEYS.apiKey) || '').trim() && DEFAULT_EMBEDDED_API_KEY) {
      localStorage.setItem(STORAGE_KEYS.apiKey, DEFAULT_EMBEDDED_API_KEY);
    }
    const currentModel = localStorage.getItem(STORAGE_KEYS.model);
    if (!currentModel || !ALLOWED_MODELS.includes(currentModel)) {
      localStorage.setItem(STORAGE_KEYS.model, DEFAULT_MODEL);
    }
    const currentVoice = localStorage.getItem(STORAGE_KEYS.voiceName);
    if (!currentVoice || !ALLOWED_VOICES.includes(currentVoice)) {
      localStorage.setItem(STORAGE_KEYS.voiceName, DEFAULT_VOICE);
    }
  }
}

migrateSettingsIfNeeded();

function loadSettings() {
  const rateRaw = parseFloat(
    localStorage.getItem(STORAGE_KEYS.playbackRate) || String(DEFAULT_PLAYBACK_RATE)
  );
  const playbackRate = Number.isFinite(rateRaw)
    ? Math.max(0.90, Math.min(1.15, rateRaw))
    : DEFAULT_PLAYBACK_RATE;

  const storedVoice = localStorage.getItem(STORAGE_KEYS.voiceName) || DEFAULT_VOICE;
  const voiceName = ALLOWED_VOICES.includes(storedVoice) ? storedVoice : DEFAULT_VOICE;

  const storedTheme = localStorage.getItem(STORAGE_KEYS.theme);
  const theme = storedTheme === 'light' ? 'light' : DEFAULT_THEME;

  const storedLength = localStorage.getItem(STORAGE_KEYS.responseLength) || DEFAULT_RESPONSE_LENGTH;
  const responseLength = ALLOWED_RESPONSE_LENGTHS.includes(storedLength)
    ? storedLength
    : DEFAULT_RESPONSE_LENGTH;

  const storedModel = localStorage.getItem(STORAGE_KEYS.model) || DEFAULT_MODEL;
  const model = ALLOWED_MODELS.includes(storedModel) ? storedModel : DEFAULT_MODEL;

  const storedApiKey = (localStorage.getItem(STORAGE_KEYS.apiKey) || '').trim();
  const apiKey = storedApiKey || DEFAULT_EMBEDDED_API_KEY;
  if (!storedApiKey && apiKey) {
    localStorage.setItem(STORAGE_KEYS.apiKey, apiKey);
  }

  return {
    apiKey,
    memoryNotes: localStorage.getItem(STORAGE_KEYS.memoryNotes) || '',
    voiceName,
    playbackRate,
    responseLength,
    model,
    theme
  };
}

function saveSettings({ apiKey, memoryNotes, voiceName, playbackRate, responseLength, model, theme }) {
  const safeApiKey = (apiKey || '').trim() || DEFAULT_EMBEDDED_API_KEY;
  const safeVoice = ALLOWED_VOICES.includes(voiceName) ? voiceName : DEFAULT_VOICE;
  const safeRate = Number.isFinite(playbackRate)
    ? Math.max(0.90, Math.min(1.15, playbackRate))
    : DEFAULT_PLAYBACK_RATE;
  const safeLength = ALLOWED_RESPONSE_LENGTHS.includes(responseLength)
    ? responseLength
    : DEFAULT_RESPONSE_LENGTH;
  const safeTheme = theme === 'light' ? 'light' : DEFAULT_THEME;

  localStorage.setItem(STORAGE_KEYS.apiKey, safeApiKey);
  localStorage.setItem(STORAGE_KEYS.memoryNotes, memoryNotes || '');
  localStorage.setItem(STORAGE_KEYS.voiceName, safeVoice);
  localStorage.setItem(STORAGE_KEYS.playbackRate, safeRate.toFixed(2));
  localStorage.setItem(STORAGE_KEYS.responseLength, safeLength);
  localStorage.setItem(STORAGE_KEYS.model, model || DEFAULT_MODEL);
  localStorage.setItem(STORAGE_KEYS.theme, safeTheme);
  localStorage.setItem(STORAGE_KEYS.settingsVersion, CURRENT_SETTINGS_VERSION);
}

function formatSpeedLabel(rate) {
  const num = Number(rate) || DEFAULT_PLAYBACK_RATE;
  let tag = 'Akıcı';
  if (num <= 0.94) tag = 'Yavaş';
  else if (num <= 1.02) tag = 'Normal';
  else if (num >= 1.12) tag = 'Hızlı';
  return `${num.toFixed(2)}x ${tag}`;
}

function syncSpeedControls(rate) {
  const clamped = Math.max(0.90, Math.min(1.15, Number(rate) || DEFAULT_PLAYBACK_RATE));
  const fixed = clamped.toFixed(2);
  rateInput.value = fixed;
  rateValueLabel.textContent = formatSpeedLabel(clamped);

  speedPills.forEach((btn) => {
    const pillRate = Number(btn.dataset.rate).toFixed(2);
    btn.classList.toggle('active', pillRate === fixed);
  });
}

function applySpeedLive(rate) {
  const clamped = Math.max(0.90, Math.min(1.15, Number(rate) || DEFAULT_PLAYBACK_RATE));
  syncSpeedControls(clamped);
  localStorage.setItem(STORAGE_KEYS.playbackRate, clamped.toFixed(2));
  if (audioEngine) {
    audioEngine.setPlaybackRate(clamped);
  }
}

/**
 * Appends an automatically extracted memory from `save_memory` tool calls
 * with a Turkish date stamp into localStorage (with deduplication) and updates the textarea live.
 */
function appendAutoMemory(memoryNote) {
  const existing = localStorage.getItem(STORAGE_KEYS.memoryNotes) || '';
  const { updatedText, added, entry } = appendMemoryEntry(existing, memoryNote);
  if (!added) return;

  localStorage.setItem(STORAGE_KEYS.memoryNotes, updatedText);
  memoryNotesInput.value = updatedText;
  console.info('Auto-saved memory:', entry);
}

function showMemoryStatus(message) {
  if (!memoryStatusMsg) return;
  memoryStatusMsg.textContent = message;
  memoryStatusMsg.hidden = false;
}

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getBackupDateSlug() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function populateSettingsForm() {
  const s = loadSettings();
  apiKeyInput.value = s.apiKey;
  themeSelect.value = s.theme;
  memoryNotesInput.value = s.memoryNotes;
  voiceSelect.value = s.voiceName;
  syncSpeedControls(s.playbackRate);
  responseLengthSelect.value = s.responseLength;
  modelSelect.value = s.model;
}

function openSettingsModal(hintMessage = '') {
  populateSettingsForm();
  if (memoryStatusMsg) {
    memoryStatusMsg.hidden = true;
    memoryStatusMsg.textContent = '';
  }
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

// Apply saved/default theme immediately on load
applyTheme(loadSettings().theme);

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
      return buildSystemInstruction(
        latest.memoryNotes,
        continuityContext,
        latest.responseLength
      );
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
      // Authoritative server-side barge-in -> stop playback immediately & return to Dinliyorum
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
    onSaveMemory: (memoryNote) => {
      appendAutoMemory(memoryNote);
    },
    onReconnecting: () => {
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

themeSelect.addEventListener('change', () => {
  const selected = themeSelect.value === 'light' ? 'light' : 'dark';
  applyTheme(selected);
  localStorage.setItem(STORAGE_KEYS.theme, selected);
});

rateInput.addEventListener('input', () => {
  applySpeedLive(parseFloat(rateInput.value));
});

speedPills.forEach((btn) => {
  btn.addEventListener('click', () => {
    applySpeedLive(parseFloat(btn.dataset.rate));
  });
});

exportJsonBtn.addEventListener('click', () => {
  const raw = memoryNotesInput.value;
  localStorage.setItem(STORAGE_KEYS.memoryNotes, raw);
  const jsonText = buildMemoryBackupJson(raw);
  downloadTextFile(
    `sumru-hafiza-${getBackupDateSlug()}.json`,
    jsonText,
    'application/json;charset=utf-8'
  );
  showMemoryStatus('Hafıza kütüphanesi .json dosyası olarak indirildi.');
});

exportTxtBtn.addEventListener('click', () => {
  const raw = memoryNotesInput.value;
  localStorage.setItem(STORAGE_KEYS.memoryNotes, raw);
  const txtContent = buildMemoryBackupTxt(raw);
  downloadTextFile(
    `sumru-hafiza-${getBackupDateSlug()}.txt`,
    txtContent,
    'text/plain;charset=utf-8'
  );
  showMemoryStatus('Hafıza kütüphanesi .txt dosyası olarak indirildi.');
});

importMemoryBtn.addEventListener('click', () => {
  importMemoryInput.value = '';
  importMemoryInput.click();
});

importMemoryInput.addEventListener('change', async () => {
  const file = importMemoryInput.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const { updatedText, addedCount, skippedCount } = mergeImportedMemories(
      memoryNotesInput.value,
      text
    );

    memoryNotesInput.value = updatedText;
    localStorage.setItem(STORAGE_KEYS.memoryNotes, updatedText);

    if (addedCount > 0) {
      showMemoryStatus(
        skippedCount > 0
          ? `${addedCount} yeni anı kütüphaneye eklendi (${skippedCount} mevcut kayıt korundu).`
          : `${addedCount} yeni anı kütüphaneye başarıyla yüklendi.`
      );
      if (liveClient && uiState !== 'idle') {
        const s = loadSettings();
        liveClient.reconnectWithSettings({
          apiKey: s.apiKey,
          model: s.model,
          voiceName: s.voiceName,
          buildInstruction: (continuityContext) =>
            buildSystemInstruction(updatedText, continuityContext, s.responseLength),
          voiceChanged: false
        });
      }
    } else {
      showMemoryStatus('Yedekteki tüm anılar zaten kütüphanede mevcut.');
    }
  } catch (err) {
    console.error('Memory restore error:', err);
    showMemoryStatus('Dosya okunamadı. Lütfen geçerli bir .json veya .txt yedeği seçin.');
  }
});

settingsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const prevSettings = loadSettings();

  const nextSettings = {
    apiKey: apiKeyInput.value.trim(),
    memoryNotes: memoryNotesInput.value,
    voiceName: voiceSelect.value,
    playbackRate: parseFloat(rateInput.value) || DEFAULT_PLAYBACK_RATE,
    responseLength: responseLengthSelect.value || DEFAULT_RESPONSE_LENGTH,
    model: modelSelect.value,
    theme: themeSelect.value === 'light' ? 'light' : 'dark'
  };
  saveSettings(nextSettings);
  applyTheme(nextSettings.theme);

  if (audioEngine) {
    audioEngine.setPlaybackRate(nextSettings.playbackRate);
  }

  closeSettingsModal();
  hideGentleNotice();

  // If a live WebSocket session is active, reconnect immediately so voice/length/notes/model take effect
  if (liveClient && uiState !== 'idle') {
    const voiceChanged = prevSettings.voiceName !== nextSettings.voiceName;
    const needsReconnect =
      voiceChanged ||
      prevSettings.responseLength !== nextSettings.responseLength ||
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
          buildSystemInstruction(
            nextSettings.memoryNotes,
            continuityContext,
            nextSettings.responseLength
          ),
        voiceChanged
      });
    }
  }
});

// ============================================================================
// PWA Service Worker Registration (Immediate Activation)
// ============================================================================

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Service Worker registration skipped:', err);
    });
  });
}
