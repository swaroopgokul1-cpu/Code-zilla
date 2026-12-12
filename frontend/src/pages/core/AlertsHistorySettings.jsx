// Screens 6–8: Caregiver Alerts, History & Learning, Settings.
import { useEffect, useMemo, useState } from 'react';
import {
  ALERTS_EVENT,
  HISTORY_EVENT,
  SETTINGS_EVENT,
  api,
  clearAllLocalData,
  formatTime,
  getAlerts,
  getLocalHistory,
  getSettings,
  getUserId,
  markAlertAcknowledged,
  saveSettings,
  speak,
  useStored,
} from './coreUtils';

const focusRing = 'focus:outline-none focus-visible:ring-4 focus-visible:ring-yellow-300';

function ScreenShell({ title, subtitle, children }) {
  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <main className="max-w-md mx-auto px-4 pt-5 pb-12">
        <h1 className="text-3xl font-extrabold">{title}</h1>
        {subtitle && <p className="mt-1 text-lg text-slate-300">{subtitle}</p>}
        <div className="mt-5">{children}</div>
      </main>
    </div>
  );
}

/* ================================================================== */
/* Screen 6 – Caregiver Alerts                                         */
/* ================================================================== */
export function CaregiverAlertsScreen() {
  const alerts = useStored(getAlerts, ALERTS_EVENT);
  const [caregiverView, setCaregiverView] = useState(() => {
    try {
      return localStorage.getItem('vaaksetu.caregiverView') === '1';
    } catch {
      return false;
    }
  });
  const [busyId, setBusyId] = useState(null);

  const toggleView = () => {
    const next = !caregiverView;
    setCaregiverView(next);
    try {
      localStorage.setItem('vaaksetu.caregiverView', next ? '1' : '0');
    } catch {
      /* ignore */
    }
  };

  const handleAck = async (id) => {
    setBusyId(id);
    await markAlertAcknowledged(id);
    setBusyId(null);
  };

  const waiting = alerts.filter((a) => a.status !== 'acknowledged').length;

  return (
    <ScreenShell
      title="Caregiver Alerts"
      subtitle={waiting ? `${waiting} alert${waiting > 1 ? 's' : ''} waiting for a reply` : 'No alerts waiting'}
    >
      {/* Caregiver View toggle */}
      <button
        type="button"
        role="switch"
        aria-checked={caregiverView}
        onClick={toggleView}
        className={`w-full min-h-[72px] rounded-2xl border-4 px-5 flex items-center justify-between text-2xl font-bold ${focusRing} ${
          caregiverView ? 'bg-green-600 border-green-300' : 'bg-slate-800 border-slate-500'
        }`}
      >
        <span>👀 Caregiver View</span>
        <span
          className={`w-20 h-11 rounded-full p-1 flex ${caregiverView ? 'bg-white justify-end' : 'bg-slate-600 justify-start'}`}
          aria-hidden="true"
        >
          <span className={`w-9 h-9 rounded-full ${caregiverView ? 'bg-green-600' : 'bg-white'}`} />
        </span>
      </button>
      <p className="mt-2 text-base text-slate-400">
        {caregiverView
          ? 'You are viewing as the caregiver. Tap “I’m coming” to reply.'
          : 'Turn this on when the caregiver is using this screen.'}
      </p>

      {/* Alert list */}
      {alerts.length === 0 ? (
        <div className="mt-8 rounded-3xl bg-slate-800 p-6 text-center">
          <p className="text-5xl" aria-hidden="true">🔕</p>
          <p className="mt-3 text-2xl font-bold">No alerts yet</p>
          <p className="mt-1 text-lg text-slate-300">Urgent phrases and SOS will appear here.</p>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-4" aria-live="polite">
          {alerts.map((a) => {
            const acked = a.status === 'acknowledged';
            return (
              <li
                key={a.id}
                className={`rounded-3xl border-l-8 p-5 ${acked ? 'bg-slate-800 border-green-500' : 'bg-red-950 border-red-500'}`}
              >
                <p className="text-base font-bold uppercase tracking-wide text-slate-300">
                  {acked ? '✅ Answered' : '🚨 Needs attention'} · {formatTime(a.timestamp)}
                </p>
                <p className="mt-2 text-3xl font-bold leading-tight break-words">
                  {a.from} said: “{a.text}”
                </p>

                {acked ? (
                  <p className="mt-3 text-xl text-green-300 font-semibold">
                    {caregiverView ? 'You replied' : 'Caregiver replied'} “I’m coming” at {formatTime(a.ackAt)}
                  </p>
                ) : caregiverView ? (
                  <button
                    type="button"
                    disabled={busyId === a.id}
                    onClick={() => handleAck(a.id)}
                    className={`mt-4 w-full min-h-[72px] rounded-2xl bg-green-500 text-slate-900 text-2xl font-black active:bg-green-600 disabled:opacity-50 ${focusRing}`}
                  >
                    {busyId === a.id ? 'Sending…' : '🏃 I’m coming'}
                  </button>
                ) : (
                  <p className="mt-3 text-xl text-amber-300 font-semibold">Waiting for caregiver…</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </ScreenShell>
  );
}

/* ================================================================== */
/* Screen 7 – History & Learning                                       */
/* ================================================================== */
function normalizeServerHistory(res) {
  const d = res?.data ?? res;
  const list = Array.isArray(d) ? d : d?.history || d?.items || d?.results || [];
  return list
    .map((h, i) =>
      typeof h === 'string'
        ? { id: `s-${i}`, text: h, timestamp: null, learned: true }
        : {
            id: String(h.id ?? h._id ?? `s-${i}`),
            text: h.text || h.sentence || h.phrase || h.confirmed_text || '',
            timestamp: h.timestamp || h.created_at || h.createdAt || h.time || null,
            learned: h.learned ?? h.added_to_model ?? true,
          }
    )
    .filter((h) => h.text);
}

function dayLabel(date) {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
}

export function HistoryScreen() {
  const localHistory = useStored(getLocalHistory, HISTORY_EVENT);
  const [serverHistory, setServerHistory] = useState([]);
  const [loading, setLoading] = useState(true);

  const loadServer = async () => {
    setLoading(true);
    try {
      if (typeof api.getHistory === 'function') {
        const res = await api.getHistory(getUserId());
        setServerHistory(normalizeServerHistory(res));
      }
    } catch (err) {
      console.warn('getHistory failed, showing this device only', err);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadServer();
  }, []);

  const groups = useMemo(() => {
    const seen = new Set();
    const merged = [...localHistory, ...serverHistory]
      .map((h) => ({ ...h, ts: h.timestamp ? new Date(h.timestamp).getTime() : 0 }))
      .filter((h) => {
        const key = `${h.text.trim().toLowerCase()}|${Math.floor(h.ts / 60000)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => b.ts - a.ts);

    const byDay = [];
    merged.forEach((h) => {
      const label = h.ts ? dayLabel(new Date(h.ts)) : 'Earlier';
      const last = byDay[byDay.length - 1];
      if (last && last.label === label) last.items.push(h);
      else byDay.push({ label, items: [h] });
    });
    return byDay;
  }, [localHistory, serverHistory]);

  const total = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <ScreenShell
      title="History & Learning"
      subtitle={total ? `${total} sentence${total > 1 ? 's' : ''} confirmed – each one helps VaakSetu learn your voice` : undefined}
    >
      <button
        type="button"
        onClick={loadServer}
        className={`w-full min-h-[60px] rounded-2xl bg-slate-800 border-2 border-slate-500 text-xl font-bold active:bg-slate-700 ${focusRing}`}
      >
        {loading ? 'Loading…' : '🔄 Refresh'}
      </button>

      {!loading && total === 0 && (
        <div className="mt-8 rounded-3xl bg-slate-800 p-6 text-center">
          <p className="text-5xl" aria-hidden="true">🗒️</p>
          <p className="mt-3 text-2xl font-bold">Nothing here yet</p>
          <p className="mt-1 text-lg text-slate-300">Sentences you confirm on the Talk screen will appear here.</p>
        </div>
      )}

      {groups.map((group) => (
        <section key={group.label} className="mt-6">
          <h2 className="text-xl font-bold text-yellow-300 uppercase tracking-wide">{group.label}</h2>
          <ul className="mt-3 flex flex-col gap-3">
            {group.items.map((h) => (
              <li key={`${h.id}-${h.ts}`} className="rounded-3xl bg-slate-800 p-5">
                <div className="flex items-start gap-3">
                  <div className="flex-1">
                    {h.ts > 0 && <p className="text-base text-slate-400">{formatTime(h.ts)}</p>}
                    <p className="mt-1 text-3xl font-bold leading-tight break-words">{h.text}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => speak(h.text)}
                    aria-label={`Speak again: ${h.text}`}
                    className={`min-h-[60px] min-w-[60px] rounded-2xl bg-blue-600 text-2xl active:bg-blue-700 ${focusRing}`}
                  >
                    🔊
                  </button>
                </div>
                {h.learned !== false && (
                  <span className="mt-3 inline-flex items-center gap-2 rounded-full bg-emerald-900 text-emerald-200 border border-emerald-500 px-3 py-1 text-base font-semibold">
                    🧠 Added to personal voice model
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </ScreenShell>
  );
}

/* ================================================================== */
/* Screen 8 – Settings                                                 */
/* ================================================================== */
function OptionGroup({ label, options, value, onChange }) {
  return (
    <fieldset className="mt-6">
      <legend className="text-2xl font-bold mb-3">{label}</legend>
      <div role="radiogroup" aria-label={label} className={`grid gap-3 ${options.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <button
              key={String(o.value)}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(o.value)}
              className={`min-h-[72px] rounded-2xl border-4 px-2 text-xl font-bold leading-tight ${focusRing} ${
                selected
                  ? 'bg-yellow-300 text-slate-900 border-yellow-300'
                  : 'bg-slate-800 text-white border-slate-600 active:bg-slate-700'
              }`}
            >
              {o.label}
              {o.hint && <span className="block text-sm font-semibold opacity-80">{o.hint}</span>}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function SettingsScreen({ reRecordPath = '/record' }) {
  const settings = useStored(getSettings, SETTINGS_EVENT);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState('');

  const update = (patch) => {
    saveSettings({ ...settings, ...patch });
    setMessage('');
  };

  const testVoice = () =>
    speak(settings.language === 'hi-IN' ? 'नमस्ते, यह मेरी आवाज़ है।' : 'Hello, this is my voice.');

  const deleteEverything = async () => {
    setDeleting(true);
    try {
      if (typeof api.deleteUserData === 'function') await api.deleteUserData(getUserId());
    } catch (err) {
      console.warn('Server delete failed, local data still cleared', err);
    }
    clearAllLocalData();
    setDeleting(false);
    setConfirmOpen(false);
    setMessage('All your data on this device has been deleted.');
  };

  return (
    <ScreenShell title="Settings" subtitle="Changes save automatically">
      <OptionGroup
        label="Output voice"
        value={settings.voice}
        onChange={(voice) => update({ voice })}
        options={[
          { value: 'female', label: '👩 Female' },
          { value: 'male', label: '👨 Male' },
        ]}
      />

      <OptionGroup
        label="Speech speed"
        value={Number(settings.speed)}
        onChange={(speed) => update({ speed })}
        options={[
          { value: 0.8, label: '🐢 Slow', hint: '0.8×' },
          { value: 1.0, label: 'Normal', hint: '1.0×' },
          { value: 1.2, label: '🐇 Fast', hint: '1.2×' },
        ]}
      />

      <OptionGroup
        label="Language"
        value={settings.language}
        onChange={(language) => update({ language })}
        options={[
          { value: 'hi-IN', label: 'हिन्दी', hint: 'Hindi' },
          { value: 'en-IN', label: 'English', hint: 'India' },
        ]}
      />

      <button
        type="button"
        onClick={testVoice}
        className={`mt-6 w-full min-h-[72px] rounded-2xl bg-blue-600 text-2xl font-bold active:bg-blue-700 ${focusRing}`}
      >
        🔊 Test my voice settings
      </button>

      <a
        href={reRecordPath}
        className={`mt-4 w-full min-h-[72px] rounded-2xl bg-slate-800 border-2 border-slate-500 text-2xl font-bold flex items-center justify-center active:bg-slate-700 ${focusRing}`}
      >
        🎙️ Re-record my phrases
      </a>

      <div className="mt-10 rounded-3xl border-4 border-red-600 p-5">
        <h2 className="text-2xl font-bold text-red-400">Danger zone</h2>
        <p className="mt-1 text-lg text-slate-300">Removes your history, alerts and settings.</p>
        <button
          type="button"
          onClick={() => setConfirmOpen(true)}
          className={`mt-4 w-full min-h-[72px] rounded-2xl bg-red-600 text-2xl font-bold active:bg-red-700 ${focusRing}`}
        >
          🗑️ Delete all my data
        </button>
      </div>

      {message && (
        <p role="status" className="mt-6 rounded-2xl bg-green-600 p-4 text-xl font-bold">
          {message}
        </p>
      )}

      {confirmOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" role="alertdialog" aria-modal="true" aria-labelledby="delete-title">
          <div className="w-full max-w-md rounded-3xl bg-slate-900 border-4 border-red-600 p-6">
            <h2 id="delete-title" className="text-3xl font-extrabold">Delete everything?</h2>
            <p className="mt-3 text-xl text-slate-200">
              This removes your history, alerts and settings. Your personal voice learning will be lost. This cannot be undone.
            </p>
            <div className="mt-6 grid gap-3">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmOpen(false)}
                className={`min-h-[72px] rounded-2xl bg-slate-700 text-2xl font-bold active:bg-slate-600 ${focusRing}`}
              >
                No, keep my data
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={deleteEverything}
                className={`min-h-[72px] rounded-2xl bg-red-600 text-2xl font-bold active:bg-red-700 disabled:opacity-50 ${focusRing}`}
              >
                {deleting ? 'Deleting…' : 'Yes, delete everything'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ScreenShell>
  );
}