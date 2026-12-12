import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

const STORAGE_KEY = 'vaaksetu:user:v1';

export const LANGUAGES = [
  { code: 'hi-IN', label: 'हिन्दी (Hindi)' },
  { code: 'en-IN', label: 'English (India)' },
];

export const VOICES = [
  { id: 'female', label: 'Female voice' },
  { id: 'male', label: 'Male voice' },
];

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 1.5;

export const PHRASE_CATEGORIES = [
  { id: 'needs', en: 'Daily needs', hi: 'ज़रूरतें' },
  { id: 'health', en: 'Health', hi: 'स्वास्थ्य' },
  { id: 'feelings', en: 'Feelings', hi: 'भावनाएँ' },
  { id: 'social', en: 'Talking', hi: 'बातचीत' },
];

export const DEFAULT_PHRASES = [
  { id: 'p01', category: 'needs', en: 'I want water', hi: 'मुझे पानी चाहिए' },
  { id: 'p02', category: 'needs', en: 'I am hungry', hi: 'मुझे भूख लगी है' },
  { id: 'p03', category: 'needs', en: 'I need to use the toilet', hi: 'मुझे शौचालय जाना है' },
  { id: 'p04', category: 'needs', en: 'Please turn on the fan', hi: 'कृपया पंखा चला दीजिए' },
  { id: 'p05', category: 'health', en: 'I am in pain', hi: 'मुझे दर्द हो रहा है' },
  { id: 'p06', category: 'health', en: 'I need my medicine', hi: 'मुझे मेरी दवा चाहिए' },
  { id: 'p07', category: 'health', en: 'Please call the doctor', hi: 'कृपया डॉक्टर को बुलाइए' },
  { id: 'p08', category: 'feelings', en: 'I feel tired', hi: 'मुझे थकान हो रही है' },
  { id: 'p09', category: 'feelings', en: 'I am feeling cold', hi: 'मुझे ठंड लग रही है' },
  { id: 'p10', category: 'feelings', en: 'I am happy', hi: 'मैं खुश हूँ' },
  { id: 'p11', category: 'social', en: 'Yes', hi: 'हाँ' },
  { id: 'p12', category: 'social', en: 'No', hi: 'नहीं' },
  { id: 'p13', category: 'social', en: 'Thank you', hi: 'धन्यवाद' },
  { id: 'p14', category: 'social', en: 'Please wait a moment', hi: 'कृपया थोड़ा रुकिए' },
];

function makeId() {
  try {
    if (crypto?.randomUUID) return crypto.randomUUID();
  } catch {
    /* randomUUID is unavailable on plain http (e.g. phone via Wi-Fi IP) */
  }
  return `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function createDefaultState() {
  return {
    userId: makeId(),
    profile: {
      name: '',
      age: '',
      caregiverName: '',
      caregiverPhone: '',
      consentGiven: false,
    },
    language: 'hi-IN',
    voice: 'female',
    speed: 1,
    phrases: DEFAULT_PHRASES,
    onboarded: false,
  };
}

function loadState() {
  const defaults = createDefaultState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const saved = JSON.parse(raw);
    return {
      ...defaults,
      ...saved,
      profile: { ...defaults.profile, ...(saved.profile || {}) },
      phrases: Array.isArray(saved.phrases) && saved.phrases.length ? saved.phrases : defaults.phrases,
    };
  } catch {
    return defaults;
  }
}

/** Get a phrase's text in the chosen language (falls back to the other language). */
export function phraseText(phrase, language) {
  if (!phrase) return '';
  return language === 'hi-IN' ? phrase.hi || phrase.en : phrase.en || phrase.hi;
}

const UserContext = createContext(null);

export function UserProvider({ children }) {
  const [state, setState] = useState(loadState);

  // Save to the phone so settings survive a page refresh
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* storage full or blocked – app still works in memory */
    }
  }, [state]);

  const updateProfile = useCallback((changes) => {
    setState((s) => ({ ...s, profile: { ...s.profile, ...changes } }));
  }, []);

  const setLanguage = useCallback((language) => {
    if (!LANGUAGES.some((l) => l.code === language)) return;
    setState((s) => ({ ...s, language }));
  }, []);

  const setVoice = useCallback((voice) => {
    if (!VOICES.some((v) => v.id === voice)) return;
    setState((s) => ({ ...s, voice }));
  }, []);

  const setSpeed = useCallback((speed) => {
    const n = Number(speed);
    if (Number.isNaN(n)) return;
    const clamped = Math.min(SPEED_MAX, Math.max(SPEED_MIN, n));
    setState((s) => ({ ...s, speed: Math.round(clamped * 100) / 100 }));
  }, []);

  const addPhrase = useCallback(({ en = '', hi = '', category = 'needs' } = {}) => {
    if (!en.trim() && !hi.trim()) return null;
    const id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    setState((s) => ({
      ...s,
      phrases: [...s.phrases, { id, category, en: en.trim(), hi: hi.trim(), custom: true }],
    }));
    return id;
  }, []);

  const updatePhrase = useCallback((id, changes) => {
    setState((s) => ({ ...s, phrases: s.phrases.map((p) => (p.id === id ? { ...p, ...changes } : p)) }));
  }, []);

  const removePhrase = useCallback((id) => {
    setState((s) => ({ ...s, phrases: s.phrases.filter((p) => p.id !== id) }));
  }, []);

  const resetPhrases = useCallback(() => {
    setState((s) => ({ ...s, phrases: DEFAULT_PHRASES }));
  }, []);

  const completeOnboarding = useCallback(() => {
    setState((s) => ({ ...s, onboarded: true }));
  }, []);

  const resetAll = useCallback(() => {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setState(createDefaultState());
  }, []);

  const getPhraseText = useCallback((phrase) => phraseText(phrase, state.language), [state.language]);

  const value = useMemo(
    () => ({
      ...state,
      updateProfile,
      setLanguage,
      setVoice,
      setSpeed,
      addPhrase,
      updatePhrase,
      removePhrase,
      resetPhrases,
      completeOnboarding,
      resetAll,
      getPhraseText,
    }),
    [
      state,
      updateProfile,
      setLanguage,
      setVoice,
      setSpeed,
      addPhrase,
      updatePhrase,
      removePhrase,
      resetPhrases,
      completeOnboarding,
      resetAll,
      getPhraseText,
    ],
  );

  return <UserContext.Provider value={value}>{children}</UserContext.Provider>;
}

/** Use inside any page: const { profile, language, speed, phrases, setSpeed } = useUser(); */
export function useUser() {
  const ctx = useContext(UserContext);
  if (!ctx) throw new Error('useUser() must be used inside <UserProvider>');
  return ctx;
}