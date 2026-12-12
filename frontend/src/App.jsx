import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { UserProvider, useUser } from './context/UserContext';
import api, { onModeChange, isUsingMock } from './services/api';

/* ------------------------------------------------------------------
 * PAGES: each teammate's screens, imported directly.
 * Onboarding (Welcome -> Profile -> Enrolment) runs inside Jaiyaanth's
 * OnboardingFlow, which moves between the three steps itself.
 * ------------------------------------------------------------------ */
import OnboardingFlow from './pages/onboarding/OnboardingFlow';
import TalkScreen from './pages/core/Talk';
import PhraseCardsScreen from './pages/core/PhraseCards';
import {
  CaregiverAlertsScreen,
  HistoryScreen,
  SettingsScreen,
} from './pages/core/AlertsHistorySettings';

/* Wraps Jaiyaanth's flow: when setup finishes, mark onboarding done and open /talk */
function OnboardingRoute() {
  const navigate = useNavigate();
  const { completeOnboarding } = useUser();
  return (
    <OnboardingFlow
      onComplete={() => {
        completeOnboarding();
        navigate('/talk', { replace: true });
      }}
    />
  );
}

const ROUTES = [
  { path: '/welcome',   component: OnboardingRoute,       title: 'Welcome & Consent',         onboarding: true },
  { path: '/profile',   component: OnboardingRoute,       title: 'Profile & Caregiver Setup', onboarding: true },
  { path: '/enrolment', component: OnboardingRoute,       title: 'Voice Enrolment',           onboarding: true },
  { path: '/talk',      component: TalkScreen,            title: 'Talk' },
  { path: '/cards',     component: PhraseCardsScreen,     title: 'Phrase Cards' },
  { path: '/alerts',    component: CaregiverAlertsScreen, title: 'Caregiver Alerts' },
  { path: '/history',   component: HistoryScreen,         title: 'History & Learning' },
  { path: '/settings',  component: SettingsScreen,        title: 'Settings' },
];

const ONBOARDING_PATHS = ROUTES.filter((r) => r.onboarding).map((r) => r.path);

// Screens that already have their own SOS button, so the floating one is hidden there
const HAS_OWN_SOS = ['/talk'];

const NAV_ITEMS = [
  { to: '/talk',     label: 'Talk',     icon: '🎙️' },
  { to: '/cards',    label: 'Cards',    icon: '🗂️' },
  { to: '/alerts',   label: 'Alerts',   icon: '🔔' },
  { to: '/history',  label: 'History',  icon: '📜' },
  { to: '/settings', label: 'Settings', icon: '⚙️' },
];

/* ---------------- Root redirect ---------------- */
function RootRedirect() {
  const { onboarded } = useUser();
  return <Navigate to={onboarded ? '/talk' : '/welcome'} replace />;
}

