// frontend/src/pages/onboarding/ProfileScreen.jsx
// Screen 2 — speaker name, language, output voice, condition tip, caregivers.
// Props (all optional):
//   onNext(profile)  -> called after the profile is saved
//   onBack()         -> called when "Back" is tapped

import { useState } from 'react';
import { loadProfile, loadWelcome, saveProfile } from '../../utils/onboardingStorage';

const LANGUAGES = [
  { code: 'hi-IN', label: 'हिन्दी (Hindi)' },
  { code: 'en-IN', label: 'English' },
];

const VOICES = [
  { id: 'female', label: 'Female', icon: '👩' },
  { id: 'male', label: 'Male', icon: '👨' },
];

const CONDITIONS = [
  {
    id: 'stroke',
    label: 'Stroke',
    tip: 'Record when energy is best — often in the morning. Short phrases work well, and it is fine to take breaks.',
  },
  {
    id: 'cerebral-palsy',
    label: 'Cerebral Palsy',
    tip: 'Sit in a comfortable, supported position. It is okay if each recording sounds a little different — that helps VaakSetu learn.',
  },
  {
    id: 'parkinsons',
    label: "Parkinson's",
    tip: 'Try speaking a little louder than feels natural. Recording when you feel most steady usually gives clearer samples.',
  },
  {
    id: 'als',
    label: 'ALS',
    tip: 'There is no rush — rest between phrases. Recording your most important phrases early can be very helpful.',
  },
  {
    id: 'other',
    label: 'Other',
    tip: 'Record in a quiet room and say each phrase 2–3 times in your own natural way.',
  },
];

const RELATION_SUGGESTIONS = ['Son', 'Daughter', 'Wife', 'Husband', 'Mother', 'Father', 'Brother', 'Sister', 'Friend', 'Nurse'];
const MAX_CAREGIVERS = 3;

const emptyCaregiver = () => ({ name: '', relation: '', phone: '' });

function normalisePhone(phone) {
  return phone.replace(/[\s()-]/g, '');
}

function isValidIndianPhone(phone) {
  return /^(\+91|0)?[6-9]\d{9}$/.test(normalisePhone(phone));
}

function isRowEmpty(row) {
  return !row.name.trim() && !row.relation.trim() && !row.phone.trim();
}

