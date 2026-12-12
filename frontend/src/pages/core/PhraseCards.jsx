// Screen 5 – Quick Talk (Phrase Cards)
// Works on its own as a page, or inside TalkScreen as the "None of these" fallback
// (pass `onSelect` and `onClose` props in that case).
import { useState } from 'react';
import {
  PHRASE_CATEGORIES,
  SETTINGS_EVENT,
  addHistory,
  getSettings,
  speak,
  triggerAlert,
  useStored,
} from './coreUtils';

const focusRing = 'focus:outline-none focus-visible:ring-4 focus-visible:ring-yellow-300';

export default function PhraseCardsScreen({ onSelect, onClose }) {
  const settings = useStored(getSettings, SETTINGS_EVENT);
  const lang = settings.language === 'hi-IN' ? 'hi' : 'en';
  const otherLang = lang === 'hi' ? 'en' : 'hi';

  const [activeTab, setActiveTab] = useState(PHRASE_CATEGORIES[0].id);
  const [lastSpoken, setLastSpoken] = useState(null); // { text, urgent, alert: ''|'sending'|'sent' }

  const category = PHRASE_CATEGORIES.find((c) => c.id === activeTab);

  const handleTap = async (phrase) => {
    const text = phrase[lang];
    const item = { text, urgent: !!phrase.urgent };

    // Inside TalkScreen: let the parent speak, show the caption and alert.
    if (onSelect) {
      onSelect(item);
      return;
    }

    addHistory(text, settings.language);
    setLastSpoken({ ...item, alert: item.urgent ? 'sending' : '' });
    speak(text);
    if (item.urgent) {
      if (navigator.vibrate) navigator.vibrate(200);
      await triggerAlert(text);
      setLastSpoken((prev) => (prev && prev.text === text ? { ...prev, alert: 'sent' } : prev));
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <main className="max-w-md mx-auto px-4 pt-4 pb-40">
        {/* Header */}
        <header className="flex items-center gap-3 mb-4">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className={`min-h-[60px] min-w-[60px] px-4 rounded-2xl bg-slate-800 border-2 border-slate-500 text-xl font-bold active:bg-slate-700 ${focusRing}`}
              aria-label="Go back"
            >
              ← Back
            </button>
          )}
          <div>
            <h1 className="text-3xl font-extrabold">Quick Talk</h1>
            <p className="text-lg text-slate-300">Tap a card to speak it</p>
          </div>
        </header>

        {/* Category tabs */}
        <div role="tablist" aria-label="Phrase categories" className="grid grid-cols-2 gap-3 mb-5">
          {PHRASE_CATEGORIES.map((c) => {
            const selected = c.id === activeTab;
            return (
              <button
                key={c.id}
                type="button"
                role="tab"
                id={`tab-${c.id}`}
                aria-selected={selected}
                aria-controls={`panel-${c.id}`}
                onClick={() => setActiveTab(c.id)}
                className={`min-h-[64px] rounded-2xl border-4 text-xl font-bold flex items-center justify-center gap-2 ${focusRing} ${
                  selected
                    ? 'bg-yellow-300 text-slate-900 border-yellow-300'
                    : 'bg-slate-800 text-white border-slate-600 active:bg-slate-700'
                }`}
              >
                <span aria-hidden="true">{c.icon}</span>
                {c.label[lang]}
              </button>
            );
          })}
        </div>

        {/* Phrase grid */}
        <section
          role="tabpanel"
          id={`panel-${category.id}`}
          aria-labelledby={`tab-${category.id}`}
          className="grid grid-cols-2 gap-3"
        >
          {category.phrases.map((p) => (
            <button
              key={p.en}
              type="button"
              onClick={() => handleTap(p)}
              className={`min-h-[120px] rounded-3xl border-4 p-4 text-left flex flex-col justify-between ${focusRing} ${
                p.urgent
                  ? 'bg-red-600 border-red-300 text-white active:bg-red-700'
                  : 'bg-slate-800 border-slate-600 text-white active:bg-slate-700'
              }`}
            >
              {p.urgent && (
                <span className="self-start mb-2 rounded-full bg-white text-red-700 text-sm font-black px-3 py-1">
                  ⚠ URGENT
                </span>
              )}
              <span className="text-2xl font-bold leading-snug">{p[lang]}</span>
              <span className="mt-2 text-base opacity-80">{p[otherLang]}</span>
            </button>
          ))}
        </section>
      </main>

      {/* "Now speaking" bar (only when used as a standalone page) */}
      {lastSpoken && !onSelect && (
        <div className="fixed bottom-0 inset-x-0 z-30" role="status" aria-live="polite">
          <div className="max-w-md mx-auto m-3 rounded-3xl bg-yellow-300 text-slate-900 p-4 shadow-2xl">
            {lastSpoken.urgent && (
              <p className="mb-2 rounded-xl bg-red-600 text-white text-xl font-bold px-3 py-2 text-center">
                {lastSpoken.alert === 'sent' ? '🚨 Caregiver alerted' : '🚨 Alerting caregiver…'}
              </p>
            )}
            <p className="text-3xl font-extrabold leading-tight break-words">{lastSpoken.text}</p>
            <div className="grid grid-cols-2 gap-3 mt-3">
              <button
                type="button"
                onClick={() => speak(lastSpoken.text)}
                className={`min-h-[60px] rounded-2xl bg-slate-900 text-white text-xl font-bold active:bg-slate-700 ${focusRing}`}
              >
                🔁 Replay
              </button>
              <button
                type="button"
                onClick={() => setLastSpoken(null)}
                className={`min-h-[60px] rounded-2xl border-4 border-slate-900 text-xl font-bold active:bg-yellow-400 ${focusRing}`}
              >
                ✓ Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}