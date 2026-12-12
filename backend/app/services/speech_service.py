"""
VaakSetu - speech_service.py
============================
Gnani Vachana Speech-to-Text (Prisma v3.0) and Text-to-Speech (Timbre v3.0).

Public functions
----------------
transcribe_audio(audio_bytes, filename, language_code, keyterms)
    -> {"transcript": str, "detected_language": str}

synthesize_speech(text, language_code, voice, speed)
    -> str  (base64-encoded WAV audio)

synthesize_speech_bytes(text, language_code, voice, speed)
    -> bytes (raw WAV audio)

Mock mode
---------
If GNANI_API_KEY is missing (or GNANI_MOCK=1), no network calls are made:
transcription returns a fake transcript and TTS returns a short beep WAV.
This lets the whole team test the app without spending API credits.

Quick self-test (run from the `backend` folder):
    python -m app.services.speech_service
    python -m app.services.speech_service C:\\path\\to\\some_audio.wav
"""

from __future__ import annotations

import base64
import binascii
import io
import json
import logging
import math
import os
import struct
import wave
from typing import Any, Iterable, Optional

import httpx

# Load variables from a .env file if python-dotenv is installed.
try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:  # pragma: no cover - dotenv is optional
    pass

logger = logging.getLogger("vaaksetu.speech")

# --------------------------------------------------------------------------
# Configuration
# --------------------------------------------------------------------------
STT_URL = os.getenv("GNANI_STT_URL", "https://api.vachana.ai/stt/v3")
TTS_URL = os.getenv("GNANI_TTS_URL", "https://api.vachana.ai/api/v1/tts/inference")

STT_MODEL = "prisma-v3.0"
TTS_MODEL = "timbre-v3.0"
DEFAULT_VOICE = os.getenv("GNANI_TTS_VOICE", "Shivani")

# Name of the multipart field that carries the audio file. If Gnani's docs
# use a different name (e.g. "audio_file"), set GNANI_STT_FILE_FIELD in .env.
STT_FILE_FIELD = os.getenv("GNANI_STT_FILE_FIELD", "file")

SUPPORTED_STT_LANGUAGES = {"hi-IN", "en-IN", "indic-auto"}
SUPPORTED_SPEEDS = (0.8, 1.0, 1.2)
MAX_KEYTERMS = 100
MAX_TTS_CHARS = 1000
REQUEST_TIMEOUT = float(os.getenv("GNANI_TIMEOUT_SECONDS", "30"))


class SpeechServiceError(Exception):
    """Raised when Gnani STT/TTS fails. The message is safe to show in logs."""


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------
def _api_key() -> str:
    return os.getenv("GNANI_API_KEY", "").strip()


def is_mock_mode() -> bool:
    """True when no API key is set or GNANI_MOCK=1/true/yes."""
    forced = os.getenv("GNANI_MOCK", "").strip().lower() in {"1", "true", "yes"}
    return forced or not _api_key()


def _auth_headers() -> dict[str, str]:
    return {"X-API-Key-ID": _api_key()}


def _guess_mime(filename: Optional[str]) -> str:
    name = (filename or "").lower()
    if name.endswith(".wav"):
        return "audio/wav"
    if name.endswith(".webm"):
        return "audio/webm"
    if name.endswith(".mp3"):
        return "audio/mpeg"
    if name.endswith(".ogg") or name.endswith(".opus"):
        return "audio/ogg"
    if name.endswith(".m4a") or name.endswith(".mp4"):
        return "audio/mp4"
    if name.endswith(".flac"):
        return "audio/flac"
    return "application/octet-stream"


def _clean_keyterms(keyterms: Optional[Iterable[Any]]) -> list[str]:
    """Strip, de-duplicate (case-insensitive) and cap the keyterm list."""
    if not keyterms:
        return []
    if isinstance(keyterms, str):
        # Accept a JSON string too, e.g. '["paani", "dawai"]'
        try:
            parsed = json.loads(keyterms)
            keyterms = parsed if isinstance(parsed, list) else [keyterms]
        except ValueError:
            keyterms = [keyterms]
    seen: set[str] = set()
    cleaned: list[str] = []
    for term in keyterms:
        if term is None:
            continue
        text = str(term).strip()
        key = text.casefold()
        if text and key not in seen:
            seen.add(key)
            cleaned.append(text)
        if len(cleaned) >= MAX_KEYTERMS:
            break
    return cleaned


