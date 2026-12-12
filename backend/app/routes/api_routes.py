"""
api_routes.py  —  all VaakSetu REST endpoints (owner: Rithvik)

Every endpoint lives under /api. Open http://127.0.0.1:8000/docs to try them.
Endpoints are plain `def` (not async) so FastAPI runs the slow AI / Firebase
calls in a background thread and the server stays responsive.
"""

import base64
import time
from typing import Dict, List, Optional

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from app.routes import ai_bridge
from app.services import alert_service
from app.services import firebase_service as fb

router = APIRouter(prefix="/api")

# Recent utterance audio kept in memory so /talk/confirm can learn from it
# without re-downloading. Entries expire after 30 minutes.
_UTTERANCE_CACHE: Dict[str, dict] = {}
_CACHE_TTL_SECONDS = 30 * 60
_CACHE_MAX = 200


def _cache_put(utterance_id: str, audio: bytes, embedding) -> None:
    now = time.time()
    for k in [k for k, v in _UTTERANCE_CACHE.items() if now - v["ts"] > _CACHE_TTL_SECONDS]:
        _UTTERANCE_CACHE.pop(k, None)
    if len(_UTTERANCE_CACHE) >= _CACHE_MAX:
        oldest = min(_UTTERANCE_CACHE, key=lambda k: _UTTERANCE_CACHE[k]["ts"])
        _UTTERANCE_CACHE.pop(oldest, None)
    _UTTERANCE_CACHE[utterance_id] = {"audio": audio, "embedding": embedding, "ts": now}


def _read_upload(audio: UploadFile) -> bytes:
    data = audio.file.read()
    if not data:
        raise HTTPException(status_code=400, detail="The audio file is empty.")
    return data


def _ext(audio: UploadFile) -> str:
    name = (audio.filename or "").lower()
    for ext in (".wav", ".webm", ".ogg", ".mp3", ".m4a", ".flac"):
        if name.endswith(ext):
            return ext
    return ".wav"


def _require_user(user_id: str) -> dict:
    user = fb.get_user(user_id)
    if not user:
        raise HTTPException(status_code=404, detail=f"User '{user_id}' not found. "
                                                    "Create one with POST /api/users/profile first.")
    return user


# --------------------------------------------------------------------------- #
#  Request bodies (JSON)
# --------------------------------------------------------------------------- #
class CaregiverIn(BaseModel):
    name: str
    relation: str = ""
    phone: str = Field("", description="E.164 format, e.g. +919876543210")
    fcm_token: Optional[str] = None


class ProfileIn(BaseModel):
    id: Optional[str] = Field(None, description="Leave empty to create a new user; send it to update.")
    name: str
    language: str = "en-IN"
    voice: str = "female"
    speed: float = 1.0
    condition: str = "dysarthria"
    consent_given: bool = True
    caregivers: List[CaregiverIn] = []


class SOSIn(BaseModel):
    user_id: str
    message: str = "I need help now"


# --------------------------------------------------------------------------- #
#  Users
# --------------------------------------------------------------------------- #
@router.post("/users/profile")
def save_profile(profile: ProfileIn):
    """Create or update a user, and replace their caregiver list."""
    if not profile.consent_given and not (profile.id and fb.get_user(profile.id)):
        raise HTTPException(status_code=400, detail="Consent is required to store voice data.")
    user = fb.save_user(
        name=profile.name, language=profile.language, voice=profile.voice,
        speed=profile.speed, condition=profile.condition,
        consent_given=profile.consent_given, user_id=profile.id,
    )
    caregivers = fb.replace_caregivers(user["id"], [cg.model_dump() for cg in profile.caregivers])
    return {"user": user, "caregivers": caregivers}


@router.get("/users/{user_id}")
def get_profile(user_id: str):
    user = _require_user(user_id)
    return {"user": user, "caregivers": fb.get_caregivers(user_id)}


@router.delete("/users/{user_id}")
def delete_user(user_id: str):
    """Delete the user and all their phrases, recordings, utterances, caregivers and alerts."""
    _require_user(user_id)
    return {"deleted": True, "user_id": user_id, "counts": fb.delete_user(user_id)}


# --------------------------------------------------------------------------- #
#  Enrolment
# --------------------------------------------------------------------------- #
@router.post("/enrolment/record")
def enrol_record(
    user_id: str = Form(...),
    phrase_text: str = Form(...),
    is_urgent: bool = Form(False),
    category: str = Form("general"),
    audio: UploadFile = File(...),
):
    """Save one enrolment sample of a phrase (call it 3–5 times per phrase)."""
    _require_user(user_id)
    if not phrase_text.strip():
        raise HTTPException(status_code=400, detail="phrase_text cannot be empty.")
    audio_bytes = _read_upload(audio)

    phrase = fb.get_or_create_phrase(user_id, phrase_text, category, is_urgent)
    audio_path = fb.upload_audio(audio_bytes, folder=f"recordings/{user_id}/{phrase['id']}",
                                 filename=f"{fb.new_id()}{_ext(audio)}",
                                 content_type=audio.content_type or "audio/wav")
    embedding = ai_bridge.extract_embedding(audio_bytes)
    rec = fb.add_recording(phrase["id"], audio_path, embedding, source="enrolment")

    return {
        "phrase": phrase,
        "recording_id": rec["id"],
        "audio_path": audio_path,
        "embedding_ok": embedding is not None,
        "samples_for_phrase": len(fb.get_recordings_for_phrase(phrase["id"])),
    }


@router.get("/phrases/{user_id}")
def list_phrases(user_id: str):
    phrases = fb.get_phrases(user_id)
    return {"user_id": user_id, "count": len(phrases), "phrases": phrases}


