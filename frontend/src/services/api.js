/**
 * VaakSetu API service — matches backend/app/routes/api_routes.py (Rithvik)
 * Used by Raghav's adapter (pages/core/coreUtils.js) and Jaiyaanth's screens.
 * ------------------------------------------------------------
 * Real backend:  http://localhost:8000/api/*
 * Mock fallback: if the backend is unreachable, calls return sample data.
 *
 * Settings (frontend/.env.local – never committed):
 *   VITE_API_URL=http://localhost:8000/api
 *   VITE_USE_MOCK=auto    # auto | true | false
 */

const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:8000/api').replace(/\/+$/, '');
const MOCK_SETTING = String(import.meta.env.VITE_USE_MOCK ?? 'auto').toLowerCase();
const REQUEST_TIMEOUT_MS = 15000;
const AI_TIMEOUT_MS = 45000; // Gnani + Gemini calls can be slow
const RETRY_BACKEND_AFTER_MS = 30000;
const USER_STORAGE_KEY = 'vaaksetu:user:v1';

export class ApiError extends Error {
  constructor(message, status = 0, details = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.isNetwork = false;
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
  return backendDownSince !== null && Date.now() - backendDownSince < RETRY_BACKEND_AFTER_MS;
}

/* ---------------- Small helpers ---------------- */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const enc = (value) => encodeURIComponent(String(value));
const withTimeout = (promise, ms) => Promise.race([promise, delay(ms)]);

async function runMock(mock) {
  await delay(250 + Math.random() * 350);
  return typeof mock === 'function' ? mock() : mock;
}

/** Same lookup Raghav's screens use, so we talk about the same user. */
function readFrontendUserId() {
  try {
    return window.localStorage.getItem('vaaksetu.userId') || window.localStorage.getItem('userId') || 'demo-user';
  } catch {
    return 'demo-user';
  }
}

/* ---------------- Low-level fetch ---------------- */
async function fetchJson(path, { method = 'GET', json, form, query, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const url = new URL(API_BASE + path, window.location.origin);
  if (query) {
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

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
    const error = new ApiError(
      err.name === 'AbortError' ? `Request timed out: ${method} ${path}` : `Network error: ${method} ${path}`,
      0,
      err,
    );
    error.isNetwork = true;
    throw error;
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
    const detail = details && typeof details === 'object' ? details.detail : details;
    throw new ApiError(
      `${method} ${path} failed (${res.status})${typeof detail === 'string' && detail ? `: ${detail}` : ''}`,
      res.status,
      details,
    );
  }

  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) return res.json();
  if (contentType.startsWith('audio/')) return res.blob();
  return res.text();
}

/* ---------------- Users: the backend needs a profile before most calls ---------------- */
const resolvedUserIds = new Map(); // frontend id -> backend id
const pendingUsers = new Map();
const resolveUserId = (id) => resolvedUserIds.get(id) || id;

function readLocalProfile() {
  try {
    const raw = window.localStorage.getItem(USER_STORAGE_KEY);
    const saved = raw ? JSON.parse(raw) : {};
    const profile = saved.profile || {};
    let name = profile.name;
    try {
      name = name || window.localStorage.getItem('vaaksetu.userName') || window.localStorage.getItem('userName');
    } catch {
      /* ignore */
    }
    return {
      name,
      caregiverName: profile.caregiverName,
      caregiverPhone: profile.caregiverPhone,
      language: saved.language,
      voice: saved.voice,
      speed: saved.speed,
    };
  } catch {
    return {};
  }
}

function buildProfilePayload({
  id,
  name,
  language,
  voice,
  speed,
  caregiverName,
  caregiverPhone,
  caregiverRelation,
  caregivers,
} = {}) {
  let list = [];
  if (Array.isArray(caregivers)) list = caregivers;
  else if (caregiverName || caregiverPhone) {
    list = [{ name: caregiverName, relation: caregiverRelation, phone: caregiverPhone }];
  }
  return {
    id: id || null,
    name: String(name || '').trim() || 'VaakSetu user',
    language: language || 'en-IN',
    voice: voice || 'female',
    speed: Number(speed) || 1,
    condition: 'dysarthria',
    consent_given: true,
    caregivers: list.map((c) => ({
      name: c?.name || 'Caregiver',
      relation: c?.relation || '',
      phone: c?.phone || '',
    })),
  };
}

/** Makes sure the backend knows this user; creates the profile if needed. Returns the backend user id. */
export async function ensureUser(userId) {
  if (!userId) throw new ApiError('A userId is required for this request.');
  if (resolvedUserIds.has(userId)) return resolvedUserIds.get(userId);

  if (!pendingUsers.has(userId)) {
    const job = (async () => {
      try {
        const existing = await fetchJson(`/users/${enc(userId)}`);
        return existing?.user?.id || userId;
      } catch (err) {
        if (err.status !== 404) throw err;
      }
      const local = readLocalProfile();
      let created;
      try {
        created = await fetchJson('/users/profile', {
          method: 'POST',
          json: buildProfilePayload({ ...local, id: userId }),
        });
      } catch (err) {
        if (err.isNetwork) throw err;
        // Backend may not accept a custom id for a new user – let it choose one.
        created = await fetchJson('/users/profile', {
          method: 'POST',
          json: buildProfilePayload({ ...local, id: null }),
        });
      }
      const backendId = created?.user?.id || userId;
      console.info(`[VaakSetu API] Created backend profile for '${userId}' (backend id: ${backendId}).`);
      return backendId;
    })();
    pendingUsers.set(userId, job);
  }

  const promise = pendingUsers.get(userId);
  try {
    const backendId = await promise;
    resolvedUserIds.set(userId, backendId);
    return backendId;
  } finally {
    if (pendingUsers.get(userId) === promise) pendingUsers.delete(userId);
  }
}

/* ---------------- Main request helper ---------------- */
/**
 * path / json / form may be functions of the backend user id, e.g. (uid) => `/history/${uid}`
 *   mock         – value or function used when the backend is offline
 *   userId       – the frontend user id (mapped to the backend id)
 *   requireUser  – create the backend profile first if it doesn't exist
 *   mockOnStatus – HTTP statuses that should also fall back to mock data
 */
async function request(path, { mock, userId, requireUser = false, mockOnStatus = [], json, form, ...opts } = {}) {
  if (shouldSkipBackend()) {
    if (mock === undefined) throw new ApiError(`No mock data available for ${typeof path === 'string' ? path : 'this call'}`);
    return runMock(mock);
  }

  try {
    let uid = userId;
    if (userId !== undefined && userId !== null) {
      uid = requireUser ? await ensureUser(userId) : resolveUserId(userId);
    }
    const build = (value) => (typeof value === 'function' ? value(uid) : value);
    return await fetchJson(build(path), { ...opts, json: build(json), form: build(form) });
  } catch (err) {
    if (err instanceof ApiError && mock !== undefined && MOCK_SETTING !== 'false') {
      if (err.isNetwork) {
        markBackendDown();
        return runMock(mock);
      }
      if (mockOnStatus.includes(err.status)) {
        console.warn(`[VaakSetu API] ${err.message} – using sample data for this call.`);
        return runMock(mock);
      }
    }
    throw err;
  }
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
  if (type.includes('mpeg') || type.includes('mp3')) return `${base}.mp3`;
  return `${base}.webm`; // Chrome / Android
}

function normalizeGuesses(guesses) {
  if (!Array.isArray(guesses)) return [];
  return guesses.map((g) =>
    typeof g === 'string'
      ? { text: g, confidence: null }
      : { ...g, text: g?.text ?? g?.phrase_text ?? g?.phrase ?? '' },
  );
}

function normalizeHistory(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => ({
    ...item,
    text: item?.text ?? item?.chosen_text ?? item?.chosen ?? item?.transcript ?? '',
    created_at: item?.created_at ?? item?.createdAt ?? item?.timestamp ?? null,
  }));
}