def _find_first_string(payload: Any, keys: tuple[str, ...]) -> Optional[str]:
    """Search a nested JSON object (dicts/lists) for the first string under any key."""
    if isinstance(payload, dict):
        for key in keys:
            value = payload.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        for value in payload.values():
            found = _find_first_string(value, keys)
            if found:
                return found
    elif isinstance(payload, list):
        for item in payload:
            found = _find_first_string(item, keys)
            if found:
                return found
    return None


def _raise_for_status(resp: httpx.Response, what: str) -> None:
    if resp.status_code < 400:
        return
    detail = ""
    try:
        body = resp.json()
        detail = _find_first_string(body, ("detail", "message", "error", "msg")) or str(body)
    except ValueError:
        detail = resp.text[:300]
    if resp.status_code in (401, 403):
        hint = "check that GNANI_API_KEY in your .env is correct and active"
    elif resp.status_code == 429:
        hint = "rate limited / out of credits - wait a bit and retry"
    elif resp.status_code == 422 or resp.status_code == 400:
        hint = "the request fields were rejected - compare them with Gnani's docs"
    else:
        hint = "Gnani server error"
    raise SpeechServiceError(f"Gnani {what} failed (HTTP {resp.status_code}: {hint}). {detail}")


def _make_beep_wav(seconds: float = 0.6, sample_rate: int = 16000, freq: float = 440.0) -> bytes:
    """A short, quiet sine-wave WAV used as mock TTS output."""
    n_samples = int(seconds * sample_rate)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)  # 16-bit
        wav.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_samples):
            fade = min(1.0, i / 800, (n_samples - i) / 800)  # avoid clicks
            value = int(6000 * fade * math.sin(2 * math.pi * freq * i / sample_rate))
            frames += struct.pack("<h", value)
        wav.writeframes(bytes(frames))
    return buf.getvalue()


# --------------------------------------------------------------------------
# Speech-to-Text
# --------------------------------------------------------------------------
def transcribe_audio(
    audio_bytes: bytes,
    filename: str = "audio.wav",
    language_code: str = "indic-auto",
    keyterms: Optional[Iterable[str]] = None,
) -> dict[str, str]:
    """
    Send audio to Gnani Prisma v3.0 STT.

    keyterms: the user's enrolled phrases. They are sent as a JSON array so the
    recogniser is nudged toward this user's personal vocabulary.

    Returns {"transcript": str, "detected_language": str}.
    Raises SpeechServiceError on network/API problems (never in mock mode).
    """
    if not audio_bytes:
        raise SpeechServiceError("audio_bytes is empty - nothing to transcribe")

    if language_code not in SUPPORTED_STT_LANGUAGES:
        logger.warning("Unsupported language_code %r, using 'indic-auto'", language_code)
        language_code = "indic-auto"

    terms = _clean_keyterms(keyterms)

    if is_mock_mode():
        logger.info("[MOCK] transcribe_audio called (%d bytes, %s)", len(audio_bytes), language_code)
        fake = terms[0] if terms else "mock transcript - set GNANI_API_KEY for real STT"
        detected = "hi-IN" if language_code == "indic-auto" else language_code
        return {"transcript": fake, "detected_language": detected}

    files = {STT_FILE_FIELD: (filename or "audio.wav", audio_bytes, _guess_mime(filename))}
    data: dict[str, str] = {
        "model": STT_MODEL,
        "language_code": language_code,
        "format": "transcribe",
    }
    if terms:
        data["keyterms"] = json.dumps(terms, ensure_ascii=False)

    try:
        resp = httpx.post(
            STT_URL,
            headers=_auth_headers(),
            data=data,
            files=files,
            timeout=REQUEST_TIMEOUT,
        )
    except httpx.TimeoutException as exc:
        raise SpeechServiceError(f"Gnani STT timed out after {REQUEST_TIMEOUT:.0f}s") from exc
    except httpx.HTTPError as exc:
        raise SpeechServiceError(f"Could not reach Gnani STT: {exc}") from exc

    _raise_for_status(resp, "STT")

    try:
        payload = resp.json()
    except ValueError as exc:
        raise SpeechServiceError(f"Gnani STT returned non-JSON: {resp.text[:200]}") from exc

    transcript = _find_first_string(payload, ("transcript", "text", "transcription")) or ""
    detected = _find_first_string(
        payload, ("detected_language", "language_code", "language", "lang")
    )
    if not detected:
        detected = language_code if language_code != "indic-auto" else "unknown"

    return {"transcript": transcript, "detected_language": detected}


# --------------------------------------------------------------------------
# Text-to-Speech
# --------------------------------------------------------------------------
def _snap_speed(speed: Any) -> float:
    try:
        value = float(speed)
    except (TypeError, ValueError):
        return 1.0
    return min(SUPPORTED_SPEEDS, key=lambda s: abs(s - value))


