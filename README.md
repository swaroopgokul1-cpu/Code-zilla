# VaakSetu · वाक्सेतु

**A voice bridge for people with dysarthria.** VaakSetu learns a user's own speech, offers its top 3 guesses of what they said, and speaks the confirmed phrase aloud in a clear voice. If the user needs help, one tap sends an SOS to their caregiver.

Built for the **Gnani Voice AI track at HackOdisha 6.0**.

## Tech stack
- **Frontend:** React + Vite + Tailwind CSS v4 + React Router (mobile-first)
- **Backend:** Python (FastAPI) at `http://localhost:8000/api`
- **Voice:** Gnani speech recognition + text-to-speech

## Screens
| # | Screen | Route | Page file (`frontend/src/pages/…`) | Owner |
|---|--------|-------|-----------------------------------|-------|
| 1 | Welcome & Consent | `/welcome` | `onboarding/Welcome.jsx` | Jaiyaanth |
| 2 | Profile & Caregiver Setup | `/profile` | `onboarding/Profile.jsx` | Jaiyaanth |
| 3 | Voice Enrolment | `/enrolment` | `onboarding/Enrolment.jsx` | Jaiyaanth |
| 4 | Talk (home) | `/talk` | `core/Talk.jsx` | Raghav |
| 5 | Phrase Cards | `/cards` | `core/PhraseCards.jsx` | Raghav |
| 6 | Caregiver Alerts | `/alerts` | `caregiver/Alerts.jsx` | TBD |
| 7 | History & Learning | `/history` | `history/History.jsx` | TBD |
| 8 | Settings | `/settings` | `settings/Settings.jsx` | TBD |

## Run the frontend
```bash
cd frontend
npm install
npm run dev
```
Open http://localhost:5173

The app works **even without the backend**. If the backend is offline, it switches to mock data automatically and shows a yellow "Demo mode" banner.

### Optional settings: `frontend/.env.local` (not committed)
```
VITE_API_URL=http://localhost:8000/api
VITE_USE_MOCK=auto   # auto | true | false
```

## How to add your page (teammates)
1. Create your file at the **exact path** in the table above.
2. Use `export default function YourPage() { ... }`.
3. You do **not** need to edit `App.jsx`. Your page replaces the placeholder automatically.
4. Use the shared tools:
```jsx
import { useUser } from '../../context/UserContext';
import api, { speak } from '../../services/api';

const { userId, profile, language, voice, speed, phrases, updateProfile, completeOnboarding } = useUser();
const { guesses, transcript_id } = await api.recognize({ audioBlob, language, userId });
await speak('मुझे पानी चाहिए', { language, voice, speed });
```

## Accessibility rules (everyone follow these)
- Every tappable element is **at least 56px tall** (`min-h-14` or `min-h-16`)
- Body text at least `text-lg`; headings `text-3xl` or bigger
- High contrast: light text on `bg-slate-950`/`bg-slate-900`, `amber-400` for primary actions
- Content stays in the mobile column (the shell already wraps pages in `max-w-md mx-auto`)
- No tiny icons without text labels; no actions that need double-tap or precise swipes

## API contract (backend team)
| Method | Endpoint | Body | Returns |
|--------|----------|------|---------|
| GET | `/api/health` | – | `{ status }` |
| POST | `/api/recognize` | multipart: `audio`, `language`, `user_id` | `{ transcript_id, guesses: [{ text, confidence }] }` |
| POST | `/api/feedback` | `{ transcript_id, chosen_text, was_correct, user_id, language }` | `{ ok }` |
| POST | `/api/enrol` | multipart: `audio`, `phrase_id`, `phrase_text`, `language`, `user_id` | `{ ok, phrase_id, samples_recorded }` |
| GET | `/api/enrol/progress?user_id=` | – | `{ recorded, required }` |
| POST | `/api/tts` | `{ text, language, voice, speed }` | audio file **or** `{ audio_url }` |
| GET | `/api/phrases?user_id=` | – | `{ phrases }` |
| GET | `/api/history?user_id=` | – | `{ items }` |
| POST | `/api/alerts/sos` | `{ user_id, name, caregiver_name, caregiver_phone, location, message }` | `{ ok, alert_id }` |
| POST | `/api/alerts` | `{ user_id, type, message, caregiver_phone }` | `{ ok, alert_id }` |
| GET | `/api/alerts?user_id=` | – | `{ alerts }` |

**Backend: enable CORS** for `http://localhost:5173`.

## Git workflow
- Each person works on their own branch: `feature/<name>-<area>`
- Only edit the files you own
- Open a Pull Request into `main`; don't push directly to `main`