// Screen 4 – Home / Talk screen
// Tap mic -> record (auto-stops on silence) -> "Understanding…" -> 3 guess cards.
// Nothing is spoken until the user taps a card. Urgent phrases alert the caregiver.
import { useEffect, useRef, useState } from 'react';
import PhraseCardsScreen from './PhraseCards';
import {
  ALERTS_EVENT,
  addHistory,
  api,
  formatTime,
  getAlerts,
  getSettings,
  getUserId,
  isUrgentText,
  normalizeGuesses,
  speak,
  stopSpeaking,
  triggerAlert,
  useStored,
} from './coreUtils';

const SILENCE_MS = 2000; // stop after 2 s of quiet (dysarthric speech has longer pauses)
const NO_SPEECH_MS = 8000; // stop if nothing is heard at all for 8 s
const MAX_MS = 20000; // hard limit per recording
const SPEECH_THRESHOLD = 0.02; // loudness that counts as speech
const SOS_HOLD_MS = 1500; // how long to hold the SOS button

const focusRing = 'focus:outline-none focus-visible:ring-4 focus-visible:ring-yellow-300';

function MicIcon({ className }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" fill="currentColor" />
      <path d="M5 11a7 7 0 0 0 14 0" strokeLinecap="round" />
      <path d="M12 18v4M8 22h8" strokeLinecap="round" />
    </svg>
  );
}

function AckBanner({ alert, onDismiss }) {
  return (
    <div role="status" aria-live="assertive" className="mt-4 rounded-2xl bg-green-600 text-white p-4 flex items-center gap-3">
      <p className="flex-1 text-2xl font-bold">
        ✅ Caregiver is coming!
        <span className="block text-base font-normal">
          Replied at {formatTime(alert.ackAt)} to “{alert.text}”
        </span>
      </p>
      <button
        type="button"
        onClick={onDismiss}
        className={`min-h-[60px] min-w-[60px] rounded-xl bg-green-800 text-xl font-bold ${focusRing}`}
        aria-label="Dismiss caregiver message"
      >
        ✕
      </button>
    </div>
  );
}

