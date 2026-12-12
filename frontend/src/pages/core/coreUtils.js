// Shared helpers for Raghav's core screens (Talk, Phrase Cards, Alerts, History, Settings).
// Everything lives inside pages/core so no other team files need to change.
import { useEffect, useState } from 'react';
import gokulApi from '../../services/api';

/* ------------------------------------------------------------------ */
/* Adapter: maps the simple calls our screens use onto the real         */
/* services/api.js (Gokul's), which takes one { named: values } object. */
/* ------------------------------------------------------------------ */
let lastRecognition = { transcriptId: null, guessTexts: [] };

export const SOS_TEXTS = ['I need help right now!', 'मुझे तुरंत मदद चाहिए!'];

export const api = {
  // POST /api/recognize -> { transcript_id, guesses: [{ text, confidence }] }
  async recognizeSpeech(userId, audioBlob, language) {
    const res = await gokulApi.recognize({ audioBlob, language, userId });
    lastRecognition = {
      transcriptId: res?.transcript_id ?? null,
      guessTexts: (res?.guesses || []).map((g) => (typeof g === 'string' ? g : g.text)),
    };
    return res;
  },

  // POST /api/tts -> audio Blob, { audio_url }, or null (null = use browser voice)
  synthesizeSpeech(text, language, voice, speed) {
    return gokulApi.textToSpeech({ text, language, voice, speed });
  },

  // POST /api/alerts (urgent phrase) or /api/alerts/sos (SOS button) -> { ok, alert_id }
  sendAlert(userId, phraseText) {
    if (SOS_TEXTS.includes(phraseText)) {
      return gokulApi.sendSOS({ userId, name: getUserName(), message: phraseText });
    }
    return gokulApi.sendAlert({ userId, type: 'urgent', message: phraseText });
  },

  // Not in services/api.js yet – used only if Gokul adds it; otherwise updated on this device only.
  acknowledgeAlert(alertId) {
    if (typeof gokulApi.acknowledgeAlert === 'function') return gokulApi.acknowledgeAlert({ alertId });
    return Promise.resolve({ ok: true, local: true });
  },

  // GET /api/history -> { items: [{ id, text, language, was_correct, created_at }] }
  getHistory(userId) {
    return gokulApi.getHistory({ userId });
  },

  // Not in services/api.js yet – used only if Gokul adds it.
  deleteUserData(userId) {
    if (typeof gokulApi.deleteUserData === 'function') return gokulApi.deleteUserData({ userId });
    return Promise.resolve({ ok: true, local: true });
  },
};

// POST /api/feedback – tells the model which sentence was right so it learns.
function sendLearningFeedback(text, language) {
  const { transcriptId, guessTexts } = lastRecognition;
  if (!transcriptId) return; // phrase cards / SOS have no recording to learn from
  lastRecognition = { transcriptId: null, guessTexts: [] };
  gokulApi
    .confirmGuess({
      transcriptId,
      chosenText: text,
      wasCorrect: guessTexts.includes(text), // false when chosen via "None of these"
      userId: getUserId(),
      language,
    })
    .catch((err) => console.warn('confirmGuess failed', err));
}

/* ------------------------------------------------------------------ */
/* Local storage keys + events                                         */
/* ------------------------------------------------------------------ */
const PREFIX = 'vaaksetu.';
const SETTINGS_KEY = PREFIX + 'settings';
const HISTORY_KEY = PREFIX + 'history';
const ALERTS_KEY = PREFIX + 'alerts';

export const SETTINGS_EVENT = 'vaaksetu:settings';
export const HISTORY_EVENT = 'vaaksetu:history';
export const ALERTS_EVENT = 'vaaksetu:alerts';

export const DEFAULT_SETTINGS = { voice: 'female', speed: 1.0, language: 'en-IN' };

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value, eventName) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked – ignore for demo */
  }
  window.dispatchEvent(new Event(eventName));
}

/* ------------------------------------------------------------------ */
/* User                                                                */
/* ------------------------------------------------------------------ */
export function getUserId() {
  try {
    return localStorage.getItem(PREFIX + 'userId') || localStorage.getItem('userId') || 'demo-user';
  } catch {
    return 'demo-user';
  }
}