# --------------------------------------------------------------------------- #
#  Talk: recognise -> confirm
# --------------------------------------------------------------------------- #
@router.post("/talk/recognize")
def talk_recognize(
    user_id: str = Form(...),
    audio: UploadFile = File(...),
    language: Optional[str] = Form(None),
):
    """Gnani STT + acoustic matcher + LLM ranker -> top 3 guesses."""
    user = _require_user(user_id)
    audio_bytes = _read_upload(audio)
    lang = language or user.get("language", "en-IN")

    phrases = fb.get_phrases(user_id)
    if not phrases:
        raise HTTPException(status_code=400, detail="No phrases enrolled yet. Use /api/enrolment/record first.")
    recordings = fb.get_recordings_for_user(user_id)

    transcript = ai_bridge.transcribe(audio_bytes, lang)
    embedding = ai_bridge.extract_embedding(audio_bytes)
    matches = ai_bridge.acoustic_match(audio_bytes, embedding, recordings, phrases)
    guesses = ai_bridge.rank_top3(transcript, matches, phrases)

    audio_path = fb.upload_audio(audio_bytes, folder=f"utterances/{user_id}",
                                 filename=f"{fb.new_id()}{_ext(audio)}",
                                 content_type=audio.content_type or "audio/wav")
    utt = fb.add_utterance(user_id, audio_path, transcript, guesses)
    _cache_put(utt["id"], audio_bytes, embedding)

    return {
        "utterance_id": utt["id"],
        "transcript": transcript,
        "guesses": guesses,
        "acoustic_matches": matches,
    }


@router.post("/talk/confirm")
def talk_confirm(
    user_id: str = Form(...),
    chosen_text: str = Form(...),
    utterance_id: Optional[str] = Form(None),
    phrase_id: Optional[str] = Form(None),
    is_urgent: Optional[bool] = Form(None),
    audio: Optional[UploadFile] = File(None),
):
    """
    User picked (or typed) the right phrase.
      * saves the sample for continuous learning (source=confirmed, or correction if typed),
      * speaks it with Gnani TTS (WAV returned as base64),
      * alerts caregivers if the phrase is urgent.
    """
    user = _require_user(user_id)
    if not chosen_text.strip():
        raise HTTPException(status_code=400, detail="chosen_text cannot be empty.")

    utt = fb.get_utterance(utterance_id) if utterance_id else None
    guess_texts = [g.get("text", "").lower() for g in (utt or {}).get("guesses", [])]
    source = "confirmed" if chosen_text.strip().lower() in guess_texts else "correction"

    # Resolve the phrase (create it if the user typed a brand-new one).
    phrase = fb.get_phrase(phrase_id) if phrase_id else None
    if not phrase or phrase.get("user_id") != user_id:
        phrase = fb.get_or_create_phrase(user_id, chosen_text, "general", bool(is_urgent))
    if is_urgent and not phrase.get("is_urgent"):
        phrase = fb.update_doc("phrases", phrase["id"], {"is_urgent": True})
    phrase = fb.increment_phrase_use(phrase["id"]) or phrase
    urgent = bool(is_urgent) if is_urgent is not None else bool(phrase.get("is_urgent"))

    # Continuous learning: store this utterance as a new sample of the phrase.
    learned = False
    audio_bytes, embedding, audio_path = None, None, None
    if audio is not None:
        audio_bytes = audio.file.read() or None
    if audio_bytes is None and utterance_id:
        cached = _UTTERANCE_CACHE.get(utterance_id)
        if cached:
            audio_bytes, embedding = cached["audio"], cached["embedding"]
        elif utt:
            audio_bytes = fb.download_audio(utt.get("audio_path"))
    if audio_bytes:
        if utt and audio is None:
            audio_path = utt.get("audio_path")  # reuse the file saved during /recognize
        else:
            audio_path = fb.upload_audio(audio_bytes, folder=f"recordings/{user_id}/{phrase['id']}")
        if embedding is None:
            embedding = ai_bridge.extract_embedding(audio_bytes)
        fb.add_recording(phrase["id"], audio_path, embedding, source=source)
        learned = True

    if utt:
        fb.set_utterance_choice(utterance_id, phrase["text"])

    # Speak it.
    wav = ai_bridge.text_to_speech(phrase["text"], user.get("language", "en-IN"),
                                   user.get("voice", "female"), float(user.get("speed", 1.0)))

    # Alert caregivers for urgent phrases.
    alert = alert_service.send_caregiver_alert(user_id, phrase["text"]) if urgent else None

    return {
        "phrase": phrase,
        "source": source,
        "learned_new_sample": learned,
        "tts_audio_base64": base64.b64encode(wav).decode("ascii") if wav else None,
        "tts_mime": "audio/wav" if wav else None,
        "tts_fallback": None if wav else "browser_speech_synthesis",
        "alert_triggered": alert is not None,
        "alert": alert,
    }


# --------------------------------------------------------------------------- #
#  Alerts
# --------------------------------------------------------------------------- #
@router.post("/alerts/sos")
def sos(body: SOSIn):
    _require_user(body.user_id)
    return alert_service.send_caregiver_alert(body.user_id, body.message, is_sos=True)


@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge(alert_id: str):
    alert = alert_service.acknowledge_alert(alert_id)
    if not alert:
        raise HTTPException(status_code=404, detail=f"Alert '{alert_id}' not found.")
    return alert


@router.get("/alerts/{user_id}")
def list_alerts(user_id: str):
    alerts = fb.get_alerts(user_id)
    return {"user_id": user_id, "count": len(alerts), "alerts": alerts}


# --------------------------------------------------------------------------- #
#  History
# --------------------------------------------------------------------------- #
@router.get("/history/{user_id}")
def history(user_id: str, limit: int = 50):
    items = fb.get_history(user_id, limit)
    return {"user_id": user_id, "count": len(items), "history": items}
