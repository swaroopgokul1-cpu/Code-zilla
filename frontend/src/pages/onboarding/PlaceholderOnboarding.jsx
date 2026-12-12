import { useLocation, useNavigate } from 'react-router-dom';
import { useUser } from '../../context/UserContext';

const NEXT_STEP = { '/welcome': '/profile', '/profile': '/enrolment', '/enrolment': '/talk' };
const STEP_NUMBER = { '/welcome': 1, '/profile': 2, '/enrolment': 3 };

export default function PlaceholderOnboarding({
  title = 'Onboarding screen',
  owner = 'Jaiyaanth',
  expectedFile = '',
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { completeOnboarding } = useUser();

  const next = NEXT_STEP[pathname] || '/talk';
  const step = STEP_NUMBER[pathname];
  const isLastStep = next === '/talk';

  const handleContinue = () => {
    if (isLastStep) completeOnboarding();
    navigate(next);
  };

  return (
    <section aria-labelledby="onboarding-title" className="flex min-h-[80dvh] flex-col">
      <p className="text-lg font-bold text-amber-400">VaakSetu · वाक्सेतु</p>
      {step && <p className="mt-1 text-lg text-slate-300">Step {step} of 3</p>}

      <h1 id="onboarding-title" className="mt-4 text-4xl font-black leading-tight">
        {title}
      </h1>

      <div className="mt-6 rounded-3xl border-2 border-dashed border-slate-600 bg-slate-900 p-5">
        <p className="text-xl">This screen is a temporary placeholder.</p>
        <p className="mt-2 text-lg text-slate-300">{owner} will replace it by adding this file:</p>
        <code className="mt-3 block break-all rounded-xl bg-slate-950 p-3 text-base text-amber-300">
          {expectedFile}
        </code>
      </div>

      <div className="mt-auto flex flex-col gap-3 pt-8">
        <button
          type="button"
          onClick={handleContinue}
          className="min-h-16 rounded-2xl bg-amber-400 px-6 text-2xl font-black text-slate-950 active:scale-[0.98]"
        >
          {isLastStep ? 'Finish setup' : 'Continue'}
        </button>
        {pathname !== '/welcome' && (
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="min-h-14 rounded-2xl border-2 border-slate-400 px-6 text-xl font-bold text-white"
          >
            Back
          </button>
        )}
      </div>
    </section>
  );
}