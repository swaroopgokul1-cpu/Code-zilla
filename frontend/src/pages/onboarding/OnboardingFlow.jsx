// frontend/src/pages/onboarding/OnboardingFlow.jsx
// Joins the three screens into one flow (Welcome -> Profile -> Enrolment).
// The teammate who owns App.jsx only needs to render <OnboardingFlow />:
//
//   import OnboardingFlow from './pages/onboarding/OnboardingFlow';
//   <OnboardingFlow onComplete={({ userId }) => navigate('/talk')} />
//
// onComplete is optional — without it, the Enrolment screen shows "All set!".

import { useEffect, useState } from 'react';
import WelcomeScreen from './WelcomeScreen';
import ProfileScreen from './ProfileScreen';
import EnrolmentScreen from './EnrolmentScreen';
import { readJSON, STORAGE_KEYS, writeJSON } from '../../utils/onboardingStorage';

const STEP_NAMES = ['Welcome', 'Profile', 'Record phrases'];

export default function OnboardingFlow({ onComplete }) {
  const [step, setStep] = useState(() => {
    const saved = Number(readJSON(STORAGE_KEYS.step, 1));
    return saved >= 1 && saved <= 3 ? saved : 1;
  });

  useEffect(() => {
    writeJSON(STORAGE_KEYS.step, step);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [step]);

  return (
    <div className="min-h-screen bg-orange-50">
      <nav aria-label="Setup progress" className="max-w-md mx-auto px-5 pt-4">
        <p className="text-base font-semibold text-gray-600">
          Step {step} of 3 · {STEP_NAMES[step - 1]}
        </p>
        <div className="mt-2 grid grid-cols-3 gap-2" aria-hidden="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className={`h-2 rounded-full ${n <= step ? 'bg-orange-500' : 'bg-orange-200'}`} />
          ))}
        </div>
      </nav>

      {step === 1 && <WelcomeScreen onNext={() => setStep(2)} />}
      {step === 2 && <ProfileScreen onNext={() => setStep(3)} onBack={() => setStep(1)} />}
      {step === 3 && <EnrolmentScreen onBack={() => setStep(2)} onFinish={onComplete} />}
    </div>
  );
}