export function getUserName() {
  try {
    return localStorage.getItem(PREFIX + 'userName') || localStorage.getItem('userName') || 'User';
  } catch {
    return 'User';
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */
export const getSettings = () => ({ ...DEFAULT_SETTINGS, ...readJSON(SETTINGS_KEY, {}) });
export const saveSettings = (settings) => writeJSON(SETTINGS_KEY, settings, SETTINGS_EVENT);

/* ------------------------------------------------------------------ */
/* History (confirmed sentences)                                       */
/* ------------------------------------------------------------------ */
export const getLocalHistory = () => readJSON(HISTORY_KEY, []);

export function addHistory(text, language) {
  const entry = {
    id: `h-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text,
    language,
    timestamp: new Date().toISOString(),
    learned: true,
  };
  writeJSON(HISTORY_KEY, [entry, ...getLocalHistory()].slice(0, 300), HISTORY_EVENT);
  sendLearningFeedback(text, language);
  return entry;
}

/* ------------------------------------------------------------------ */
/* Caregiver alerts                                                    */
/* ------------------------------------------------------------------ */
export const getAlerts = () => readJSON(ALERTS_KEY, []);
const saveAlerts = (alerts) => writeJSON(ALERTS_KEY, alerts, ALERTS_EVENT);

export async function triggerAlert(text) {
  let alertId = `local-${Date.now()}`;
  try {
    const res = await api.sendAlert(getUserId(), text);
    const d = res?.data ?? res;
    alertId = d?.alertId ?? d?.alert_id ?? d?.id ?? alertId;
  } catch (err) {
    console.warn('sendAlert failed, keeping local alert only', err);
  }
  const alert = {
    id: String(alertId),
    text,
    from: getUserName(),
    timestamp: new Date().toISOString(),
    status: 'sent',
  };
  saveAlerts([alert, ...getAlerts()].slice(0, 100));
  return alert;
}

export async function markAlertAcknowledged(alertId) {
  try {
    await api.acknowledgeAlert(alertId);
  } catch (err) {
    console.warn('acknowledgeAlert failed, updating locally', err);
  }
  saveAlerts(
    getAlerts().map((a) =>
      a.id === alertId ? { ...a, status: 'acknowledged', ackAt: new Date().toISOString() } : a
    )
  );
}

/* ------------------------------------------------------------------ */
/* Delete everything stored on this device                             */
/* ------------------------------------------------------------------ */
export function clearAllLocalData() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(PREFIX))
      .forEach((k) => localStorage.removeItem(k));
  } catch {
    /* ignore */
  }
  [SETTINGS_EVENT, HISTORY_EVENT, ALERTS_EVENT].forEach((e) => window.dispatchEvent(new Event(e)));
}

/* ------------------------------------------------------------------ */
/* React hook: re-render when stored data changes                      */
/* (same tab via custom event, other tabs via 'storage', plus polling) */
/* ------------------------------------------------------------------ */
export function useStored(getter, eventName) {
  const [value, setValue] = useState(getter);
  useEffect(() => {
    const update = () => setValue(getter());
    window.addEventListener(eventName, update);
    window.addEventListener('storage', update);
    const timer = setInterval(update, 4000);
    return () => {
      window.removeEventListener(eventName, update);
      window.removeEventListener('storage', update);
      clearInterval(timer);
    };
  }, [getter, eventName]);
  return value;
}

/* ------------------------------------------------------------------ */
/* Urgency detection                                                   */
/* ------------------------------------------------------------------ */
const URGENT_WORDS = [
  'pain', 'hurt', 'help', 'emergency', 'breathe', 'chest', 'fell', 'fall',
  'dizzy', 'doctor', 'ambulance', 'bleeding', 'sos',
  'दर्द', 'मदद', 'बचाओ', 'सांस', 'साँस', 'सीने', 'डॉक्टर', 'गिर', 'चक्कर',
];

export const isUrgentText = (text = '') => {
  const t = text.toLowerCase();
  return URGENT_WORDS.some((w) => t.includes(w));
};

/* ------------------------------------------------------------------ */
/* Speech recognition response -> top 3 guesses                        */
/* ------------------------------------------------------------------ */
export function normalizeGuesses(res) {
  const d = res?.data ?? res;
  let list = Array.isArray(d)
    ? d
    : d?.guesses || d?.candidates || d?.results || d?.predictions || d?.alternatives || [];
  if (!list.length && (d?.text || d?.transcript)) list = [d];

  return list
    .map((g) =>
      typeof g === 'string'
        ? { text: g }
        : {
            text: g.text || g.transcript || g.sentence || g.phrase || '',
            confidence: g.confidence ?? g.score ?? g.probability,
            urgent: g.urgent ?? g.is_urgent,
          }
    )
    .filter((g) => g.text && g.text.trim())
    .map((g) => ({ ...g, text: g.text.trim(), urgent: g.urgent ?? isUrgentText(g.text) }))
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
    .slice(0, 3);
}

/* ------------------------------------------------------------------ */
/* Text to speech: backend TTS first, browser voice as fallback         */
/* ------------------------------------------------------------------ */
let currentAudio = null;

export function stopSpeaking() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

function toAudioSrc(res) {
  if (!res) return null;
  if (res instanceof Blob) return URL.createObjectURL(res);
  if (typeof res === 'string') {
    if (/^(https?:|blob:|data:)/.test(res)) return res;
    if (res.length > 200) return `data:audio/mpeg;base64,${res}`;
    return null;
  }
  const d = res.data ?? res;
  if (d instanceof Blob) return URL.createObjectURL(d);
  if (d.audio instanceof Blob) return URL.createObjectURL(d.audio);
  const url = d.audioUrl || d.audio_url || d.url;
  if (typeof url === 'string') return url;
  const b64 = d.audioBase64 || d.audio_base64 || d.audioContent || d.audio;
  if (typeof b64 === 'string' && b64.length > 200) {
    return b64.startsWith('data:') ? b64 : `data:audio/wav;base64,${b64}`;
  }
  return null;
}

function browserSpeak(text, language, voice, speed) {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window)) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = language;
    u.rate = speed;
    const voices = window.speechSynthesis
      .getVoices()
      .filter((v) => v.lang.replace('_', '-').toLowerCase().startsWith(language.slice(0, 2)));
    const wantMale = voice === 'male';
    const pick =
      voices.find((v) =>
        wantMale
          ? /male|ravi|hemant|madhur|prabhat/i.test(v.name) && !/female/i.test(v.name)
          : /female|heera|kalpana|swara|neerja|zira/i.test(v.name)
      ) || voices[0];
    if (pick) u.voice = pick;
    u.onend = resolve;
    u.onerror = resolve;
    window.speechSynthesis.speak(u);
  });
}

export async function speak(text, overrides = {}) {
  const s = { ...getSettings(), ...overrides };
  stopSpeaking();
  try {
    if (typeof api.synthesizeSpeech === 'function') {
      const res = await api.synthesizeSpeech(text, s.language, s.voice, s.speed);
      const src = toAudioSrc(res);
      if (src) {
        const audio = new Audio(src);
        audio.playbackRate = 1; // speed is already applied by the backend
        currentAudio = audio;
        await audio.play();
        return new Promise((resolve) => {
          audio.onended = resolve;
          audio.onerror = resolve;
        });
      }
    }
  } catch (err) {
    console.warn('Backend TTS unavailable, using browser voice', err);
  }
  return browserSpeak(text, s.language, s.voice, s.speed);
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */
export const formatTime = (ts) =>
  new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/* ------------------------------------------------------------------ */
/* Phrase cards data (English + Hindi)                                 */
/* ------------------------------------------------------------------ */
export const PHRASE_CATEGORIES = [
  {
    id: 'needs',
    icon: '🥤',
    label: { en: 'Needs', hi: 'ज़रूरतें' },
    phrases: [
      { en: 'I want water', hi: 'मुझे पानी चाहिए' },
      { en: 'I am hungry', hi: 'मुझे भूख लगी है' },
      { en: 'I need the toilet', hi: 'मुझे शौचालय जाना है' },
      { en: 'I want to rest', hi: 'मुझे आराम करना है' },
      { en: 'Please turn on the fan', hi: 'कृपया पंखा चला दो' },
      { en: 'Please help me sit up', hi: 'कृपया मुझे बैठने में मदद करो' },
      { en: 'Please give me my phone', hi: 'कृपया मेरा फ़ोन दे दो' },
      { en: 'Please wait, I am speaking', hi: 'रुकिए, मैं बोल रहा हूँ' },
    ],
  },
  {
    id: 'feelings',
    icon: '🙂',
    label: { en: 'Feelings', hi: 'भावनाएँ' },
    phrases: [
      { en: 'I am happy', hi: 'मैं खुश हूँ' },
      { en: 'I am sad', hi: 'मैं उदास हूँ' },
      { en: 'I am tired', hi: 'मैं थक गया हूँ' },
      { en: 'I feel cold', hi: 'मुझे ठंड लग रही है' },
      { en: 'I feel hot', hi: 'मुझे गर्मी लग रही है' },
      { en: 'I am scared', hi: 'मुझे डर लग रहा है' },
      { en: 'Thank you', hi: 'धन्यवाद' },
      { en: 'I am in pain', hi: 'मुझे दर्द हो रहा है', urgent: true },
    ],
  },
  {
    id: 'family',
    icon: '👨‍👩‍👧',
    label: { en: 'Family', hi: 'परिवार' },
    phrases: [
      { en: 'Please call my mother', hi: 'कृपया मेरी माँ को बुलाओ' },
      { en: 'Please call my son', hi: 'कृपया मेरे बेटे को बुलाओ' },
      { en: 'Please call my daughter', hi: 'कृपया मेरी बेटी को बुलाओ' },
      { en: 'Where is my family?', hi: 'मेरा परिवार कहाँ है?' },
      { en: 'I love you', hi: 'मैं तुमसे प्यार करता हूँ' },
      { en: 'Please sit with me', hi: 'कृपया मेरे पास बैठो' },
      { en: 'Call my caregiver', hi: 'मेरे देखभाल करने वाले को बुलाओ' },
    ],
  },
  {
    id: 'medical',
    icon: '🩺',
    label: { en: 'Medical', hi: 'चिकित्सा' },
    phrases: [
      { en: 'I am in pain', hi: 'मुझे दर्द हो रहा है', urgent: true },
      { en: 'I cannot breathe', hi: 'मुझे साँस लेने में तकलीफ़ है', urgent: true },
      { en: 'I have chest pain', hi: 'मेरे सीने में दर्द है', urgent: true },
      { en: 'I feel dizzy', hi: 'मुझे चक्कर आ रहा है', urgent: true },
      { en: 'Call the doctor', hi: 'डॉक्टर को बुलाओ', urgent: true },
      { en: 'I need my medicine', hi: 'मुझे मेरी दवाई चाहिए' },
      { en: 'I need to see the nurse', hi: 'मुझे नर्स से मिलना है' },
    ],
  },
];