export default function TalkScreen() {
  const [phase, setPhase] = useState('idle'); // idle | recording | processing | results
  const [guesses, setGuesses] = useState([]);
  const [error, setError] = useState('');
  const [level, setLevel] = useState(0);
  const [caption, setCaption] = useState(null); // { text, urgent }
  const [alertStatus, setAlertStatus] = useState(''); // '' | sending | sent
  const [fallback, setFallback] = useState(null); // null | menu | phrases | keyboard
  const [typed, setTyped] = useState('');
  const [sosProgress, setSosProgress] = useState(0);
  const [dismissedAckId, setDismissedAckId] = useState(null);

  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const audioCtxRef = useRef(null);
  const rafRef = useRef(null);
  const lastLevelRef = useRef(0);
  const sosTimerRef = useRef(null);
  const sosStartRef = useRef(0);

  // Caregiver "I'm coming" replies (from the Alerts screen / caregiver device)
  const alerts = useStored(getAlerts, ALERTS_EVENT);
  const latestAck = alerts.find(
    (a) => a.status === 'acknowledged' && a.ackAt && Date.now() - new Date(a.ackAt).getTime() < 15 * 60 * 1000
  );
  const showAck = latestAck && latestAck.id !== dismissedAckId;

  /* ---------------- cleanup ---------------- */
  const cleanupAudio = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      audioCtxRef.current.close().catch(() => {});
    }
    audioCtxRef.current = null;
    lastLevelRef.current = 0;
    setLevel(0);
  };

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (recorderRef.current && recorderRef.current.state === 'recording') {
        recorderRef.current.onstop = null;
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') audioCtxRef.current.close().catch(() => {});
      clearInterval(sosTimerRef.current);
      stopSpeaking();
    };
  }, []);

  /* ---------------- recording ---------------- */
  const stopRecording = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    const rec = recorderRef.current;
    if (rec && rec.state === 'recording') rec.stop();
    else cleanupAudio();
  };

  const startSilenceDetection = (stream) => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return; // no auto-stop, user taps to stop
    const ctx = new AudioCtx();
    audioCtxRef.current = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);

    const startedAt = Date.now();
    let lastLoud = startedAt;
    let heardSpeech = false;

    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      const shown = Math.min(1, rms * 8);
      if (Math.abs(shown - lastLevelRef.current) > 0.05) {
        lastLevelRef.current = shown;
        setLevel(shown);
      }

      const now = Date.now();
      if (rms > SPEECH_THRESHOLD) {
        lastLoud = now;
        heardSpeech = true;
      }
      const silenceDone = heardSpeech && now - lastLoud > SILENCE_MS;
      const nothingHeard = !heardSpeech && now - startedAt > NO_SPEECH_MS;
      if (silenceDone || nothingHeard || now - startedAt > MAX_MS) {
        stopRecording();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
  };

  const processRecording = async () => {
    const blob = new Blob(chunksRef.current, { type: recorderRef.current?.mimeType || 'audio/webm' });
    cleanupAudio();

    if (blob.size < 1500) {
      setPhase('idle');
      setError("I didn't hear anything. Tap the microphone and try again.");
      return;
    }

    setPhase('processing');
    try {
      if (typeof api.recognizeSpeech !== 'function') throw new Error('recognizeSpeech missing');
      const { language } = getSettings();
      const res = await api.recognizeSpeech(getUserId(), blob, language);
      const top = normalizeGuesses(res);
      if (!top.length) throw new Error('No guesses returned');
      setGuesses(top);
      setPhase('results');
    } catch (err) {
      console.warn('recognizeSpeech failed', err);
      setGuesses([]);
      setPhase('results');
      setError('Sorry, I could not understand that. Try again, or tap “None of these”.');
    }
  };

  const startRecording = async () => {
    setError('');
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setError('This browser cannot record audio. Please use Chrome.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      streamRef.current = stream;
      const mimeType =
        ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) =>
          window.MediaRecorder.isTypeSupported?.(t)
        ) || '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = processRecording;
      recorderRef.current = recorder;
      recorder.start(250);
      setPhase('recording');
      if (navigator.vibrate) navigator.vibrate(60);
      startSilenceDetection(stream);
    } catch (err) {
      console.warn(err);
      cleanupAudio();
      setPhase('idle');
      setError('Please allow microphone access (click the 🔒 icon in the address bar), then try again.');
    }
  };

  const onMicPress = () => {
    if (phase === 'recording') {
      stopRecording();
    } else if (phase !== 'processing') {
      stopSpeaking();
      setGuesses([]);
      startRecording();
    }
  };

  /* ---------------- confirming a sentence ---------------- */
  const confirmPhrase = (item) => {
    const { language } = getSettings();
    const urgent = item.urgent ?? isUrgentText(item.text);
    setFallback(null);
    setError('');
    setCaption({ text: item.text, urgent });
    setAlertStatus('');
    addHistory(item.text, language);
    speak(item.text);
    if (urgent) {
      setAlertStatus('sending');
      triggerAlert(item.text).then(() => setAlertStatus('sent'));
    }
  };

  const closeCaption = () => {
    stopSpeaking();
    setCaption(null);
    setGuesses([]);
    setPhase('idle');
  };

  /* ---------------- SOS long-press ---------------- */
  const cancelSos = () => {
    clearInterval(sosTimerRef.current);
    sosTimerRef.current = null;
    setSosProgress(0);
  };

  const fireSos = () => {
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    const { language } = getSettings();
    const text = language === 'hi-IN' ? 'मुझे तुरंत मदद चाहिए!' : 'I need help right now!';
    confirmPhrase({ text, urgent: true });
  };

  const startSos = () => {
    if (sosTimerRef.current) return;
    sosStartRef.current = Date.now();
    sosTimerRef.current = setInterval(() => {
      const p = Math.min(1, (Date.now() - sosStartRef.current) / SOS_HOLD_MS);
      setSosProgress(p);
      if (p >= 1) {
        cancelSos();
        fireSos();
      }
    }, 50);
  };

  const sosKeyDown = (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
      e.preventDefault();
      startSos();
    }
  };
  const sosKeyUp = (e) => {
    if (e.key === 'Enter' || e.key === ' ') cancelSos();
  };

  /* ---------------- render ---------------- */
  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <main className="max-w-md mx-auto min-h-screen flex flex-col px-4 pt-4 pb-8">
        {/* Top bar with SOS */}
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-extrabold">VaakSetu</h1>
          <button
            type="button"
            onPointerDown={startSos}
            onPointerUp={cancelSos}
            onPointerLeave={cancelSos}
            onPointerCancel={cancelSos}
            onKeyDown={sosKeyDown}
            onKeyUp={sosKeyUp}
            onContextMenu={(e) => e.preventDefault()}
            aria-label="SOS. Press and hold to alert your caregiver"
            className={`relative overflow-hidden min-h-[64px] px-6 rounded-2xl bg-red-600 text-white text-xl font-black select-none touch-none ${focusRing}`}
          >
            <span
              className="absolute inset-y-0 left-0 bg-red-900"
              style={{ width: `${sosProgress * 100}%` }}
              aria-hidden="true"
            />
            <span className="relative">🆘 {sosProgress > 0 ? 'Keep holding…' : 'Hold for SOS'}</span>
          </button>
        </div>

        {showAck && <AckBanner alert={latestAck} onDismiss={() => setDismissedAckId(latestAck.id)} />}

        {error && (
          <div role="alert" className="mt-4 rounded-2xl bg-amber-300 text-slate-900 p-4 text-xl font-semibold">
            {error}
          </div>
        )}

        <section className="flex-1 flex flex-col items-center justify-center py-6">
          {/* Mic (idle / recording) */}
          {(phase === 'idle' || phase === 'recording') && (
            <>
              <div className="relative flex items-center justify-center w-72 h-72">
                {phase === 'recording' && (
                  <span
                    className="absolute w-64 h-64 rounded-full bg-red-500 opacity-30 transition-transform duration-100"
                    style={{ transform: `scale(${1 + level * 0.35})` }}
                    aria-hidden="true"
                  />
                )}
                <button
                  type="button"
                  onClick={onMicPress}
                  aria-label={phase === 'recording' ? 'Stop recording' : 'Start talking'}
                  aria-pressed={phase === 'recording'}
                  className={`relative w-56 h-56 rounded-full flex items-center justify-center shadow-2xl border-8 ${focusRing} ${
                    phase === 'recording'
                      ? 'bg-red-600 border-red-300 active:bg-red-700'
                      : 'bg-blue-600 border-blue-300 active:bg-blue-700'
                  }`}
                >
                  {phase === 'recording' ? (
                    <span className="w-20 h-20 rounded-2xl bg-white" aria-hidden="true" />
                  ) : (
                    <MicIcon className="w-28 h-28 text-white" />
                  )}
                </button>
              </div>
              <p className="mt-6 text-3xl font-bold text-center" aria-live="polite">
                {phase === 'recording' ? 'Listening… tap to stop' : 'Tap to talk'}
              </p>
              <p className="mt-2 text-lg text-slate-300 text-center">
                {phase === 'recording'
                  ? 'I will stop by myself when you pause.'
                  : 'Speak at your own pace. Take your time.'}
              </p>
              {phase === 'idle' && (
                <button
                  type="button"
                  onClick={() => setFallback('phrases')}
                  className={`mt-8 w-full min-h-[64px] rounded-2xl bg-slate-800 border-2 border-slate-500 text-2xl font-bold active:bg-slate-700 ${focusRing}`}
                >
                  🗂️ Quick phrases
                </button>
              )}
            </>
          )}

          {/* Understanding animation */}
          {phase === 'processing' && (
            <div role="status" aria-live="polite" className="flex flex-col items-center">
              <div className="relative w-44 h-44">
                <span className="absolute inset-0 rounded-full bg-blue-500 opacity-40 animate-ping" aria-hidden="true" />
                <span className="absolute inset-4 rounded-full bg-blue-600 flex items-center justify-center gap-3">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className="w-5 h-5 rounded-full bg-white animate-bounce"
                      style={{ animationDelay: `${i * 0.15}s` }}
                      aria-hidden="true"
                    />
                  ))}
                </span>
              </div>
              <p className="mt-10 text-4xl font-bold">Understanding…</p>
              <p className="mt-2 text-lg text-slate-300">Finding what you meant</p>
            </div>
          )}

          {/* Guess cards */}
          {phase === 'results' && (
            <div className="w-full">
              {guesses.length > 0 && (
                <>
                  <h2 className="text-3xl font-bold">Did you mean…?</h2>
                  <p className="mt-1 mb-4 text-lg text-slate-300">Tap the right one. Nothing is spoken until you tap.</p>
                  <ul className="flex flex-col gap-4">
                    {guesses.map((g, i) => (
                      <li key={`${g.text}-${i}`}>
                        <button
                          type="button"
                          onClick={() => confirmPhrase(g)}
                          className={`w-full text-left rounded-3xl border-4 px-5 font-bold min-h-[88px] ${focusRing} ${
                            i === 0
                              ? 'py-7 bg-white text-slate-900 border-yellow-400 text-4xl active:bg-yellow-100'
                              : 'py-5 bg-slate-800 text-white border-slate-500 text-3xl active:bg-slate-700'
                          }`}
                        >
                          {i === 0 && (
                            <span className="block text-base font-bold uppercase tracking-wide text-blue-700 mb-1">
                              Most likely
                            </span>
                          )}
                          <span className="block leading-tight break-words">{g.text}</span>
                          {g.urgent && (
                            <span className="mt-3 inline-block text-base bg-red-600 text-white px-3 py-1 rounded-full">
                              ⚠ Urgent – caregiver will be alerted
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="grid grid-cols-2 gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => setFallback('menu')}
                  className={`min-h-[72px] rounded-2xl bg-amber-400 text-slate-900 text-2xl font-bold active:bg-amber-500 ${focusRing}`}
                >
                  None of these
                </button>
                <button
                  type="button"
                  onClick={onMicPress}
                  className={`min-h-[72px] rounded-2xl bg-blue-600 text-white text-2xl font-bold active:bg-blue-700 ${focusRing}`}
                >
                  🎤 Try again
                </button>
              </div>
            </div>
          )}
        </section>
      </main>

      {/* "None of these" chooser */}
      {fallback === 'menu' && (
        <div className="fixed inset-0 z-40 bg-black/70 flex items-end" role="dialog" aria-modal="true" aria-label="Other ways to talk">
          <div className="w-full max-w-md mx-auto bg-slate-900 rounded-t-3xl p-5 flex flex-col gap-4">
            <h2 className="text-3xl font-bold">Other ways to talk</h2>
            <button
              type="button"
              autoFocus
              onClick={() => setFallback('phrases')}
              className={`min-h-[72px] rounded-2xl bg-blue-600 text-2xl font-bold active:bg-blue-700 ${focusRing}`}
            >
              🗂️ Quick phrase cards
            </button>
            <button
              type="button"
              onClick={() => setFallback('keyboard')}
              className={`min-h-[72px] rounded-2xl bg-slate-700 text-2xl font-bold active:bg-slate-600 ${focusRing}`}
            >
              ⌨️ Type with keyboard
            </button>
            <button
              type="button"
              onClick={() => setFallback(null)}
              className={`min-h-[64px] rounded-2xl border-4 border-slate-500 text-2xl font-bold ${focusRing}`}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Phrase cards fallback (full screen) */}
      {fallback === 'phrases' && (
        <div className="fixed inset-0 z-40 overflow-y-auto bg-slate-950">
          <PhraseCardsScreen onSelect={confirmPhrase} onClose={() => setFallback(null)} />
        </div>
      )}

      {/* Keyboard fallback (full screen) */}
      {fallback === 'keyboard' && (
        <div className="fixed inset-0 z-40 overflow-y-auto bg-slate-950" role="dialog" aria-modal="true" aria-label="Type your message">
          <div className="max-w-md mx-auto p-4 flex flex-col gap-4">
            <button
              type="button"
              onClick={() => setFallback(null)}
              className={`self-start min-h-[60px] px-5 rounded-2xl bg-slate-800 border-2 border-slate-500 text-xl font-bold ${focusRing}`}
            >
              ← Back
            </button>
            <label htmlFor="vaak-typed" className="text-3xl font-bold">
              Type what you want to say
            </label>
            <textarea
              id="vaak-typed"
              autoFocus
              rows={4}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="e.g. I want tea"
              className="w-full rounded-2xl p-4 text-3xl text-slate-900 bg-white border-4 border-blue-500 focus:outline-none focus:border-yellow-400"
            />
            <button
              type="button"
              disabled={!typed.trim()}
              onClick={() => {
                confirmPhrase({ text: typed.trim() });
                setTyped('');
              }}
              className={`min-h-[80px] rounded-2xl bg-green-600 text-3xl font-bold active:bg-green-700 disabled:opacity-40 ${focusRing}`}
            >
              🔊 Speak it
            </button>
          </div>
        </div>
      )}

      {/* Full-screen caption for the listener */}
      {caption && (
        <div className="fixed inset-0 z-50 bg-black text-white overflow-y-auto" role="dialog" aria-modal="true" aria-label="Caption for the listener">
          <div className="max-w-md mx-auto min-h-screen flex flex-col p-5">
            {caption.urgent && (
              <div role="alert" className="rounded-2xl bg-red-600 p-4 text-2xl font-bold text-center">
                {alertStatus === 'sent' ? '🚨 Caregiver alerted' : '🚨 Alerting caregiver…'}
              </div>
            )}
            {showAck && <AckBanner alert={latestAck} onDismiss={() => setDismissedAckId(latestAck.id)} />}
            <p className="mt-6 text-lg font-bold uppercase tracking-widest text-yellow-300">They said:</p>
            <div className="flex-1 flex items-center py-6">
              <p className="text-5xl font-extrabold leading-tight break-words" aria-live="assertive">
                {caption.text}
              </p>
            </div>
            <div className="grid gap-3">
              <button
                type="button"
                onClick={() => speak(caption.text)}
                className={`min-h-[80px] rounded-2xl bg-yellow-300 text-slate-900 text-3xl font-bold active:bg-yellow-400 ${focusRing}`}
              >
                🔁 Replay audio
              </button>
              <button
                type="button"
                onClick={closeCaption}
                className={`min-h-[72px] rounded-2xl border-4 border-white text-3xl font-bold active:bg-slate-800 ${focusRing}`}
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