/* ---------------- Gnani TTS audio (comes back from /talk/confirm) ---------------- */
const ttsCache = new Map(); // text -> { base64, mime }
const pendingTts = new Map(); // text -> confirm request still running
const ttsKey = (text) => String(text || '').trim().toLowerCase();

function rememberTts(text, data) {
  if (!text || !data?.tts_audio_base64) return;
  ttsCache.set(ttsKey(text), { base64: data.tts_audio_base64, mime: data.tts_mime || 'audio/wav' });
  if (ttsCache.size > 50) ttsCache.delete(ttsCache.keys().next().value);
}

function cachedTtsSrc(text) {
  const cached = ttsCache.get(ttsKey(text));
  return cached ? `data:${cached.mime};base64,${cached.base64}` : null;
}

let currentAudio = null;

async function playAudioSrc(src) {
  try {
    currentAudio?.pause();
    const audio = new Audio(src);
    currentAudio = audio;
    await new Promise((resolve, reject) => {
      audio.onended = resolve;
      audio.onpause = resolve;
      audio.onerror = reject;
      audio.play().catch(reject);
    });
    return true;
  } catch (err) {
    console.warn('[VaakSetu API] Could not play audio.', err);
    return false;
  }
}

/** Play the Gnani audio inside a /talk/confirm response. Resolves true if it played. */
export function playTtsFromResponse(data) {
  if (!data?.tts_audio_base64) return Promise.resolve(false);
  return playAudioSrc(`data:${data.tts_mime || 'audio/wav'};base64,${data.tts_audio_base64}`);
}

