/**
 * VaakSetu API service
 * ------------------------------------------------------------
 * Real backend:  http://localhost:8000/api/*  (FastAPI / Python)
 * Mock fallback: if the backend is unreachable, every call returns
 *                realistic sample data so the UI always works.
 *
 * Settings (put in frontend/.env.local – never committed):
 *   VITE_API_URL=http://localhost:8000/api
 *   VITE_USE_MOCK=auto    # auto | true | false
 *     auto  = try real backend, fall back to mock if it's offline (default)
 *     true  = always use mock data
 *     false = always use real backend, show real errors
 */

const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:8000/api').replace(/\/+$/, '');
const MOCK_SETTING = String(import.meta.env.VITE_USE_MOCK ?? 'auto').toLowerCase();
const REQUEST_TIMEOUT_MS = 10000;
const RETRY_BACKEND_AFTER_MS = 30000;

export class ApiError extends Error {
  constructor(message, status = 0, details = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

/* ---------------- Mock / real mode tracking ---------------- */
let backendDownSince = null;
const modeListeners = new Set();
let lastReportedMode = MOCK_SETTING === 'true';

export function isUsingMock() {
  if (MOCK_SETTING === 'true') return true;
  if (MOCK_SETTING === 'false') return false;
  return backendDownSince !== null;
}

/** Subscribe to mock-mode changes. Returns an unsubscribe function. */
export function onModeChange(callback) {
  modeListeners.add(callback);
  return () => {
    modeListeners.delete(callback);
  };
}

function notifyModeChange() {
  const current = isUsingMock();
  if (current !== lastReportedMode) {
    lastReportedMode = current;
    modeListeners.forEach((cb) => cb(current));
  }
}

function markBackendDown() {
  if (backendDownSince === null) {
    console.warn(`[VaakSetu API] Backend not reachable at ${API_BASE}. Using mock data.`);
  }
  backendDownSince = Date.now();
  notifyModeChange();
}

function markBackendUp() {
  if (backendDownSince !== null) {
    console.info('[VaakSetu API] Backend is online again.');
    backendDownSince = null;
    notifyModeChange();
  }
}

function shouldSkipBackend() {
  if (MOCK_SETTING === 'true') return true;
  if (MOCK_SETTING === 'false') return false;
  // In auto mode, after a failure, wait a bit before trying the real backend again
  return backendDownSince !== null && Date.now() - backendDownSince < RETRY_BACKEND_AFTER_MS;
}

/* ---------------- Core request helper ---------------- */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runMock(mock) {
  await delay(250 + Math.random() * 350); // feels like a real network call
  return typeof mock === 'function' ? mock() : mock;
}

/**
 * @param {string} path      e.g. '/recognize'
 * @param {object} options   { method, json, form, query, mock }
 *   json  – object sent as JSON body
 *   form  – FormData body (for audio uploads)
 *   query – object turned into ?key=value
 *   mock  – value or function returning the mock response
 *           (null is allowed and means "no server data, use local fallback")
 */
async function request(path, { method = 'GET', json, form, query, mock } = {}) {
  const url = new URL(API_BASE + path, window.location.origin);
  if (query) {
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    });
  }

  if (shouldSkipBackend()) {
    if (mock === undefined) throw new ApiError(`No mock data available for ${method} ${path}`);
    return runMock(mock);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: json !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: form ?? (json !== undefined ? JSON.stringify(json) : undefined),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    // Network error or timeout → backend is offline
    if (MOCK_SETTING !== 'false' && mock !== undefined) {
      markBackendDown();
      return runMock(mock);
    }
    throw new ApiError(
      err.name === 'AbortError' ? `Request timed out: ${method} ${path}` : `Network error: ${method} ${path}`,
      0,
      err,
    );
  }
  clearTimeout(timer);
  markBackendUp();

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let details = raw;
    try {
      details = JSON.parse(raw);
    } catch {
      /* not JSON – keep raw text */
    }
    throw new ApiError(`${method} ${path} failed with status ${res.status}`, res.status, details);
  }

  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.startsWith('audio/')) return res.blob();
  if (contentType.includes('application/json')) return res.json();
  return res.text();
}

