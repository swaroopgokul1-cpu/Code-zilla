// frontend/src/utils/onboardingStorage.js
// ---------------------------------------------------------------------------
// VaakSetu — saves onboarding data to the backend (via ../services/api) AND to
// localStorage as a backup, so the screens work even when the backend or the
// api file isn't ready yet.
//
// Why import.meta.glob? If a normal `import api from '../services/api'` is
// used and a teammate hasn't created that file yet, Vite refuses to build.
// import.meta.glob simply returns {} when the file is missing, so your screens
// keep working on their own.
// ---------------------------------------------------------------------------

import { convertToWav } from './audioRecorder';

export const STORAGE_KEYS = {
  welcome: 'vaaksetu.onboarding.welcome',
  profile: 'vaaksetu.onboarding.profile',
  enrolment: 'vaaksetu.onboarding.enrolment',
  step: 'vaaksetu.onboarding.step',
  complete: 'vaaksetu.onboarding.complete',
};

const apiModules = import.meta.glob('../services/api.{js,jsx,ts,tsx}');
let apiPromise = null;

/** Returns the api object, or null if services/api doesn't exist yet. */
export function getApi() {
  if (!apiPromise) {
    const loader = Object.values(apiModules)[0];
    apiPromise = loader
      ? loader()
          .then((mod) => mod.default || mod.api || mod)
          .catch((err) => {
            console.warn('[VaakSetu] Could not load services/api — using localStorage only.', err);
            return null;
          })
      : Promise.resolve(null);
  }
  return apiPromise;
}

export function readJSON(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    return fallback;
  }
}

export function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn(`[VaakSetu] Could not save "${key}" to localStorage.`, err);
    return false;
  }
}

export function makeId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/* ----------------------------- Screen 1 ---------------------------------- */

export function loadWelcome() {
  return readJSON(STORAGE_KEYS.welcome, null);
}

export function saveWelcome(data) {
  writeJSON(STORAGE_KEYS.welcome, data);
  return data;
}

/* ----------------------------- Screen 2 ---------------------------------- */

export function loadProfile() {
  return readJSON(STORAGE_KEYS.profile, null);
}

/**
 * Saves locally first, then tries api.saveProfile(profileData).
 * Returns the saved profile (with userId and synced: true/false).
 */
export async function saveProfile(profileData) {
  const existing = loadProfile();
  const userId = profileData.userId || (existing && existing.userId) || makeId('user');
  let profile = {
    ...profileData,
    userId,
    updatedAt: new Date().toISOString(),
    synced: false,
  };
  writeJSON(STORAGE_KEYS.profile, profile);

  const api = await getApi();
  if (api && typeof api.saveProfile === 'function') {
    try {
      const response = await api.saveProfile(profile);
      const data = (response && response.data) || response || {};
      const serverId = data.userId || data.user_id || data.id;
      profile = { ...profile, userId: serverId || userId, synced: true };
      writeJSON(STORAGE_KEYS.profile, profile);
    } catch (err) {
      console.warn('[VaakSetu] api.saveProfile failed — kept a local copy.', err);
    }
  }
  return profile;
}

/** Makes sure there is always a userId, even if Screen 2 was skipped. */
export function getUserId() {
  const profile = loadProfile();
  if (profile && profile.userId) return profile.userId;
  const userId = makeId('user');
  writeJSON(STORAGE_KEYS.profile, { ...(profile || {}), userId, synced: false });
  return userId;
}

/* ----------------------------- Screen 3 ---------------------------------- */

/**
 * Converts the clip to 16 kHz WAV (falls back to the original if that fails)
 * and calls api.uploadEnrolmentPhrase(userId, phraseText, isUrgent, audioBlob).
 * Returns true if the backend accepted it.
 */
export async function uploadPhraseSample(userId, phraseText, isUrgent, audioBlob) {
  const api = await getApi();
  if (!api || typeof api.uploadEnrolmentPhrase !== 'function') return false;

  let uploadBlob = audioBlob;
  try {
    uploadBlob = await convertToWav(audioBlob, 16000);
  } catch (err) {
    console.warn('[VaakSetu] WAV conversion failed — uploading the original recording.', err);
  }

  try {
    await api.uploadEnrolmentPhrase(userId, phraseText, isUrgent, uploadBlob);
    return true;
  } catch (err) {
    console.warn('[VaakSetu] api.uploadEnrolmentPhrase failed — kept a local copy.', err);
    return false;
  }
}

/**
 * Saves phrases to localStorage. Each sample already carries a `dataUrl`
 * (base64 audio), so this is quick. If the browser's storage is full, it saves
 * the phrase list without audio so nothing else is lost.
 */
export function saveEnrolment(phrases) {
  const serialisable = phrases.map((phrase) => ({
    ...phrase,
    samples: phrase.samples.map(({ blob, ...rest }) => rest),
  }));
  if (writeJSON(STORAGE_KEYS.enrolment, serialisable)) return { ok: true, audioSaved: true };

  const withoutAudio = serialisable.map((phrase) => ({
    ...phrase,
    samples: phrase.samples.map(({ dataUrl, ...rest }) => rest),
  }));
  return { ok: writeJSON(STORAGE_KEYS.enrolment, withoutAudio), audioSaved: false };
}

/** Returns saved phrases (samples without audio are dropped), or null. */
export function loadEnrolment(dataUrlToBlob) {
  const saved = readJSON(STORAGE_KEYS.enrolment, null);
  if (!Array.isArray(saved)) return null;
  return saved.map((phrase) => ({
    ...phrase,
    samples: (phrase.samples || [])
      .filter((sample) => typeof sample.dataUrl === 'string')
      .map((sample) => {
        try {
          return { ...sample, blob: dataUrlToBlob(sample.dataUrl) };
        } catch (err) {
          return null;
        }
      })
      .filter(Boolean),
  }));
}

export function markOnboardingComplete(summary) {
  writeJSON(STORAGE_KEYS.complete, { ...summary, completedAt: new Date().toISOString() });
}

/** Wipes all onboarding data from this browser (handy for re-testing). */
export function clearOnboarding() {
  Object.values(STORAGE_KEYS).forEach((key) => {
    try {
      localStorage.removeItem(key);
    } catch (err) {
      /* ignore */
    }
  });
}