/* ---------------- /talk/confirm request ---------------- */
function confirmRequest({ transcriptId, utteranceId, chosenText, phraseId, isUrgent, userId, audioBlob }) {
  const uttId = utteranceId || transcriptId;
  return request('/talk/confirm', {
    method: 'POST',
    userId: userId || readFrontendUserId(),
    requireUser: true,
    timeoutMs: AI_TIMEOUT_MS,
    form: (uid) => {
      const form = new FormData();
      form.append('user_id', uid);
      form.append('chosen_text', chosenText);
      if (uttId && !String(uttId).startsWith('mock_')) form.append('utterance_id', uttId);
      if (phraseId) form.append('phrase_id', phraseId);
      if (isUrgent !== undefined && isUrgent !== null) form.append('is_urgent', String(Boolean(isUrgent)));
      if (audioBlob) form.append('audio', audioBlob, audioFileName(audioBlob, 'confirm'));
      return form;
    },
    mock: () => {
      mockStore.history.unshift({ id: newId('h'), text: chosenText, created_at: new Date().toISOString() });
      return {
        phrase: { text: chosenText },
        source: 'confirmed',
        learned_new_sample: false,
        tts_audio_base64: null,
        tts_mime: null,
        tts_fallback: 'browser_speech_synthesis',
        alert_triggered: false,
        alert: null,
      };
    },
  });
}