/* ---------------- Mock data ---------------- */
const MOCK_GUESSES = {
  'en-IN': [
    'I want water',
    'I am in pain',
    'Please call my son',
    'I need to use the toilet',
    'I am hungry',
    'Thank you',
    'Please turn on the fan',
    'I am feeling cold',
    'Please help me sit up',
  ],
  'hi-IN': [
    'मुझे पानी चाहिए',
    'मुझे दर्द हो रहा है',
    'मेरे बेटे को बुलाइए',
    'मुझे शौचालय जाना है',
    'मुझे भूख लगी है',
    'धन्यवाद',
    'कृपया पंखा चला दीजिए',
    'मुझे ठंड लग रही है',
    'मुझे बैठने में मदद कीजिए',
  ],
};

const mockStore = { history: [], alerts: [], enrolledCount: 0 };

const newId = (prefix) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

function pickRandom(list, count) {
  const copy = [...list];
  const out = [];
  while (out.length < count && copy.length) {
    out.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0]);
  }
  return out;
}

function mockGuesses(language) {
  const list = MOCK_GUESSES[language] || MOCK_GUESSES['en-IN'];
  const confidences = [0.82, 0.11, 0.07];
  return pickRandom(list, 3).map((text, i) => ({ text, confidence: confidences[i] }));
}

function audioFileName(blob, base) {
  const type = blob?.type || '';
  if (type.includes('mp4') || type.includes('m4a')) return `${base}.m4a`; // iPhone Safari
  if (type.includes('ogg')) return `${base}.ogg`;
  if (type.includes('wav')) return `${base}.wav`;
  return `${base}.webm`; // Chrome / Android
}

/* ---------------- Public API ---------------- */
export const api = {
  /** GET /api/health → { status: 'ok' } */
  health: () => request('/health', { mock: { status: 'ok', mode: 'mock' } }),

  /**
   * POST /api/recognize  (multipart: audio, language, user_id)
   * → { transcript_id, guesses: [{ text, confidence }, ...3] }
   */
  recognize: ({ audioBlob, language = 'hi-IN', userId }) => {
    const form = new FormData();
    form.append('audio', audioBlob, audioFileName(audioBlob, 'speech'));
    form.append('language', language);
    if (userId) form.append('user_id', userId);
    return request('/recognize', {
      method: 'POST',
      form,
      mock: () => ({ transcript_id: newId('tr'), guesses: mockGuesses(language) }),
    });
  },

  /**
   * POST /api/feedback  { transcript_id, chosen_text, was_correct, user_id, language }
   * Tells the model which guess was right, so it learns. → { ok: true }
   */
  confirmGuess: ({ transcriptId, chosenText, wasCorrect = true, userId, language }) =>
    request('/feedback', {
      method: 'POST',
      json: { transcript_id: transcriptId, chosen_text: chosenText, was_correct: wasCorrect, user_id: userId, language },
      mock: () => {
        mockStore.history.unshift({
          id: newId('h'),
          text: chosenText,
          language,
          was_correct: wasCorrect,
          created_at: new Date().toISOString(),
        });
        return { ok: true };
      },
    }),

  /**
   * POST /api/enrol  (multipart: audio, phrase_id, phrase_text, language, user_id)
   * → { ok, phrase_id, samples_recorded }
   */
  enrolPhrase: ({ audioBlob, phraseId, phraseText, language = 'hi-IN', userId }) => {
    const form = new FormData();
    form.append('audio', audioBlob, audioFileName(audioBlob, `phrase_${phraseId}`));
    form.append('phrase_id', phraseId);
    form.append('phrase_text', phraseText);
    form.append('language', language);
    if (userId) form.append('user_id', userId);
    return request('/enrol', {
      method: 'POST',
      form,
      mock: () => {
        mockStore.enrolledCount += 1;
        return { ok: true, phrase_id: phraseId, samples_recorded: mockStore.enrolledCount };
      },
    });
  },

  /** GET /api/enrol/progress?user_id= → { recorded, required } */
  getEnrolmentProgress: ({ userId }) =>
    request('/enrol/progress', {
      query: { user_id: userId },
      mock: () => ({ recorded: mockStore.enrolledCount, required: 20 }),
    }),

  /**
   * POST /api/tts  { text, language, voice, speed }
   * → audio file (audio/mpeg, audio/wav…) OR JSON { audio_url }
   * Mock returns null → use speak() below, which falls back to the browser voice.
   */
  textToSpeech: ({ text, language = 'hi-IN', voice = 'female', speed = 1 }) =>
    request('/tts', { method: 'POST', json: { text, language, voice, speed }, mock: null }),

  /** GET /api/phrases?user_id= → { phrases: [...] }  (mock null → use phrases from UserContext) */
  getPhrases: ({ userId }) => request('/phrases', { query: { user_id: userId }, mock: null }),

  /** GET /api/history?user_id= → { items: [{ id, text, language, was_correct, created_at }] } */
  getHistory: ({ userId }) =>
    request('/history', { query: { user_id: userId }, mock: () => ({ items: [...mockStore.history] }) }),

  /**
   * POST /api/alerts/sos  { user_id, name, caregiver_name, caregiver_phone, location, message }
   * → { ok, alert_id }
   */
  sendSOS: ({ userId, name, caregiverName, caregiverPhone, location = null, message }) =>
    request('/alerts/sos', {
      method: 'POST',
      json: {
        user_id: userId,
        name,
        caregiver_name: caregiverName,
        caregiver_phone: caregiverPhone,
        location,
        message: message || 'SOS – needs help now',
      },
      mock: () => {
        const alert = {
          id: newId('al'),
          type: 'sos',
          message: message || 'SOS – needs help now',
          location,
          status: 'sent',
          created_at: new Date().toISOString(),
        };
        mockStore.alerts.unshift(alert);
        return { ok: true, alert_id: alert.id };
      },
    }),

  /**
   * POST /api/alerts  { user_id, type, message, caregiver_phone }  (non-emergency alerts)
   * → { ok, alert_id }
   */
  sendAlert: ({ userId, type = 'info', message, caregiverPhone }) =>
    request('/alerts', {
      method: 'POST',
      json: { user_id: userId, type, message, caregiver_phone: caregiverPhone },
      mock: () => {
        const alert = { id: newId('al'), type, message, status: 'sent', created_at: new Date().toISOString() };
        mockStore.alerts.unshift(alert);
        return { ok: true, alert_id: alert.id };
      },
    }),

  /** GET /api/alerts?user_id= → { alerts: [...] } */
  getAlerts: ({ userId }) =>
    request('/alerts', { query: { user_id: userId }, mock: () => ({ alerts: [...mockStore.alerts] }) }),
};