export default function ProfileScreen({ onNext, onBack }) {
  const welcome = loadWelcome();
  const saved = loadProfile();
  const isCaregiver = welcome?.role === 'caregiver';

  const [name, setName] = useState(saved?.name || '');
  const [language, setLanguage] = useState(saved?.language || welcome?.language || 'hi-IN');
  const [voice, setVoice] = useState(saved?.voice || 'female');
  const [condition, setCondition] = useState(saved?.condition || '');
  const [caregivers, setCaregivers] = useState(
    saved?.caregivers && saved.caregivers.length > 0 ? saved.caregivers : [emptyCaregiver()]
  );
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');

  const selectedCondition = CONDITIONS.find((c) => c.id === condition);

  const caregiverErrors = caregivers.map((row) => {
    if (isRowEmpty(row)) return {};
    const errors = {};
    if (!row.name.trim()) errors.name = 'Please enter a name.';
    if (!row.phone.trim()) errors.phone = 'Please enter a phone number.';
    else if (!isValidIndianPhone(row.phone)) errors.phone = 'Enter a 10-digit mobile number, e.g. 98765 43210.';
    return errors;
  });

  const nameError = !name.trim() ? 'Please enter a name.' : '';
  const hasErrors = Boolean(nameError) || caregiverErrors.some((e) => Object.keys(e).length > 0);

  function updateCaregiver(index, field, value) {
    setCaregivers((rows) => rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  }

  function addCaregiver() {
    setCaregivers((rows) => (rows.length < MAX_CAREGIVERS ? [...rows, emptyCaregiver()] : rows));
  }

  function removeCaregiver(index) {
    setCaregivers((rows) => {
      const next = rows.filter((_, i) => i !== index);
      return next.length > 0 ? next : [emptyCaregiver()];
    });
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (hasErrors) {
      setShowErrors(true);
      setStatus('');
      return;
    }
    setSaving(true);
    setStatus('');
    const profileData = {
      userId: saved?.userId,
      name: name.trim(),
      language,
      voice,
      condition: condition || null,
      setupBy: welcome?.role || 'speaker',
      consent: Boolean(welcome?.consent),
      caregivers: caregivers
        .filter((row) => !isRowEmpty(row))
        .map((row) => ({
          name: row.name.trim(),
          relation: row.relation.trim(),
          phone: normalisePhone(row.phone),
        })),
    };
    try {
      const profile = await saveProfile(profileData);
      setSaving(false);
      if (onNext) onNext(profile);
      else setStatus(profile.synced ? 'Profile saved ✓' : 'Saved on this device ✓ (server not connected yet)');
    } catch (err) {
      setSaving(false);
      setStatus('Something went wrong while saving. Please try again.');
    }
  }

  const inputClass =
    'min-h-[56px] w-full rounded-xl border-4 border-gray-200 bg-white px-4 text-xl text-gray-900 placeholder-gray-400 focus:border-orange-500 focus:outline-none focus:ring-4 focus:ring-orange-200';

  return (
    <main className="min-h-screen bg-gradient-to-b from-orange-50 to-white">
      <form onSubmit={handleSubmit} noValidate className="max-w-md mx-auto px-5 py-8 flex flex-col gap-8">
        <header>
          <h1 className="text-3xl font-extrabold text-gray-900">
            {isCaregiver ? "Speaker's profile" : 'Your profile'}
          </h1>
          <p className="mt-2 text-lg text-gray-600">This helps VaakSetu speak the way you want.</p>
        </header>

        {/* Name */}
        <section className="flex flex-col gap-2">
          <label htmlFor="speaker-name" className="text-2xl font-bold text-gray-900">
            {isCaregiver ? "Speaker's name" : 'Your name'}
          </label>
          <input
            id="speaker-name"
            type="text"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Ramesh Kumar"
            maxLength={60}
            aria-invalid={showErrors && Boolean(nameError)}
            aria-describedby={showErrors && nameError ? 'speaker-name-error' : undefined}
            className={inputClass}
          />
          {showErrors && nameError && (
            <p id="speaker-name-error" className="text-lg font-semibold text-red-600" role="alert">
              {nameError}
            </p>
          )}
        </section>

        {/* Language */}
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-2xl font-bold text-gray-900">Preferred language</legend>
          <div className="grid grid-cols-2 gap-3">
            {LANGUAGES.map((lang) => {
              const selected = language === lang.code;
              return (
                <label
                  key={lang.code}
                  className={`flex min-h-[64px] cursor-pointer items-center justify-center rounded-2xl border-4 px-3 text-center text-xl font-bold transition focus-within:ring-4 focus-within:ring-orange-300 ${
                    selected ? 'border-orange-500 bg-orange-100 text-gray-900' : 'border-gray-200 bg-white text-gray-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="profile-language"
                    value={lang.code}
                    checked={selected}
                    onChange={() => setLanguage(lang.code)}
                    className="sr-only"
                  />
                  {lang.label}
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* Voice */}
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-2xl font-bold text-gray-900">Output voice</legend>
          <div className="grid grid-cols-2 gap-3">
            {VOICES.map((item) => {
              const selected = voice === item.id;
              return (
                <label
                  key={item.id}
                  className={`flex min-h-[72px] cursor-pointer flex-col items-center justify-center rounded-2xl border-4 text-xl font-bold transition focus-within:ring-4 focus-within:ring-orange-300 ${
                    selected ? 'border-orange-500 bg-orange-100 text-gray-900' : 'border-gray-200 bg-white text-gray-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="voice"
                    value={item.id}
                    checked={selected}
                    onChange={() => setVoice(item.id)}
                    className="sr-only"
                  />
                  <span className="text-3xl" aria-hidden="true">
                    {item.icon}
                  </span>
                  {item.label}
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* Condition (optional) */}
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-2xl font-bold text-gray-900">
            Condition <span className="text-lg font-normal text-gray-500">(optional)</span>
          </legend>
          <p className="text-base text-gray-600">This only changes the recording tips we show.</p>
          <div className="flex flex-wrap gap-3">
            {CONDITIONS.map((item) => {
              const selected = condition === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setCondition(selected ? '' : item.id)}
                  className={`min-h-[56px] rounded-full border-4 px-5 text-lg font-semibold transition focus:outline-none focus-visible:ring-4 focus-visible:ring-orange-300 ${
                    selected ? 'border-orange-500 bg-orange-500 text-white' : 'border-gray-200 bg-white text-gray-800'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          {selectedCondition && (
            <div className="rounded-2xl border-l-8 border-blue-500 bg-blue-50 p-4" role="status" aria-live="polite">
              <p className="text-lg font-bold text-blue-900">💡 Helpful tip</p>
              <p className="mt-1 text-lg leading-relaxed text-blue-900">{selectedCondition.tip}</p>
            </div>
          )}
        </fieldset>

        {/* Caregivers */}
        <section className="flex flex-col gap-4" aria-labelledby="caregivers-heading">
          <div>
            <h2 id="caregivers-heading" className="text-2xl font-bold text-gray-900">
              Caregiver contacts
            </h2>
            <p className="text-base text-gray-600">
              Up to {MAX_CAREGIVERS}. They get an alert when an urgent phrase is spoken.
            </p>
          </div>

          <datalist id="relation-suggestions">
            {RELATION_SUGGESTIONS.map((relation) => (
              <option key={relation} value={relation} />
            ))}
          </datalist>

          {caregivers.map((row, index) => {
            const errors = showErrors ? caregiverErrors[index] : {};
            const baseId = `caregiver-${index}`;
            return (
              <div key={baseId} className="flex flex-col gap-3 rounded-2xl border-4 border-gray-200 bg-white p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xl font-bold text-gray-800">Contact {index + 1}</h3>
                  {(caregivers.length > 1 || !isRowEmpty(row)) && (
                    <button
                      type="button"
                      onClick={() => removeCaregiver(index)}
                      className="min-h-[56px] rounded-xl px-4 text-lg font-semibold text-red-600 hover:bg-red-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-200"
                      aria-label={`Remove contact ${index + 1}`}
                    >
                      ✕ Remove
                    </button>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor={`${baseId}-name`} className="text-lg font-semibold text-gray-800">
                    Name
                  </label>
                  <input
                    id={`${baseId}-name`}
                    type="text"
                    value={row.name}
                    onChange={(e) => updateCaregiver(index, 'name', e.target.value)}
                    placeholder="e.g. Suresh"
                    maxLength={60}
                    aria-invalid={Boolean(errors.name)}
                    className={inputClass}
                  />
                  {errors.name && (
                    <p className="text-base font-semibold text-red-600" role="alert">
                      {errors.name}
                    </p>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor={`${baseId}-relation`} className="text-lg font-semibold text-gray-800">
                    Relation
                  </label>
                  <input
                    id={`${baseId}-relation`}
                    type="text"
                    list="relation-suggestions"
                    value={row.relation}
                    onChange={(e) => updateCaregiver(index, 'relation', e.target.value)}
                    placeholder="e.g. Son"
                    maxLength={30}
                    className={inputClass}
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor={`${baseId}-phone`} className="text-lg font-semibold text-gray-800">
                    Phone number
                  </label>
                  <input
                    id={`${baseId}-phone`}
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={row.phone}
                    onChange={(e) => updateCaregiver(index, 'phone', e.target.value)}
                    placeholder="98765 43210"
                    maxLength={16}
                    aria-invalid={Boolean(errors.phone)}
                    className={inputClass}
                  />
                  {errors.phone && (
                    <p className="text-base font-semibold text-red-600" role="alert">
                      {errors.phone}
                    </p>
                  )}
                </div>
              </div>
            );
          })}

          {caregivers.length < MAX_CAREGIVERS && (
            <button
              type="button"
              onClick={addCaregiver}
              className="min-h-[56px] w-full rounded-2xl border-4 border-dashed border-orange-300 bg-white text-xl font-bold text-orange-600 hover:bg-orange-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-orange-300"
            >
              + Add another contact
            </button>
          )}
        </section>

        {/* Actions */}
        <div className="flex flex-col gap-3 pb-6">
          {showErrors && hasErrors && (
            <p className="text-center text-lg font-semibold text-red-600" role="alert">
              Please fix the fields marked in red.
            </p>
          )}
          <button
            type="submit"
            disabled={saving}
            className="min-h-[64px] w-full rounded-2xl bg-orange-500 text-2xl font-bold text-white shadow-md transition hover:bg-orange-600 active:scale-[0.98] focus:outline-none focus-visible:ring-4 focus-visible:ring-orange-300 disabled:bg-gray-300 disabled:text-gray-600"
          >
            {saving ? 'Saving…' : 'Save & Continue →'}
          </button>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="min-h-[56px] w-full rounded-2xl border-4 border-gray-200 bg-white text-xl font-semibold text-gray-700 hover:bg-gray-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-gray-300"
            >
              ← Back
            </button>
          )}
          {status && (
            <p className="text-center text-lg font-semibold text-green-700" role="status">
              {status}
            </p>
          )}
        </div>
      </form>
    </main>
  );
}