/* ---------------- Public API ---------------- */
export const api = {
  /** GET /api/health */
  health: () => request('/health', { mock: { status: 'ok', mode: 'mock' } }),

  /** POST /api/users/profile – create/update the user and their caregivers */
  saveProfile: async (profile = {}) => {
    const frontendId = profile.userId;
    const data = await request('/users/profile', {
      method: 'POST',
      json: buildProfilePayload({ ...profile, id: frontendId ? resolveUserId(frontendId) : profile.id }),
      mock: () => ({ user: { id: frontendId || newId('u'), name: profile.name }, caregivers: [] }),
    });
    if (frontendId && data?.user?.id) resolvedUserIds.set(frontendId, data.user.id);
    return data;
  },

  /** GET /api/users/{user_id} */
  getProfile: ({ userId }) =>
    request((uid) => `/users/${enc(uid)}`, {
      userId,
      mock: () => ({ user: { id: userId }, caregivers: [] }),
    }),

  /** DELETE /api/users/{user_id} – deletes all of this user's data on the server */
  deleteUser: async ({ userId }) => {
    const data = await request((uid) => `/users/${enc(uid)}`, {
      method: 'DELETE',
      userId,
      mock: { deleted: true, user_id: userId },
    });
    resolvedUserIds.delete(userId);
    return data;
  },

  /** Same as deleteUser – the name Raghav's Settings screen uses */
  deleteUserData: ({ userId }) =>
    api.deleteUser({ userId }).catch((err) => {
      if (err.status === 404) return { deleted: true, user_id: userId, note: 'no server data' };
      throw err;
    }),

  /**
   * POST /api/talk/recognize  (form: user_id, audio, language)
   * → { utterance_id, transcript_id, transcript, guesses: [{ text, ... }] }
   */
  recognize: async ({ audioBlob, language, userId }) => {
    const data = await request('/talk/recognize', {
      method: 'POST',
      userId: userId || readFrontendUserId(),
      requireUser: true,
      timeoutMs: AI_TIMEOUT_MS,
      mockOnStatus: [400], // e.g. "No phrases enrolled yet"
      form: (uid) => {
        const form = new FormData();
        form.append('user_id', uid);
        form.append('audio', audioBlob, audioFileName(audioBlob, 'speech'));
        if (language) form.append('language', language);
        return form;
      },
      mock: () => ({
        utterance_id: newId('mock'),
        transcript: '',
        guesses: mockGuesses(language || 'en-IN'),
        is_mock: true,
      }),
    });
    return { ...data, transcript_id: data?.utterance_id, guesses: normalizeGuesses(data?.guesses) };
  },

  /**
   * POST /api/talk/confirm – learns from the sample, returns Gnani TTS audio,
   * alerts caregivers if urgent. While it runs, textToSpeech() waits for its audio.
   */
  confirmGuess: (args = {}) => {
    const key = ttsKey(args.chosenText);
    const job = confirmRequest(args).then((data) => {
      rememberTts(args.chosenText, data);
      if (data?.phrase?.text) rememberTts(data.phrase.text, data);
      return { ok: true, ...data };
    });
    if (key) {
      pendingTts.set(key, job);
      job
        .catch(() => null)
        .finally(() => {
          if (pendingTts.get(key) === job) pendingTts.delete(key);
        });
    }
    return job;
  },

  /**
   * POST /api/enrolment/record  (form: user_id, phrase_text, category, is_urgent, audio)
   * Call 3–5 times per phrase.
   */
  enrolPhrase: async ({ audioBlob, phraseText, phraseId, category = 'general', isUrgent = false, userId }) => {
    const data = await request('/enrolment/record', {
      method: 'POST',
      userId: userId || readFrontendUserId(),
      requireUser: true,
      timeoutMs: AI_TIMEOUT_MS,
      form: (uid) => {
        const form = new FormData();
        form.append('user_id', uid);
        form.append('phrase_text', phraseText);
        form.append('category', category || 'general');
        form.append('is_urgent', String(Boolean(isUrgent)));
        form.append('audio', audioBlob, audioFileName(audioBlob, 'phrase'));
        return form;
      },
      mock: () => {
        mockStore.enrolledCount += 1;
        return {
          phrase: { id: phraseId || newId('p'), text: phraseText },
          samples_for_phrase: 1,
          embedding_ok: false,
        };
      },
    });
    return {
      ok: true,
      ...data,
      phrase_id: data?.phrase?.id,
      samples_recorded: data?.samples_for_phrase,
    };
  },

  /** Number of phrases the backend knows for this user (no dedicated endpoint) */
  getEnrolmentProgress: async ({ userId }) => {
    const data = await api.getPhrases({ userId });
    const recorded = data ? (data.count ?? (Array.isArray(data.phrases) ? data.phrases.length : 0)) : mockStore.enrolledCount;
    return { recorded, required: 20 };
  },

  /** GET /api/phrases/{user_id} → { phrases } (null in mock mode → use local phrases) */
  getPhrases: ({ userId }) => request((uid) => `/phrases/${enc(uid)}`, { userId: userId || readFrontendUserId(), mock: null }),

  /** GET /api/history/{user_id} → { items, history } */
  getHistory: async ({ userId, limit = 50 }) => {
    const data = await request((uid) => `/history/${enc(uid)}`, {
      userId: userId || readFrontendUserId(),
      query: { limit },
      mock: () => ({ history: [...mockStore.history] }),
    });
    const items = normalizeHistory(data?.history ?? data?.items ?? []);
    return { ...data, items, history: items };
  },

  /** POST /api/alerts/sos  { user_id, message } */
  sendSOS: async ({ userId, message }) => {
    const text = message || 'I need help now';
    const data = await request('/alerts/sos', {
      method: 'POST',
      userId: userId || readFrontendUserId(),
      requireUser: true,
      json: (uid) => ({ user_id: uid, message: text }),
      mock: () => {
        const alert = { id: newId('al'), type: 'sos', message: text, status: 'sent', created_at: new Date().toISOString() };
        mockStore.alerts.unshift(alert);
        return alert;
      },
    });
    return { ok: true, ...data, alert_id: data?.id ?? data?.alert_id };
  },

  /** Urgent-phrase alert – the backend only has the SOS endpoint, so it is sent through that */
  sendAlert: ({ userId, message }) => api.sendSOS({ userId, message }),

  /** GET /api/alerts/{user_id} → { alerts } */
  getAlerts: async ({ userId }) => {
    const data = await request((uid) => `/alerts/${enc(uid)}`, {
      userId: userId || readFrontendUserId(),
      mock: () => ({ alerts: [...mockStore.alerts] }),
    });
    return { ...data, alerts: data?.alerts ?? [] };
  },

  /** POST /api/alerts/{alert_id}/acknowledge */
  acknowledgeAlert: ({ alertId }) =>
    request(`/alerts/${enc(alertId)}/acknowledge`, {
      method: 'POST',
      mock: () => {
        const alert = mockStore.alerts.find((a) => a.id === alertId);
        if (alert) alert.status = 'acknowledged';
        return alert || { id: alertId, status: 'acknowledged' };
      },
    }),

  /**
   * Text-to-speech. There is no /tts endpoint: Gnani audio comes back from
   * /talk/confirm. Returns a playable "data:audio/wav;base64,..." string, or
   * null (null = caller uses the browser voice).
   *   1. audio already received for this text → return it
   *   2. a confirm for this text is running (Talk screen) → wait for its audio
   *   3. nothing running (e.g. Phrase Cards) → ask the backend to speak it
   */
  textToSpeech: async ({ text }) => {
    const key = ttsKey(text);
    if (!key) return null;

    // Give the Talk screen a moment to start its confirm call.
    if (!ttsCache.has(key) && !pendingTts.has(key)) await delay(300);

    if (!ttsCache.has(key) && pendingTts.has(key)) {
      await withTimeout(pendingTts.get(key).catch(() => null), AI_TIMEOUT_MS);
    }

    if (!ttsCache.has(key) && !pendingTts.has(key) && !shouldSkipBackend()) {
      try {
        await withTimeout(api.confirmGuess({ chosenText: String(text).trim() }), AI_TIMEOUT_MS);
      } catch (err) {
        console.warn('[VaakSetu API] Backend could not speak this phrase, using browser voice.', err);
      }
    }

    return cachedTtsSrc(text);
  },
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

/** Speak text with the Gnani voice if possible, otherwise the browser voice. */
export async function speak(text, { language = 'hi-IN', speed = 1 } = {}) {
  if (!text) return false;
  const src = await api.textToSpeech({ text });
  if (src && (await playAudioSrc(src))) return true;
  return speakInBrowser(text, { language, speed });
}

export { API_BASE };
export default api;