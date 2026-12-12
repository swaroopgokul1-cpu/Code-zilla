// frontend/src/pages/onboarding/EnrolmentScreen.jsx
// Screen 3 — record 2–3 samples for each everyday phrase.
// "Start Talking" unlocks when at least 20 phrases have 1+ recording.
// Props (all optional):
//   onFinish({ userId, phrases })  -> called when "Start Talking" is tapped
//   onBack()                       -> called when "Back" is tapped

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  blobToDataUrl,
  createDemoToneWav,
  createRecorder,
  dataUrlToBlob,
  formatDuration,
  isRecordingSupported,
  playBlob,
} from '../../utils/audioRecorder';
import {
  getUserId,
  loadEnrolment,
  loadProfile,
  loadWelcome,
  makeId,
  markOnboardingComplete,
  saveEnrolment,
  uploadPhraseSample,
} from '../../utils/onboardingStorage';

const REQUIRED_PHRASES = 20;
const MAX_SAMPLES = 3;
const RECOMMENDED_SAMPLES = 2;
const MAX_CLIP_MS = 10000; // each phrase clip stops by itself after 10 s
const MIN_CLIP_MS = 500;

const STARTER_PHRASES = [
  { id: 'starter-01', en: 'I want water', hi: 'मुझे पानी चाहिए', isUrgent: false },
  { id: 'starter-02', en: 'I am in pain', hi: 'मुझे दर्द हो रहा है', isUrgent: true },
  { id: 'starter-03', en: 'I need the toilet', hi: 'मुझे टॉयलेट जाना है', isUrgent: false },
  { id: 'starter-04', en: 'Call my son', hi: 'मेरे बेटे को बुलाओ', isUrgent: false },
  { id: 'starter-05', en: 'Help me', hi: 'मेरी मदद करो', isUrgent: true },
  { id: 'starter-06', en: 'I am hungry', hi: 'मुझे भूख लगी है', isUrgent: false },
  { id: 'starter-07', en: 'Call my daughter', hi: 'मेरी बेटी को बुलाओ', isUrgent: false },
  { id: 'starter-08', en: 'Yes', hi: 'हाँ', isUrgent: false },
  { id: 'starter-09', en: 'No', hi: 'नहीं', isUrgent: false },
  { id: 'starter-10', en: 'Thank you', hi: 'धन्यवाद', isUrgent: false },
  { id: 'starter-11', en: 'I feel tired', hi: 'मुझे थकान हो रही है', isUrgent: false },
  { id: 'starter-12', en: 'I feel cold', hi: 'मुझे ठंड लग रही है', isUrgent: false },
  { id: 'starter-13', en: 'I feel hot', hi: 'मुझे गर्मी लग रही है', isUrgent: false },
  { id: 'starter-14', en: 'I want to sleep', hi: 'मुझे सोना है', isUrgent: false },
  { id: 'starter-15', en: 'I need my medicine', hi: 'मुझे मेरी दवाई चाहिए', isUrgent: false },
  { id: 'starter-16', en: 'Please wait', hi: 'कृपया रुकिए', isUrgent: false },
  { id: 'starter-17', en: 'Please say that again', hi: 'कृपया दोबारा बोलिए', isUrgent: false },
  { id: 'starter-18', en: 'I cannot breathe properly', hi: 'मुझे साँस लेने में तकलीफ़ है', isUrgent: true },
  { id: 'starter-19', en: 'Call the doctor', hi: 'डॉक्टर को बुलाओ', isUrgent: true },
  { id: 'starter-20', en: 'Turn on the fan', hi: 'पंखा चला दो', isUrgent: false },
];

function buildStarterList() {
  return STARTER_PHRASES.map((phrase) => ({ ...phrase, custom: false, samples: [] }));
}

/** Uses saved phrases if there are any, and makes sure all 20 starters exist. */
function initialPhrases() {
  const saved = loadEnrolment(dataUrlToBlob);
  if (!saved || saved.length === 0) return buildStarterList();
  const cleaned = saved.map((phrase) => ({
    ...phrase,
    samples: phrase.samples.map((sample) => ({ ...sample, uploading: false })),
  }));
  const savedIds = new Set(cleaned.map((phrase) => phrase.id));
  const missing = buildStarterList().filter((phrase) => !savedIds.has(phrase.id));
  return [...cleaned, ...missing];
}

