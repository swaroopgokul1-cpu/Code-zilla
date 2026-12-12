import { useState } from 'react';
import { useUser, phraseText, LANGUAGES } from '../../context/UserContext';
import api, { isUsingMock, speak } from '../../services/api';

export default function PlaceholderCore({ title = 'Screen', owner = 'Raghav', expectedFile = '' }) {
  const { profile, language, voice, speed, phrases } = useUser();
  const [check, setCheck] = useState({ state: 'idle', text: '' });
  const [speaking, setSpeaking] = useState(false);

  const languageLabel = LANGUAGES.find((l) => l.code === language)?.label || language;
  const sample = phrases[0];

  const testConnection = async () => {
    setCheck({ state: 'loading', text: 'Checking connection…' });
    try {
      await api.health();
      setCheck({
        state: 'done',
        text: isUsingMock()
          ? 'Backend is offline. Mock mode is working ✅'
          : 'Connected to the real backend ✅',
      });
    } catch (err) {
      setCheck({ state: 'error', text: `Error: ${err.message}` });
    }
  };

  const saySample = async () => {
    setSpeaking(true);
    await speak(phraseText(sample, language), { language, voice, speed });
    setSpeaking(false);
  };

  return (
    <section aria-labelledby="core-title">
      <h1 id="core-title" className="text-4xl font-black leading-tight">
        {title}
      </h1>
      <p className="mt-2 text-xl text-slate-300">
        {profile.name ? `Hello, ${profile.name}` : 'Temporary placeholder screen'}
      </p>

      <div className="mt-6 rounded-3xl border-2 border-dashed border-slate-600 bg-slate-900 p-5">
        <p className="text-lg text-slate-300">{owner} will replace this by adding:</p>
        <code className="mt-3 block break-all rounded-xl bg-slate-950 p-3 text-base text-amber-300">
          {expectedFile}
        </code>
      </div>

      <dl className="mt-6 grid grid-cols-3 gap-3 text-center">
        <div className="rounded-2xl bg-slate-900 p-3">
          <dt className="text-sm text-slate-400">Language</dt>
          <dd className="text-base font-bold">{languageLabel}</dd>
        </div>
        <div className="rounded-2xl bg-slate-900 p-3">
          <dt className="text-sm text-slate-400">Voice</dt>
          <dd className="text-base font-bold capitalize">{voice}</dd>
        </div>
        <div className="rounded-2xl bg-slate-900 p-3">
          <dt className="text-sm text-slate-400">Speed</dt>
          <dd className="text-base font-bold">{speed}×</dd>
        </div>
      </dl>

      <div className="mt-6 flex flex-col gap-3">
        <button
          type="button"
          onClick={testConnection}
          disabled={check.state === 'loading'}
          className="min-h-16 rounded-2xl bg-amber-400 px-6 text-xl font-black text-slate-950 active:scale-[0.98]"
        >
          Test backend connection
        </button>
        <button
          type="button"
          onClick={saySample}
          disabled={speaking || !sample}
          className="min-h-16 rounded-2xl border-2 border-white px-6 text-xl font-bold text-white active:scale-[0.98]"
        >
          {speaking ? 'Speaking…' : `🔊 Say “${phraseText(sample, language)}”`}
        </button>
      </div>

      <p
        role="status"
        aria-live="polite"
        className={`mt-4 min-h-8 text-lg ${check.state === 'error' ? 'text-red-400' : 'text-emerald-300'}`}
      >
        {check.text}
      </p>
    </section>
  );
}