/* ---------------- Speaking helpers ---------------- */

/** Speak using the phone/browser's built-in voice. Resolves true if it spoke. */
export function speakInBrowser(text, { language = 'hi-IN', speed = 1 } = {}) {
  return new Promise((resolve) => {
    if (!text || !('speechSynthesis' in window)) return resolve(false);
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    utterance.rate = speed;
    const voices = window.speechSynthesis.getVoices();
    const match =
      voices.find((v) => v.lang === language) ||
      voices.find((v) => v.lang?.startsWith(language.split('-')[0]));
    if (match) utterance.voice = match;
    utterance.onend = () => resolve(true);
    utterance.onerror = () => resolve(false);
    window.speechSynthesis.speak(utterance);
  });
}

let currentAudio = null;

/**
 * Speak text out loud: tries the backend TTS (Gnani) first,
 * falls back to the browser voice if that's unavailable.
 * Usage: await speak('मुझे पानी चाहिए', { language, voice, speed })
 */
export async function speak(text, { language = 'hi-IN', voice = 'female', speed = 1 } = {}) {
  if (!text) return false;
  try {
    const result = await api.textToSpeech({ text, language, voice, speed });
    let src = null;
    if (result instanceof Blob) src = URL.createObjectURL(result);
    else if (result && typeof result === 'object' && result.audio_url) src = result.audio_url;

    if (src) {
      currentAudio?.pause();
      const audio = new Audio(src);
      currentAudio = audio;
      await new Promise((resolve, reject) => {
        audio.onended = resolve;
        audio.onpause = resolve;
        audio.onerror = reject;
        audio.play().catch(reject);
      });
      if (src.startsWith('blob:')) URL.revokeObjectURL(src);
      return true;
    }
  } catch (err) {
    console.warn('[VaakSetu API] Server TTS failed, using browser voice instead.', err);
  }
  return speakInBrowser(text, { language, speed });
}

export { API_BASE };
export default api;