function phraseLabels(phrase, language) {
  if (phrase.custom) return { primary: phrase.text, secondary: '', primaryLang: undefined, secondaryLang: undefined };
  if (language === 'hi-IN') return { primary: phrase.hi, secondary: phrase.en, primaryLang: 'hi', secondaryLang: 'en' };
  return { primary: phrase.en, secondary: phrase.hi, primaryLang: 'en', secondaryLang: 'hi' };
}

export default function EnrolmentScreen({ onFinish, onBack }) {
  const [language] = useState(() => loadProfile()?.language || loadWelcome()?.language || 'hi-IN');
  const [userId] = useState(() => getUserId());
  const [phrases, setPhrases] = useState(initialPhrases);
  const [recordingId, setRecordingId] = useState(null);
  const [startingId, setStartingId] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [playingSampleId, setPlayingSampleId] = useState(null);
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [storageWarning, setStorageWarning] = useState(false);
  const [newPhrase, setNewPhrase] = useState('');
  const [newPhraseError, setNewPhraseError] = useState('');
  const [finished, setFinished] = useState(false);

  const recorderRef = useRef(null);
  const playerRef = useRef(null);
  const supported = useMemo(() => isRecordingSupported(), []);

  // Save to localStorage every time phrases change.
  useEffect(() => {
    const result = saveEnrolment(phrases);
    setStorageWarning(!result.audioSaved);
  }, [phrases]);

  // Stop the mic and any audio if the user leaves this screen.
  useEffect(
    () => () => {
      if (recorderRef.current) recorderRef.current.cancel();
      if (playerRef.current) playerRef.current.stop();
    },
    []
  );

  const recordedCount = phrases.filter((phrase) => phrase.samples.length > 0).length;
  const canStart = recordedCount >= REQUIRED_PHRASES;
  const remaining = Math.max(0, REQUIRED_PHRASES - recordedCount);
  const progressPercent = Math.round((Math.min(recordedCount, REQUIRED_PHRASES) / REQUIRED_PHRASES) * 100);
  const hasDemoSamples = phrases.some((phrase) => phrase.samples.some((sample) => sample.demo));
  const isBusy = Boolean(recordingId || startingId);

  function updatePhrase(id, updater) {
    setPhrases((list) => list.map((phrase) => (phrase.id === id ? updater(phrase) : phrase)));
  }

  function stopPlayback() {
    if (playerRef.current) playerRef.current.stop();
    playerRef.current = null;
    setPlayingSampleId(null);
  }

  async function handleRecordingFinished(phrase, result, replaceSampleId) {
    recorderRef.current = null;
    setRecordingId(null);
    setElapsed(0);

    if (result.durationMs < MIN_CLIP_MS) {
      setError('That was too short. Tap Record, say the phrase, then tap Stop.');
      return;
    }

    let dataUrl;
    try {
      dataUrl = await blobToDataUrl(result.blob);
    } catch (err) {
      dataUrl = undefined;
    }

    const sample = {
      id: makeId('sample'),
      blob: result.blob,
      dataUrl,
      durationMs: result.durationMs,
      mimeType: result.mimeType,
      createdAt: new Date().toISOString(),
      synced: false,
      uploading: true,
      demo: false,
    };

    updatePhrase(phrase.id, (current) => {
      let samples;
      if (replaceSampleId && current.samples.some((s) => s.id === replaceSampleId)) {
        samples = current.samples.map((s) => (s.id === replaceSampleId ? sample : s));
      } else {
        samples = [...current.samples, sample];
      }
      return { ...current, samples: samples.slice(0, MAX_SAMPLES) };
    });
    setAnnouncement(`Recording saved for "${phraseLabels(phrase, language).primary}".`);

    const synced = await uploadPhraseSample(
      userId,
      phraseLabels(phrase, language).primary,
      Boolean(phrase.isUrgent),
      result.blob
    );
    updatePhrase(phrase.id, (current) => ({
      ...current,
      samples: current.samples.map((s) => (s.id === sample.id ? { ...s, synced, uploading: false } : s)),
    }));
  }

  async function startRecording(phrase, replaceSampleId = null) {
    if (recorderRef.current) return; // only one recording at a time
    if (!replaceSampleId && phrase.samples.length >= MAX_SAMPLES) return;

    setError('');
    stopPlayback();

    const recorder = createRecorder({
      maxDurationMs: MAX_CLIP_MS,
      onTick: setElapsed,
      onStop: (result) => handleRecordingFinished(phrase, result, replaceSampleId),
      onError: (err) => {
        recorderRef.current = null;
        setRecordingId(null);
        setElapsed(0);
        setError(err.message);
      },
    });
    recorderRef.current = recorder;
    setStartingId(phrase.id);

    try {
      await recorder.start();
      setRecordingId(phrase.id);
      setAnnouncement(`Recording "${phraseLabels(phrase, language).primary}". Tap stop when done.`);
    } catch (err) {
      recorderRef.current = null;
      setError(err.message);
    } finally {
      setStartingId(null);
    }
  }

  function stopRecording() {
    if (recorderRef.current) recorderRef.current.stop();
  }

  function togglePlay(sample) {
    if (playingSampleId === sample.id) {
      stopPlayback();
      return;
    }
    stopPlayback();
    const player = playBlob(sample.blob, {
      onEnd: () => {
        if (playerRef.current === player) playerRef.current = null;
        setPlayingSampleId((current) => (current === sample.id ? null : current));
      },
    });
    playerRef.current = player;
    setPlayingSampleId(sample.id);
  }

  function deleteSample(phraseId, sampleId) {
    if (playingSampleId === sampleId) stopPlayback();
    updatePhrase(phraseId, (phrase) => ({
      ...phrase,
      samples: phrase.samples.filter((sample) => sample.id !== sampleId),
    }));
    setAnnouncement('Recording deleted.');
  }

  function toggleUrgent(phraseId) {
    updatePhrase(phraseId, (phrase) => ({ ...phrase, isUrgent: !phrase.isUrgent }));
  }

  function addCustomPhrase(event) {
    event.preventDefault();
    const text = newPhrase.trim().replace(/\s+/g, ' ');
    if (text.length < 2) {
      setNewPhraseError('Please type a phrase first.');
      return;
    }
    const lower = text.toLowerCase();
    const duplicate = phrases.some((phrase) =>
      [phrase.text, phrase.en, phrase.hi].some((value) => value && value.toLowerCase() === lower)
    );
    if (duplicate) {
      setNewPhraseError('This phrase is already in the list.');
      return;
    }
    const phrase = { id: makeId('custom'), text, custom: true, isUrgent: false, samples: [] };
    setPhrases((list) => [phrase, ...list]);
    setNewPhrase('');
    setNewPhraseError('');
    setAnnouncement(`Added "${text}". It is now at the top of the list.`);
  }

  function deletePhrase(phrase) {
    if (phrase.samples.length > 0 && !window.confirm(`Delete "${phrase.text}" and its recordings?`)) return;
    stopPlayback();
    setPhrases((list) => list.filter((item) => item.id !== phrase.id));
  }

  async function handleDemoQuickFill() {
    stopPlayback();
    setError('');
    const toneBlob = createDemoToneWav(700);
    const dataUrl = await blobToDataUrl(toneBlob);
    setPhrases((list) => {
      let needed = Math.max(0, REQUIRED_PHRASES - list.filter((p) => p.samples.length > 0).length);
      return list.map((phrase) => {
        if (needed <= 0 || phrase.samples.length > 0) return phrase;
        needed -= 1;
        return {
          ...phrase,
          samples: [
            {
              id: makeId('demo'),
              blob: toneBlob,
              dataUrl,
              durationMs: 700,
              mimeType: 'audio/wav',
              createdAt: new Date().toISOString(),
              synced: false,
              uploading: false,
              demo: true,
            },
          ],
        };
      });
    });
    setAnnouncement('Demo recordings added. Start Talking is now unlocked.');
  }

  function removeDemoSamples() {
    stopPlayback();
    setPhrases((list) =>
      list.map((phrase) => ({ ...phrase, samples: phrase.samples.filter((sample) => !sample.demo) }))
    );
    setAnnouncement('Demo recordings removed.');
  }

  function handleStartTalking() {
    if (!canStart) return;
    stopPlayback();
    const summary = { userId, phraseCount: recordedCount };
    markOnboardingComplete(summary);
    if (onFinish) onFinish({ userId, phrases });
    else setFinished(true);
  }

  if (finished) {
    return (
      <main className="min-h-screen bg-gradient-to-b from-green-50 to-white">
        <div className="max-w-md mx-auto px-5 py-16 text-center flex flex-col gap-6">
          <div className="text-7xl" aria-hidden="true">
            🎉
          </div>
          <h1 className="text-4xl font-extrabold text-gray-900">All set!</h1>
          <p className="text-xl text-gray-700">
            {recordedCount} phrases are recorded. VaakSetu is ready to listen.
          </p>
          <button
            type="button"
            onClick={() => setFinished(false)}
            className="min-h-[56px] w-full rounded-2xl border-4 border-gray-200 bg-white text-xl font-semibold text-gray-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-gray-300"
          >
            ← Back to my phrases
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gradient-to-b from-orange-50 to-white">
      <div className="max-w-md mx-auto px-5 pb-10">
        {/* Screen-reader announcements */}
        <p className="sr-only" aria-live="polite" role="status">
          {announcement}
        </p>

        <header className="pt-8 pb-4">
          <h1 className="text-3xl font-extrabold text-gray-900">Teach VaakSetu your voice</h1>
          <p className="mt-2 text-lg text-gray-600">
            Tap <span className="font-bold">Record</span>, say the phrase in your own way, then tap{' '}
            <span className="font-bold">Stop</span>. Record each phrase {RECOMMENDED_SAMPLES}–{MAX_SAMPLES} times.
          </p>
        </header>

        {/* Sticky progress bar */}
        <div className="sticky top-0 z-20 -mx-5 border-b-2 border-orange-100 bg-white/95 px-5 py-3 shadow-sm backdrop-blur">
          <div className="flex items-center justify-between text-xl font-bold text-gray-900">
            <span>
              {recordedCount} / {REQUIRED_PHRASES} phrases recorded
            </span>
            <span className={canStart ? 'text-green-600' : 'text-gray-500'}>{canStart ? '✓ Ready' : `${progressPercent}%`}</span>
          </div>
          <div
            className="mt-2 h-4 w-full overflow-hidden rounded-full bg-gray-200"
            role="progressbar"
            aria-label="Phrases recorded"
            aria-valuemin={0}
            aria-valuemax={REQUIRED_PHRASES}
            aria-valuenow={Math.min(recordedCount, REQUIRED_PHRASES)}
          >
            <div
              className={`h-full rounded-full transition-all duration-500 ${canStart ? 'bg-green-500' : 'bg-orange-500'}`}
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>

        {/* Banners */}
        <div className="mt-4 flex flex-col gap-3">
          {!supported && (
            <div className="rounded-2xl border-l-8 border-red-500 bg-red-50 p-4 text-lg text-red-900" role="alert">
              This browser cannot record audio. Please open VaakSetu in Chrome, Edge or Safari. (On a phone, the page must
              use <span className="font-bold">https://</span>.)
            </div>
          )}
          {error && (
            <div
              className="flex items-start justify-between gap-3 rounded-2xl border-l-8 border-red-500 bg-red-50 p-4"
              role="alert"
            >
              <p className="text-lg text-red-900">{error}</p>
              <button
                type="button"
                onClick={() => setError('')}
                className="min-h-[56px] min-w-[56px] rounded-xl text-2xl text-red-700 hover:bg-red-100 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-200"
                aria-label="Dismiss message"
              >
                ✕
              </button>
            </div>
          )}
          {storageWarning && (
            <div className="rounded-2xl border-l-8 border-yellow-500 bg-yellow-50 p-4 text-lg text-yellow-900" role="status">
              This device is almost out of storage, so new recordings may not be kept after you close the page. Recordings
              marked ☁️ are safe on the server.
            </div>
          )}
          <div className="rounded-2xl border-l-8 border-blue-500 bg-blue-50 p-4 text-lg text-blue-900">
            💡 Use a quiet room and hold the phone about a hand&apos;s length from your mouth.
          </div>
        </div>

        {/* Add custom phrase */}
        <form onSubmit={addCustomPhrase} className="mt-6 flex flex-col gap-2" noValidate>
          <label htmlFor="custom-phrase" className="text-2xl font-bold text-gray-900">
            Add my own phrase
          </label>
          <div className="flex gap-2">
            <input
              id="custom-phrase"
              type="text"
              value={newPhrase}
              onChange={(e) => {
                setNewPhrase(e.target.value);
                if (newPhraseError) setNewPhraseError('');
              }}
              placeholder="e.g. Open the window / खिड़की खोलो"
              maxLength={80}
              aria-invalid={Boolean(newPhraseError)}
              aria-describedby={newPhraseError ? 'custom-phrase-error' : undefined}
              className="min-h-[56px] min-w-0 flex-1 rounded-xl border-4 border-gray-200 bg-white px-4 text-xl text-gray-900 placeholder-gray-400 focus:border-orange-500 focus:outline-none focus:ring-4 focus:ring-orange-200"
            />
            <button
              type="submit"
              className="min-h-[56px] shrink-0 rounded-xl bg-orange-500 px-5 text-xl font-bold text-white hover:bg-orange-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-orange-300"
            >
              + Add
            </button>
          </div>
          {newPhraseError && (
            <p id="custom-phrase-error" className="text-lg font-semibold text-red-600" role="alert">
              {newPhraseError}
            </p>
          )}
        </form>

        {/* Phrase list */}
        <ul className="mt-6 flex flex-col gap-4">
          {phrases.map((phrase) => {
            const { primary, secondary, primaryLang, secondaryLang } = phraseLabels(phrase, language);
            const isRecording = recordingId === phrase.id;
            const isStarting = startingId === phrase.id;
            const count = phrase.samples.length;
            const isFull = count >= MAX_SAMPLES;
            const recordDisabled = !supported || (isBusy && !isRecording) || (isFull && !isRecording);

            let cardBorder = 'border-gray-200';
            if (isRecording) cardBorder = 'border-red-500';
            else if (count > 0) cardBorder = 'border-green-400';

            return (
              <li key={phrase.id} className={`rounded-3xl border-4 bg-white p-4 shadow-sm ${cardBorder}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-2xl font-bold text-gray-900" lang={primaryLang}>
                      {primary}
                    </p>
                    {secondary && (
                      <p className="break-words text-lg text-gray-500" lang={secondaryLang}>
                        {secondary}
                      </p>
                    )}
                    <p className="mt-1 text-base font-semibold text-gray-600">
                      {count > 0 ? '✅ ' : ''}
                      {count} / {MAX_SAMPLES} samples
                      {count > 0 && count < RECOMMENDED_SAMPLES ? ' · 1 more recommended' : ''}
                      {phrase.custom ? ' · My phrase' : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleUrgent(phrase.id)}
                    aria-pressed={Boolean(phrase.isUrgent)}
                    aria-label={`Urgent: ${phrase.isUrgent ? 'on' : 'off'} for ${primary}`}
                    className={`min-h-[56px] shrink-0 rounded-full border-4 px-4 text-base font-bold transition focus:outline-none focus-visible:ring-4 focus-visible:ring-red-200 ${
                      phrase.isUrgent ? 'border-red-600 bg-red-600 text-white' : 'border-red-200 bg-white text-red-600'
                    }`}
                  >
                    🚨 Urgent
                  </button>
                </div>

                {phrase.isUrgent && (
                  <p className="mt-2 text-base font-semibold text-red-700">Caregivers will be alerted when this is said.</p>
                )}

                {/* Record / Stop */}
                <button
                  type="button"
                  onClick={() => (isRecording ? stopRecording() : startRecording(phrase))}
                  disabled={recordDisabled}
                  aria-label={isRecording ? `Stop recording ${primary}` : `Record ${primary}`}
                  className={`mt-4 flex min-h-[64px] w-full items-center justify-center gap-3 rounded-2xl text-xl font-bold transition focus:outline-none focus-visible:ring-4 ${
                    isRecording
                      ? 'border-4 border-red-500 bg-red-50 text-red-700 focus-visible:ring-red-200'
                      : 'bg-orange-500 text-white hover:bg-orange-600 focus-visible:ring-orange-300 disabled:bg-gray-200 disabled:text-gray-500'
                  }`}
                >
                  {isRecording ? (
                    <>
                      <span className="relative flex h-5 w-5" aria-hidden="true">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
                        <span className="relative inline-flex h-5 w-5 rounded-full bg-red-600" />
                      </span>
                      Recording… {formatDuration(elapsed)} / {formatDuration(MAX_CLIP_MS)} · Tap to stop
                    </>
                  ) : isStarting ? (
                    'Starting microphone…'
                  ) : isFull ? (
                    `✓ ${MAX_SAMPLES} samples recorded`
                  ) : (
                    <>🎙️ Record sample {count + 1}</>
                  )}
                </button>

                {/* Samples */}
                {count > 0 && (
                  <ol className="mt-3 flex flex-col gap-3">
                    {phrase.samples.map((sample, index) => {
                      const isPlaying = playingSampleId === sample.id;
                      let syncLabel = '📱 On this device';
                      if (sample.demo) syncLabel = '🧪 Demo';
                      else if (sample.uploading) syncLabel = '⏳ Uploading…';
                      else if (sample.synced) syncLabel = '☁️ Saved';
                      return (
                        <li key={sample.id} className="rounded-2xl bg-gray-50 p-3">
                          <p className="mb-2 text-base font-semibold text-gray-700">
                            Sample {index + 1} · {formatDuration(sample.durationMs)} · {syncLabel}
                          </p>
                          <div className="grid grid-cols-3 gap-2">
                            <button
                              type="button"
                              onClick={() => togglePlay(sample)}
                              disabled={isBusy}
                              aria-label={`${isPlaying ? 'Stop' : 'Play'} sample ${index + 1} of ${primary}`}
                              className={`min-h-[56px] rounded-xl text-base font-bold focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-200 disabled:opacity-50 ${
                                isPlaying ? 'bg-blue-600 text-white' : 'border-4 border-blue-200 bg-white text-blue-700'
                              }`}
                            >
                              {isPlaying ? '■ Stop' : '▶ Play'}
                            </button>
                            <button
                              type="button"
                              onClick={() => startRecording(phrase, sample.id)}
                              disabled={!supported || isBusy}
                              aria-label={`Re-record sample ${index + 1} of ${primary}`}
                              className="min-h-[56px] rounded-xl border-4 border-orange-200 bg-white text-base font-bold text-orange-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-orange-200 disabled:opacity-50"
                            >
                              🔁 Redo
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteSample(phrase.id, sample.id)}
                              disabled={isBusy}
                              aria-label={`Delete sample ${index + 1} of ${primary}`}
                              className="min-h-[56px] rounded-xl border-4 border-red-200 bg-white text-base font-bold text-red-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-200 disabled:opacity-50"
                            >
                              🗑 Delete
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}

                {phrase.custom && (
                  <button
                    type="button"
                    onClick={() => deletePhrase(phrase)}
                    disabled={isBusy}
                    className="mt-3 min-h-[56px] w-full rounded-xl text-base font-semibold text-gray-500 hover:bg-gray-100 focus:outline-none focus-visible:ring-4 focus-visible:ring-gray-200 disabled:opacity-50"
                  >
                    Remove this phrase
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        {/* Bottom actions */}
        <div className="mt-8 flex flex-col gap-3">
          <button
            type="button"
            onClick={handleStartTalking}
            disabled={!canStart || isBusy}
            className="min-h-[72px] w-full rounded-2xl bg-green-600 text-2xl font-extrabold text-white shadow-lg transition hover:bg-green-700 active:scale-[0.98] focus:outline-none focus-visible:ring-4 focus-visible:ring-green-300 disabled:bg-gray-300 disabled:text-gray-600 disabled:shadow-none"
          >
            {canStart ? '🗣️ Start Talking' : '🔒 Start Talking'}
          </button>
          <p className="text-center text-lg text-gray-600">
            {canStart
              ? 'Great job! You can keep adding samples to make VaakSetu even better.'
              : `Record ${remaining} more phrase${remaining === 1 ? '' : 's'} to unlock.`}
          </p>

          {onBack && (
            <button
              type="button"
              onClick={onBack}
              disabled={isBusy}
              className="min-h-[56px] w-full rounded-2xl border-4 border-gray-200 bg-white text-xl font-semibold text-gray-700 hover:bg-gray-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-gray-300 disabled:opacity-50"
            >
              ← Back
            </button>
          )}

          <div className="mt-6 rounded-2xl border-4 border-dashed border-gray-300 p-4">
            <p className="mb-3 text-base text-gray-600">
              For hackathon judges: fills empty phrases with short test beeps so you can try the app quickly. Demo beeps
              are not uploaded.
            </p>
            <button
              type="button"
              onClick={handleDemoQuickFill}
              disabled={canStart || isBusy}
              className="min-h-[56px] w-full rounded-xl bg-gray-700 text-lg font-bold text-white hover:bg-gray-800 focus:outline-none focus-visible:ring-4 focus-visible:ring-gray-300 disabled:bg-gray-200 disabled:text-gray-500"
            >
              🧪 Demo Quick-Fill (20 phrases)
            </button>
            {hasDemoSamples && (
              <button
                type="button"
                onClick={removeDemoSamples}
                disabled={isBusy}
                className="mt-2 min-h-[56px] w-full rounded-xl text-lg font-semibold text-gray-600 hover:bg-gray-100 focus:outline-none focus-visible:ring-4 focus-visible:ring-gray-200 disabled:opacity-50"
              >
                Remove demo recordings
              </button>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}