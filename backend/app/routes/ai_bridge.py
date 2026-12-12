"""
ai_bridge.py  —  the ONLY place that talks to Hrithik's AI files (owner: Rithvik)

Hrithik owns: app/services/speech_service.py, matcher_service.py, llm_service.py.
We never edit those. This bridge:
  * imports them safely (if a file is missing or crashes on import, the server still starts),
  * tries the most likely function names for each job,
  * falls back to simple built-in versions so the demo always works.

👉 When Hrithik tells you his exact function names/arguments, update ONLY the
   `*_CANDIDATES` lists (or the call lines) below. Nothing else needs to change.
"""

import difflib
import importlib
import io
import math
from typing import Any, Dict, List, Optional


# --------------------------------------------------------------------------- #
#  Safe loading of Hrithik's modules
# --------------------------------------------------------------------------- #
def _load(module_name: str):
    try:
        mod = importlib.import_module(f"app.services.{module_name}")
        print(f"[ai_bridge] Loaded {module_name}")
        return mod
    except Exception as e:
        print(f"[ai_bridge] {module_name} not available yet ({e.__class__.__name__}: {e}). Using fallback.")
        return None


speech_service = _load("speech_service")
matcher_service = _load("matcher_service")
llm_service = _load("llm_service")

# Function names we try, in order. Edit these to match Hrithik's code.
STT_CANDIDATES = ["transcribe", "speech_to_text", "stt", "transcribe_audio"]
TTS_CANDIDATES = ["text_to_speech", "synthesize", "tts", "synthesize_speech"]
EMBED_CANDIDATES = ["extract_embedding", "get_embedding", "compute_embedding", "embed"]
MATCH_CANDIDATES = ["match", "match_audio", "find_matches", "acoustic_match"]
RANK_CANDIDATES = ["rank_guesses", "rank", "get_top3", "rank_phrases", "top3"]


def _try_call(module, names: List[str], arg_options: List[tuple], label: str):
    """Try each function name with each argument pattern. Returns (ok, result)."""
    if module is None:
        return False, None
    for name in names:
        fn = getattr(module, name, None)
        if not callable(fn):
            continue
        for args, kwargs in arg_options:
            try:
                return True, fn(*args, **kwargs)
            except TypeError:
                continue  # wrong argument shape, try the next pattern
            except Exception as e:
                print(f"[ai_bridge] {label}: {module.__name__}.{name} raised {e.__class__.__name__}: {e}")
                return False, None
    return False, None


# --------------------------------------------------------------------------- #
#  Speech-to-text (Gnani)
# --------------------------------------------------------------------------- #
def transcribe(audio_bytes: bytes, language: str = "en-IN") -> str:
    ok, result = _try_call(speech_service, STT_CANDIDATES, [
        ((audio_bytes,), {"language": language}),
        ((audio_bytes, language), {}),
        ((audio_bytes,), {}),
    ], "STT")
    if ok and result is not None:
        if isinstance(result, dict):
            return str(result.get("transcript") or result.get("text") or "")
        return str(result)
    return ""  # fallback: no transcript, acoustic matcher still works


# --------------------------------------------------------------------------- #
#  Text-to-speech (Gnani) -> WAV bytes or None
# --------------------------------------------------------------------------- #
def text_to_speech(text: str, language: str = "en-IN", voice: str = "female",
                   speed: float = 1.0) -> Optional[bytes]:
    ok, result = _try_call(speech_service, TTS_CANDIDATES, [
        ((text,), {"language": language, "voice": voice, "speed": speed}),
        ((text,), {"language": language, "voice": voice}),
        ((text, language, voice), {}),
        ((text, language), {}),
        ((text,), {}),
    ], "TTS")
    if ok and result:
        if isinstance(result, (bytes, bytearray)):
            return bytes(result)
        if isinstance(result, dict):
            audio = result.get("audio") or result.get("wav")
            if isinstance(audio, (bytes, bytearray)):
                return bytes(audio)
            if isinstance(audio, str):
                import base64
                try:
                    return base64.b64decode(audio)
                except Exception:
                    pass
        if isinstance(result, str):  # maybe a file path
            try:
                with open(result, "rb") as f:
                    return f.read()
            except OSError:
                pass
    return None  # frontend falls back to the browser's speechSynthesis


# --------------------------------------------------------------------------- #
#  Embeddings (matcher)
# --------------------------------------------------------------------------- #
def _fallback_embedding(audio_bytes: bytes) -> Optional[List[float]]:
    """Simple MFCC mean+std vector (80 numbers). Works for WAV/FLAC/OGG."""
    try:
        import numpy as np
        import librosa
        import soundfile as sf
        y, sr = sf.read(io.BytesIO(audio_bytes), dtype="float32", always_2d=False)
        if y.ndim > 1:
            y = y.mean(axis=1)
        if sr != 16000:
            y = librosa.resample(y, orig_sr=sr, target_sr=16000)
            sr = 16000
        y, _ = librosa.effects.trim(y, top_db=25)
        if len(y) < sr // 10:
            return None
        mfcc = librosa.feature.mfcc(y=y, sr=sr, n_mfcc=40)
        vec = np.concatenate([mfcc.mean(axis=1), mfcc.std(axis=1)])
        return vec.astype(float).tolist()
    except Exception as e:
        print(f"[ai_bridge] Fallback embedding failed ({e}). Send WAV audio from the frontend.")
        return None


def extract_embedding(audio_bytes: bytes) -> Optional[List[float]]:
    ok, result = _try_call(matcher_service, EMBED_CANDIDATES, [((audio_bytes,), {})], "embedding")
    if ok and result is not None:
        try:
            import numpy as np
            return np.asarray(result, dtype=float).tolist()
        except Exception:
            return result
    return _fallback_embedding(audio_bytes)