def synthesize_speech_bytes(
    text: str,
    language_code: str = "hi-IN",
    voice: str = DEFAULT_VOICE,
    speed: float = 1.0,
) -> bytes:
    """Same as synthesize_speech but returns raw WAV bytes."""
    text = (text or "").strip()
    if not text:
        raise SpeechServiceError("text is empty - nothing to speak")
    if len(text) > MAX_TTS_CHARS:
        logger.warning("TTS text longer than %d chars, truncating", MAX_TTS_CHARS)
        text = text[:MAX_TTS_CHARS]

    # TTS needs a concrete language, "indic-auto" is STT-only.
    if not language_code or language_code == "indic-auto":
        language_code = "hi-IN"

    speed_value = _snap_speed(speed)
    voice = (voice or DEFAULT_VOICE).strip()

    if is_mock_mode():
        logger.info("[MOCK] synthesize_speech called: %r", text[:60])
        return _make_beep_wav()

    body = {
        "text": text,
        "model": TTS_MODEL,
        "voice": voice,
        "language": language_code,
        "speed": speed_value,
        "audio_config": {"container": "wav"},
    }

    try:
        resp = httpx.post(
            TTS_URL,
            headers={**_auth_headers(), "Content-Type": "application/json"},
            json=body,
            timeout=REQUEST_TIMEOUT,
        )
    except httpx.TimeoutException as exc:
        raise SpeechServiceError(f"Gnani TTS timed out after {REQUEST_TIMEOUT:.0f}s") from exc
    except httpx.HTTPError as exc:
        raise SpeechServiceError(f"Could not reach Gnani TTS: {exc}") from exc

    _raise_for_status(resp, "TTS")

    content_type = resp.headers.get("content-type", "").lower()

    # Case 1: the API streams raw audio back.
    if content_type.startswith("audio/") or "octet-stream" in content_type:
        if not resp.content:
            raise SpeechServiceError("Gnani TTS returned empty audio")
        return resp.content

    # Case 2: the API returns JSON with base64 audio inside.
    try:
        payload = resp.json()
    except ValueError as exc:
        raise SpeechServiceError(
            f"Gnani TTS returned unexpected content-type {content_type!r}"
        ) from exc

    b64_audio = _find_first_string(
        payload, ("audio", "audio_content", "audio_base64", "audioContent", "data")
    )
    if not b64_audio:
        raise SpeechServiceError(f"No audio found in Gnani TTS response: {str(payload)[:200]}")
    if b64_audio.startswith("data:") and "," in b64_audio:  # data URI
        b64_audio = b64_audio.split(",", 1)[1]
    try:
        return base64.b64decode(b64_audio, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise SpeechServiceError("Gnani TTS audio was not valid base64") from exc


def synthesize_speech(
    text: str,
    language_code: str = "hi-IN",
    voice: str = DEFAULT_VOICE,
    speed: float = 1.0,
) -> str:
    """
    Convert text to speech with Gnani Timbre v3.0.

    speed is snapped to the nearest of 0.8, 1.0, 1.2.
    Returns base64-encoded WAV audio (ready to send to the frontend as JSON and
    play with: new Audio("data:audio/wav;base64," + audio)).
    """
    audio = synthesize_speech_bytes(text, language_code=language_code, voice=voice, speed=speed)
    return base64.b64encode(audio).decode("ascii")


# --------------------------------------------------------------------------
# Self-test:  python -m app.services.speech_service [optional_audio_file]
# --------------------------------------------------------------------------
if __name__ == "__main__":
    import sys
    import tempfile

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    print(f"Mock mode: {is_mock_mode()}")

    phrases = ["मुझे पानी चाहिए", "I need my medicine", "दर्द हो रहा है"]

    try:
        if len(sys.argv) > 1:
            with open(sys.argv[1], "rb") as f:
                audio = f.read()
            result = transcribe_audio(audio, os.path.basename(sys.argv[1]), "indic-auto", phrases)
        else:
            result = transcribe_audio(_make_beep_wav(), "beep.wav", "indic-auto", phrases)
        print("STT result:", json.dumps(result, ensure_ascii=False))

        b64 = synthesize_speech("मुझे पानी चाहिए", language_code="hi-IN", speed=1.0)
        out_path = os.path.join(tempfile.gettempdir(), "vaaksetu_tts_test.wav")
        with open(out_path, "wb") as f:
            f.write(base64.b64decode(b64))
        print(f"TTS OK: {len(b64)} base64 chars, saved to {out_path}")
    except SpeechServiceError as err:
        print("ERROR:", err)
        sys.exit(1)