/* ---------------- Bottom navigation ---------------- */
function BottomNav() {
  return (
    <nav
      aria-label="Main navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t-2 border-slate-700 bg-slate-900 pb-[env(safe-area-inset-bottom)]"
    >
      <ul className="mx-auto grid max-w-md grid-cols-5">
        {NAV_ITEMS.map((item) => (
          <li key={item.to}>
            <NavLink
              to={item.to}
              className={({ isActive }) =>
                `flex min-h-16 flex-col items-center justify-center gap-1 px-1 py-2 text-sm font-bold ${
                  isActive ? 'bg-amber-400 text-slate-950' : 'text-slate-100 hover:bg-slate-800'
                }`
              }
            >
              <span aria-hidden="true" className="text-2xl leading-none">{item.icon}</span>
              <span>{item.label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/* ---------------- SOS floating button ---------------- */
function getLocationSafe(timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    const timer = setTimeout(() => resolve(null), timeoutMs);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer);
        resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 },
    );
  });
}

function SOSButton() {
  const { userId, profile } = useUser();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('idle'); // idle | sending | sent | error
  const [message, setMessage] = useState('');

  const caregiverLabel = profile.caregiverName || 'your caregiver';

  const close = () => {
    setOpen(false);
    setStatus('idle');
    setMessage('');
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && status !== 'sending') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, status]);

  const sendAlert = async () => {
    setStatus('sending');
    navigator.vibrate?.(200);
    try {
      const location = await getLocationSafe();
      await api.sendSOS({
        userId,
        name: profile.name,
        caregiverName: profile.caregiverName,
        caregiverPhone: profile.caregiverPhone,
        location,
      });
      setStatus('sent');
      setMessage(`${profile.caregiverName || 'Your caregiver'} has been alerted.`);
    } catch {
      setStatus('error');
      setMessage(
        profile.caregiverPhone
          ? `Could not send the alert. Call ${caregiverLabel} directly.`
          : 'Could not send the alert. Please call for help directly.',
      );
    }
  };

  const titles = {
    idle: 'Send emergency alert?',
    sending: 'Sending alert…',
    sent: 'Help is on the way',
    error: 'Alert failed',
  };

  return (
    <>
      <div className="pointer-events-none fixed inset-x-0 bottom-24 z-40">
        <div className="mx-auto flex max-w-md justify-end px-4">
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-haspopup="dialog"
            aria-label="SOS: send an emergency alert to your caregiver"
            className="pointer-events-auto flex h-20 w-20 items-center justify-center rounded-full border-4 border-white bg-red-600 text-xl font-black tracking-wide text-white shadow-2xl active:scale-95"
          >
            SOS
          </button>
        </div>
      </div>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="sos-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/85 p-4 sm:items-center"
        >
          <div className="w-full max-w-md rounded-3xl border-4 border-red-500 bg-slate-900 p-6 text-center">
            <h2 id="sos-title" className="text-3xl font-black">{titles[status]}</h2>
            <p role="status" aria-live="assertive" className="mt-3 text-xl text-slate-200">
              {status === 'idle' && `This will alert ${caregiverLabel} right away.`}
              {status === 'sending' && 'Please wait…'}
              {(status === 'sent' || status === 'error') && message}
            </p>

            <div className="mt-6 flex flex-col gap-3">
              {status === 'idle' && (
                <>
                  <button
                    type="button"
                    onClick={sendAlert}
                    className="min-h-16 rounded-2xl bg-red-600 px-6 text-2xl font-black text-white active:scale-[0.98]"
                  >
                    Yes, send alert
                  </button>
                  <button
                    type="button"
                    autoFocus
                    onClick={close}
                    className="min-h-16 rounded-2xl border-2 border-slate-400 px-6 text-2xl font-bold text-white"
                  >
                    Cancel
                  </button>
                </>
              )}

              {status === 'error' && profile.caregiverPhone && (
                <a
                  href={`tel:${profile.caregiverPhone}`}
                  className="flex min-h-16 items-center justify-center rounded-2xl bg-amber-400 px-6 text-2xl font-black text-slate-950"
                >
                  Call {caregiverLabel}
                </a>
              )}

              {(status === 'sent' || status === 'error') && (
                <button
                  type="button"
                  autoFocus
                  onClick={close}
                  className="min-h-16 rounded-2xl bg-white px-6 text-2xl font-black text-slate-950"
                >
                  Close
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------------- "Demo mode" banner ---------------- */
function MockBanner() {
  const [mock, setMock] = useState(isUsingMock());
  useEffect(() => onModeChange(setMock), []);
  if (!mock) return null;
  return (
    <div role="status" className="bg-amber-400 px-4 py-2 text-center text-base font-bold text-slate-950">
      Demo mode: using sample data (backend offline)
    </div>
  );
}

/* ---------------- App shell ---------------- */
function AppShell() {
  const { pathname } = useLocation();
  const isOnboarding = ONBOARDING_PATHS.includes(pathname);
  const showFloatingSOS = !isOnboarding && !HAS_OWN_SOS.includes(pathname);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className="min-h-dvh bg-slate-950 text-white">
      <MockBanner />
      <main id="main" className={`mx-auto w-full max-w-md px-4 pt-6 ${isOnboarding ? 'pb-10' : 'pb-48'}`}>
        <Routes>
          <Route path="/" element={<RootRedirect />} />
          {ROUTES.map(({ path, component: Component }) => (
            <Route key={path} path={path} element={<Component />} />
          ))}
          <Route path="*" element={<RootRedirect />} />
        </Routes>
      </main>
      {showFloatingSOS && <SOSButton />}
      {!isOnboarding && <BottomNav />}
    </div>
  );
}

export default function App() {
  return (
    <UserProvider>
      <BrowserRouter>
        <AppShell />
      </BrowserRouter>
    </UserProvider>
  );
}