# --------------------------------------------------------------------------- #
#  Acoustic matching -> [{"phrase_id", "text", "score"}] best first
# --------------------------------------------------------------------------- #
def _flatten(v: Any) -> List[float]:
    if v is None:
        return []
    if isinstance(v, (list, tuple)) and v and isinstance(v[0], (list, tuple)):
        return [float(x) for row in v for x in row]
    try:
        return [float(x) for x in v]
    except (TypeError, ValueError):
        return []


def _cosine(a: List[float], b: List[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _normalise_matches(result: Any, phrases_by_id: Dict[str, dict]) -> List[Dict]:
    """Accept lists of dicts or (phrase_id, score) tuples from Hrithik's matcher."""
    out = []
    for item in result or []:
        if isinstance(item, dict):
            pid = item.get("phrase_id") or item.get("id")
            text = item.get("text") or item.get("phrase_text") or phrases_by_id.get(pid, {}).get("text")
            score = float(item.get("score", item.get("similarity", 0.0)))
        elif isinstance(item, (list, tuple)) and len(item) >= 2:
            pid, score = item[0], float(item[1])
            text = phrases_by_id.get(pid, {}).get("text", str(pid))
        else:
            continue
        if text:
            out.append({"phrase_id": pid, "text": text, "score": round(score, 4)})
    return out


def acoustic_match(audio_bytes: bytes, embedding: Optional[List[float]],
                   recordings: List[dict], phrases: List[dict], top_k: int = 5) -> List[Dict]:
    phrases_by_id = {p["id"]: p for p in phrases}
    ok, result = _try_call(matcher_service, MATCH_CANDIDATES, [
        ((embedding, recordings), {}),
        ((audio_bytes, recordings), {}),
        ((embedding, recordings, top_k), {}),
    ], "matcher")
    if ok and result:
        matches = _normalise_matches(result, phrases_by_id)
        if matches:
            return sorted(matches, key=lambda m: m["score"], reverse=True)[:top_k]

    # Fallback: best cosine similarity per phrase across its saved recordings.
    query = _flatten(embedding)
    best: Dict[str, float] = {}
    for rec in recordings:
        s = _cosine(query, _flatten(rec.get("embedding")))
        pid = rec.get("phrase_id")
        if pid in phrases_by_id and s > best.get(pid, -1.0):
            best[pid] = s
    ranked = sorted(best.items(), key=lambda kv: kv[1], reverse=True)[:top_k]
    return [{"phrase_id": pid, "text": phrases_by_id[pid]["text"], "score": round(s, 4)}
            for pid, s in ranked]


# --------------------------------------------------------------------------- #
#  LLM top-3 ranker (Gemini) -> [{"phrase_id", "text", "is_urgent", "score"}]
# --------------------------------------------------------------------------- #
def _fallback_rank(transcript: str, matches: List[Dict], phrases: List[dict]) -> List[Dict]:
    """Blend acoustic score with text similarity to the STT transcript, plus a small use-count boost."""
    acoustic = {m["phrase_id"]: m["score"] for m in matches}
    max_use = max([int(p.get("use_count", 0)) for p in phrases] + [1])
    t = (transcript or "").lower().strip()
    scored = []
    for p in phrases:
        text_sim = difflib.SequenceMatcher(None, t, p["text"].lower()).ratio() if t else 0.0
        a = acoustic.get(p["id"], 0.0)
        use = int(p.get("use_count", 0)) / max_use
        if t and acoustic:
            score = 0.55 * a + 0.35 * text_sim + 0.10 * use
        elif acoustic:
            score = 0.85 * a + 0.15 * use
        else:
            score = 0.85 * text_sim + 0.15 * use
        scored.append((score, p))
    scored.sort(key=lambda x: x[0], reverse=True)
    return [{"phrase_id": p["id"], "text": p["text"], "is_urgent": bool(p.get("is_urgent")),
             "score": round(s, 4)} for s, p in scored[:3]]


def rank_top3(transcript: str, matches: List[Dict], phrases: List[dict]) -> List[Dict]:
    phrases_by_id = {p["id"]: p for p in phrases}
    ok, result = _try_call(llm_service, RANK_CANDIDATES, [
        ((transcript, matches, phrases), {}),
        ((transcript, matches), {}),
        ((transcript, phrases), {}),
    ], "LLM ranker")
    if ok and result:
        guesses = []
        for item in result:
            if isinstance(item, str):
                p = next((x for x in phrases if x["text"].lower() == item.lower()), None)
                guesses.append({"phrase_id": p["id"] if p else None, "text": item,
                                "is_urgent": bool(p and p.get("is_urgent")), "score": None})
            elif isinstance(item, dict):
                pid = item.get("phrase_id") or item.get("id")
                text = item.get("text") or phrases_by_id.get(pid, {}).get("text")
                if not pid and text:
                    p = next((x for x in phrases if x["text"].lower() == text.lower()), None)
                    pid = p["id"] if p else None
                if text:
                    guesses.append({"phrase_id": pid, "text": text,
                                    "is_urgent": bool(phrases_by_id.get(pid, {}).get("is_urgent")),
                                    "score": item.get("score")})
        if guesses:
            return guesses[:3]
    return _fallback_rank(transcript, matches, phrases)


def status() -> Dict[str, bool]:
    """Which of Hrithik's modules loaded — shown at GET /api/health."""
    return {"speech_service": speech_service is not None,
            "matcher_service": matcher_service is not None,
            "llm_service": llm_service is not None}
