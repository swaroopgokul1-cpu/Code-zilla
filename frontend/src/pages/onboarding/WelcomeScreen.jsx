// frontend/src/pages/onboarding/WelcomeScreen.jsx
// Screen 1 — title, mission, language, role, privacy consent.
// Props (all optional, so it also works on its own):
//   onNext(welcomeData)  -> called when the user taps "Continue"

import { useState } from 'react';
import { loadWelcome, saveWelcome } from '../../utils/onboardingStorage';

const LANGUAGES = [
  { code: 'hi-IN', label: 'हिन्दी', sub: 'Hindi' },
  { code: 'en-IN', label: 'English', sub: 'English (India)' },
];

const ROLES = [
  {
    id: 'speaker',
    icon: '🗣️',
    title: 'I am the speaker',
    desc: 'I will use VaakSetu to talk.',
  },
  {
    id: 'caregiver',
    icon: '🤝',
    title: 'I am a caregiver setting this up',
    desc: 'I am helping someone else get started.',
  },
];

export default function WelcomeScreen({ onNext }) {
  const saved = loadWelcome();
  const [language, setLanguage] = useState(saved?.language || '');
  const [role, setRole] = useState(saved?.role || '');
  const [consent, setConsent] = useState(Boolean(saved?.consent));
  const [showErrors, setShowErrors] = useState(false);
  const [savedMessage, setSavedMessage] = useState('');

  const canContinue = Boolean(language && role && consent);

  function handleContinue() {
    if (!canContinue) {
      setShowErrors(true);
      return;
    }
    const data = {
      language,
      role,
      consent: true,
      consentText: 'Voice recordings are stored only to understand this user and can be deleted anytime.',
      consentAt: new Date().toISOString(),
    };
    saveWelcome(data);
    if (onNext) onNext(data);
    else setSavedMessage('Saved! ✓');
  }

  return (
    <main className="min-h-screen bg-gradient-to-b from-orange-50 to-white">
      <div className="max-w-md mx-auto px-5 py-8 flex flex-col gap-8">
        {/* Header */}
        <header className="text-center">
          <div
            className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-3xl bg-orange-500 text-4xl shadow-lg"
            aria-hidden="true"
          >
            🌉
          </div>
          <h1 className="text-4xl font-extrabold tracking-tight text-gray-900">VaakSetu</h1>
          <p className="mt-3 text-xl leading-relaxed text-gray-700">
            Your voice, understood. We turn your speech into clear Hindi or English.
          </p>
          <p className="mt-1 text-lg text-gray-500" lang="hi">
            आपकी आवाज़, साफ़ और समझने योग्य।
          </p>
        </header>

        {/* Language */}
        <section aria-labelledby="language-heading">
          <h2 id="language-heading" className="mb-3 text-2xl font-bold text-gray-900">
            Choose a language
          </h2>
          <div role="radiogroup" aria-labelledby="language-heading" className="flex flex-col gap-3">
            {LANGUAGES.map((lang) => {
              const selected = language === lang.code;
              return (
                <label
                  key={lang.code}
                  className={`flex min-h-[64px] cursor-pointer items-center justify-between rounded-2xl border-4 px-5 py-3 transition focus-within:ring-4 focus-within:ring-orange-300 ${
                    selected ? 'border-orange-500 bg-orange-100' : 'border-gray-200 bg-white hover:border-orange-300'
                  }`}
                >
                  <input
                    type="radio"
                    name="language"
                    value={lang.code}
                    checked={selected}
                    onChange={() => setLanguage(lang.code)}
                    className="sr-only"
                  />
                  <span className="flex flex-col">
                    <span className="text-2xl font-bold text-gray-900" lang={lang.code}>
                      {lang.label}
                    </span>
                    <span className="text-base text-gray-600">{lang.sub}</span>
                  </span>
                  <span
                    className={`flex h-8 w-8 items-center justify-center rounded-full border-4 text-lg font-bold ${
                      selected ? 'border-orange-500 bg-orange-500 text-white' : 'border-gray-300 bg-white'
                    }`}
                    aria-hidden="true"
                  >
                    {selected ? '✓' : ''}
                  </span>
                </label>
              );
            })}

            {/* Odia — coming soon (disabled) */}
            <div
              className="flex min-h-[64px] items-center justify-between rounded-2xl border-4 border-dashed border-gray-200 bg-gray-50 px-5 py-3 opacity-70"
              aria-disabled="true"
            >
              <span className="flex flex-col">
                <span className="text-2xl font-bold text-gray-500" lang="or">
                  ଓଡ଼ିଆ
                </span>
                <span className="text-base text-gray-500">Odia</span>
              </span>
              <span className="rounded-full bg-gray-200 px-3 py-1 text-sm font-semibold text-gray-600">
                Coming Soon
              </span>
            </div>
          </div>
          {showErrors && !language && (
            <p className="mt-2 text-lg font-semibold text-red-600" role="alert">
              Please choose a language.
            </p>
          )}
        </section>

        {/* Role */}
        <section aria-labelledby="role-heading">
          <h2 id="role-heading" className="mb-3 text-2xl font-bold text-gray-900">
            Who is setting this up?
          </h2>
          <div role="radiogroup" aria-labelledby="role-heading" className="flex flex-col gap-3">
            {ROLES.map((item) => {
              const selected = role === item.id;
              return (
                <label
                  key={item.id}
                  className={`flex min-h-[72px] cursor-pointer items-center gap-4 rounded-2xl border-4 px-5 py-4 transition focus-within:ring-4 focus-within:ring-orange-300 ${
                    selected ? 'border-orange-500 bg-orange-100' : 'border-gray-200 bg-white hover:border-orange-300'
                  }`}
                >
                  <input
                    type="radio"
                    name="role"
                    value={item.id}
                    checked={selected}
                    onChange={() => setRole(item.id)}
                    className="sr-only"
                  />
                  <span className="text-4xl" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span className="flex flex-col">
                    <span className="text-xl font-bold text-gray-900">{item.title}</span>
                    <span className="text-base text-gray-600">{item.desc}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {showErrors && !role && (
            <p className="mt-2 text-lg font-semibold text-red-600" role="alert">
              Please choose who is setting this up.
            </p>
          )}
        </section>

        {/* Consent */}
        <section aria-labelledby="privacy-heading">
          <h2 id="privacy-heading" className="sr-only">
            Privacy consent
          </h2>
          <label
            className={`flex min-h-[72px] cursor-pointer items-start gap-4 rounded-2xl border-4 bg-white px-5 py-4 focus-within:ring-4 focus-within:ring-orange-300 ${
              showErrors && !consent ? 'border-red-400' : consent ? 'border-green-500' : 'border-gray-200'
            }`}
          >
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              required
              aria-required="true"
              className="mt-1 h-8 w-8 shrink-0 cursor-pointer accent-green-600"
            />
            <span className="text-lg leading-relaxed text-gray-800">
              <span className="font-bold">🔒 I agree:</span> Voice recordings are stored only to understand this user
              and can be deleted anytime.
            </span>
          </label>
          {showErrors && !consent && (
            <p className="mt-2 text-lg font-semibold text-red-600" role="alert">
              Please tick the box to continue.
            </p>
          )}
        </section>

        {/* Continue */}
        <div className="flex flex-col gap-2 pb-6">
          <button
            type="button"
            onClick={handleContinue}
            aria-disabled={!canContinue}
            className={`min-h-[64px] w-full rounded-2xl text-2xl font-bold shadow-md transition focus:outline-none focus-visible:ring-4 focus-visible:ring-orange-300 ${
              canContinue
                ? 'bg-orange-500 text-white hover:bg-orange-600 active:scale-[0.98]'
                : 'bg-gray-300 text-gray-600'
            }`}
          >
            Continue →
          </button>
          {!canContinue && (
            <p className="text-center text-base text-gray-500">
              Choose a language, who you are, and tick the privacy box.
            </p>
          )}
          {savedMessage && (
            <p className="text-center text-lg font-semibold text-green-700" role="status">
              {savedMessage}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}