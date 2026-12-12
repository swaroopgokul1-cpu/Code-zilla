"""
firebase_service.py  —  VaakSetu data layer (owner: Rithvik)

Two modes, chosen automatically at startup:
  1. FIREBASE MODE  – if FIREBASE_CREDENTIALS_PATH points to a real service-account
                      JSON file, data goes to Firestore and audio to Firebase Storage.
  2. LOCAL MODE     – otherwise, data goes to backend/local_data/db.json and audio to
                      backend/local_data/audio/. The demo never crashes for lack of keys.

Collections (same field names in both modes):
  users       : id, name, language, voice, speed, condition, consent_given_at
  caregivers  : id, user_id, name, relation, phone, fcm_token
  phrases     : id, user_id, text, category, is_urgent, use_count
  recordings  : id, phrase_id, audio_path, embedding, source, created_at
  utterances  : id, user_id, audio_path, stt_transcript, guesses, chosen_text, created_at
  alerts      : id, user_id, phrase_text, sent_to, status, created_at
"""

import json
import os
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

# backend/ folder (this file is backend/app/services/firebase_service.py)
BACKEND_DIR = Path(__file__).resolve().parents[2]
LOCAL_DIR = BACKEND_DIR / "local_data"
LOCAL_DB_FILE = LOCAL_DIR / "db.json"
LOCAL_AUDIO_DIR = LOCAL_DIR / "audio"

COLLECTIONS = ["users", "caregivers", "phrases", "recordings", "utterances", "alerts"]

_db = None          # Firestore client (Firebase mode)
_bucket = None      # Storage bucket (Firebase mode)
_mode = "local"     # "firebase" or "local"
_lock = threading.Lock()
_initialized = False


# --------------------------------------------------------------------------- #
#  Setup
# --------------------------------------------------------------------------- #
def init_firebase() -> str:
    """Connect to Firebase if possible, else fall back to local JSON. Returns the mode."""
    global _db, _bucket, _mode, _initialized
    if _initialized:
        return _mode
    _initialized = True

    cred_path = (os.getenv("FIREBASE_CREDENTIALS_PATH") or "").strip()
    bucket_name = (os.getenv("FIREBASE_STORAGE_BUCKET") or "").strip()

    if cred_path:
        full_path = Path(cred_path)
        if not full_path.is_absolute():
            full_path = BACKEND_DIR / cred_path
        if full_path.exists():
            try:
                import firebase_admin
                from firebase_admin import credentials, firestore, storage

                if not firebase_admin._apps:
                    options = {"storageBucket": bucket_name} if bucket_name else None
                    firebase_admin.initialize_app(credentials.Certificate(str(full_path)), options)
                _db = firestore.client()
                if bucket_name:
                    _bucket = storage.bucket()
                _mode = "firebase"
                print(f"[firebase_service] Connected to Firebase "
                      f"(storage: {'on' if _bucket else 'off - audio saved locally'})")
                return _mode
            except Exception as e:  # bad JSON, no internet, etc.
                print(f"[firebase_service] Firebase init failed ({e}). Using LOCAL mode.")
        else:
            print(f"[firebase_service] Credentials file not found at {full_path}. Using LOCAL mode.")
    else:
        print("[firebase_service] FIREBASE_CREDENTIALS_PATH not set. Using LOCAL mode.")

    _mode = "local"
    LOCAL_DIR.mkdir(parents=True, exist_ok=True)
    LOCAL_AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    if not LOCAL_DB_FILE.exists():
        _save_local({c: {} for c in COLLECTIONS})
    return _mode


def get_mode() -> str:
    init_firebase()
    return _mode


def is_firebase() -> bool:
    return get_mode() == "firebase"


# --------------------------------------------------------------------------- #
#  Small helpers
# --------------------------------------------------------------------------- #
def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return uuid.uuid4().hex[:20]


def _jsonable(value: Any) -> Any:
    """Turn numpy arrays / numpy numbers into plain Python so JSON + Firestore accept them."""
    try:
        import numpy as np
        if isinstance(value, np.ndarray):
            return value.tolist()
        if isinstance(value, np.generic):
            return value.item()
    except ImportError:
        pass
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    return value


def _encode_embedding(embedding: Any) -> Any:
    """Firestore can't store nested arrays, so 2-D embeddings are stored as a JSON string."""
    if embedding is None:
        return None
    emb = _jsonable(embedding)
    if isinstance(emb, list) and emb and isinstance(emb[0], list):
        return json.dumps(emb)
    return emb


def decode_embedding(stored: Any) -> Any:
    if isinstance(stored, str):
        try:
            return json.loads(stored)
        except ValueError:
            return None
    return stored


def _load_local() -> Dict[str, Dict[str, dict]]:
    try:
        with open(LOCAL_DB_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (FileNotFoundError, ValueError):
        data = {}
    for c in COLLECTIONS:
        data.setdefault(c, {})
    return data


def _save_local(data: dict) -> None:
    LOCAL_DIR.mkdir(parents=True, exist_ok=True)
    tmp = LOCAL_DB_FILE.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, LOCAL_DB_FILE)


# --------------------------------------------------------------------------- #
#  Generic CRUD (works in both modes)
# --------------------------------------------------------------------------- #
def create_doc(collection: str, data: dict, doc_id: Optional[str] = None) -> dict:
    init_firebase()
    doc_id = doc_id or data.get("id") or new_id()
    doc = _jsonable({**data, "id": doc_id})
    if _mode == "firebase":
        _db.collection(collection).document(doc_id).set(doc)
    else:
        with _lock:
            db = _load_local()
            db[collection][doc_id] = doc
            _save_local(db)
    return doc


def get_doc(collection: str, doc_id: str) -> Optional[dict]:
    init_firebase()
    if _mode == "firebase":
        snap = _db.collection(collection).document(doc_id).get()
        return snap.to_dict() if snap.exists else None
    with _lock:
        return _load_local()[collection].get(doc_id)


def update_doc(collection: str, doc_id: str, updates: dict) -> Optional[dict]:
    init_firebase()
    updates = _jsonable(updates)
    if _mode == "firebase":
        ref = _db.collection(collection).document(doc_id)
        if not ref.get().exists:
            return None
        ref.update(updates)
        return ref.get().to_dict()
    with _lock:
        db = _load_local()
        if doc_id not in db[collection]:
            return None
        db[collection][doc_id].update(updates)
        _save_local(db)
        return db[collection][doc_id]


def delete_doc(collection: str, doc_id: str) -> bool:
    init_firebase()
    if _mode == "firebase":
        _db.collection(collection).document(doc_id).delete()
        return True
    with _lock:
        db = _load_local()
        existed = db[collection].pop(doc_id, None) is not None
        _save_local(db)
        return existed


def query_docs(collection: str, field: str, value: Any) -> List[dict]:
    """All docs where doc[field] == value. (Sorting is done in Python, so no Firestore index is needed.)"""
    init_firebase()
    if _mode == "firebase":
        try:
            from google.cloud.firestore_v1.base_query import FieldFilter
            stream = _db.collection(collection).where(filter=FieldFilter(field, "==", value)).stream()
        except ImportError:
            stream = _db.collection(collection).where(field, "==", value).stream()
        return [s.to_dict() for s in stream]
    with _lock:
        return [d for d in _load_local()[collection].values() if d.get(field) == value]


def _newest_first(docs: List[dict]) -> List[dict]:
    return sorted(docs, key=lambda d: d.get("created_at", ""), reverse=True)


# --------------------------------------------------------------------------- #
#  Audio storage
# --------------------------------------------------------------------------- #
def upload_audio(audio_bytes: bytes, folder: str, filename: Optional[str] = None,
                 content_type: str = "audio/wav") -> str:
    """Save audio and return its audio_path (Storage blob path or local relative path)."""
    init_firebase()
    filename = filename or f"{new_id()}.wav"
    path = f"{folder}/{filename}"
    if _mode == "firebase" and _bucket is not None:
        blob = _bucket.blob(path)
        blob.upload_from_string(audio_bytes, content_type=content_type)
        return path
    local_file = LOCAL_AUDIO_DIR / path
    local_file.parent.mkdir(parents=True, exist_ok=True)
    local_file.write_bytes(audio_bytes)
    return f"local_data/audio/{path}"


def download_audio(audio_path: str) -> Optional[bytes]:
    init_firebase()
    if not audio_path:
        return None
    try:
        if audio_path.startswith("local_data/"):
            return (BACKEND_DIR / audio_path).read_bytes()
        if _bucket is not None:
            return _bucket.blob(audio_path).download_as_bytes()
    except Exception as e:
        print(f"[firebase_service] Could not read audio {audio_path}: {e}")
    return None


def delete_audio(audio_path: str) -> None:
    init_firebase()
    if not audio_path:
        return
    try:
        if audio_path.startswith("local_data/"):
            f = BACKEND_DIR / audio_path
            if f.exists():
                f.unlink()
        elif _bucket is not None:
            _bucket.blob(audio_path).delete()
    except Exception as e:
        print(f"[firebase_service] Could not delete audio {audio_path}: {e}")


# --------------------------------------------------------------------------- #
#  1. users
# --------------------------------------------------------------------------- #
def save_user(name: str, language: str = "en-IN", voice: str = "female", speed: float = 1.0,
              condition: str = "dysarthria", consent_given: bool = True,
              user_id: Optional[str] = None) -> dict:
    existing = get_doc("users", user_id) if user_id else None
    consent_at = (existing or {}).get("consent_given_at") or (now_iso() if consent_given else None)
    data = {
        "name": name,
        "language": language,
        "voice": voice,
        "speed": speed,
        "condition": condition,
        "consent_given_at": consent_at,
    }
    return create_doc("users", data, doc_id=user_id)


def get_user(user_id: str) -> Optional[dict]:
    return get_doc("users", user_id)


def delete_user(user_id: str) -> dict:
    """Delete a user and EVERYTHING linked to them (privacy: 'delete my data')."""
    counts = {c: 0 for c in COLLECTIONS}
    for phrase in get_phrases(user_id):
        for rec in get_recordings_for_phrase(phrase["id"]):
            delete_audio(rec.get("audio_path"))
            delete_doc("recordings", rec["id"])
            counts["recordings"] += 1
        delete_doc("phrases", phrase["id"])
        counts["phrases"] += 1
    for utt in query_docs("utterances", "user_id", user_id):
        delete_audio(utt.get("audio_path"))
        delete_doc("utterances", utt["id"])
        counts["utterances"] += 1
    for col in ("caregivers", "alerts"):
        for doc in query_docs(col, "user_id", user_id):
            delete_doc(col, doc["id"])
            counts[col] += 1
    if delete_doc("users", user_id):
        counts["users"] = 1
    return counts


# --------------------------------------------------------------------------- #
#  2. caregivers
# --------------------------------------------------------------------------- #
def add_caregiver(user_id: str, name: str, relation: str = "", phone: str = "",
                  fcm_token: Optional[str] = None, caregiver_id: Optional[str] = None) -> dict:
    data = {"user_id": user_id, "name": name, "relation": relation,
            "phone": phone, "fcm_token": fcm_token}
    return create_doc("caregivers", data, doc_id=caregiver_id)


def get_caregivers(user_id: str) -> List[dict]:
    return query_docs("caregivers", "user_id", user_id)


def replace_caregivers(user_id: str, caregivers: List[dict]) -> List[dict]:
    for old in get_caregivers(user_id):
        delete_doc("caregivers", old["id"])
    return [add_caregiver(user_id, **cg) for cg in caregivers]


# --------------------------------------------------------------------------- #
#  3. phrases
# --------------------------------------------------------------------------- #
def add_phrase(user_id: str, text: str, category: str = "general", is_urgent: bool = False) -> dict:
    data = {"user_id": user_id, "text": text.strip(), "category": category,
            "is_urgent": bool(is_urgent), "use_count": 0}
    return create_doc("phrases", data)


def get_phrases(user_id: str) -> List[dict]:
    phrases = query_docs("phrases", "user_id", user_id)
    return sorted(phrases, key=lambda p: (-int(p.get("use_count", 0)), p.get("text", "")))


def get_phrase(phrase_id: str) -> Optional[dict]:
    return get_doc("phrases", phrase_id)


def find_phrase_by_text(user_id: str, text: str) -> Optional[dict]:
    target = text.strip().lower()
    for p in query_docs("phrases", "user_id", user_id):
        if p.get("text", "").strip().lower() == target:
            return p
    return None


def get_or_create_phrase(user_id: str, text: str, category: str = "general",
                         is_urgent: bool = False) -> dict:
    phrase = find_phrase_by_text(user_id, text)
    if phrase:
        if is_urgent and not phrase.get("is_urgent"):
            phrase = update_doc("phrases", phrase["id"], {"is_urgent": True})
        return phrase
    return add_phrase(user_id, text, category, is_urgent)


def increment_phrase_use(phrase_id: str) -> Optional[dict]:
    phrase = get_phrase(phrase_id)
    if not phrase:
        return None
    return update_doc("phrases", phrase_id, {"use_count": int(phrase.get("use_count", 0)) + 1})


# --------------------------------------------------------------------------- #
#  4. recordings
# --------------------------------------------------------------------------- #
def add_recording(phrase_id: str, audio_path: str, embedding: Any = None,
                  source: str = "enrolment") -> dict:
    if source not in ("enrolment", "confirmed", "correction"):
        source = "enrolment"
    data = {"phrase_id": phrase_id, "audio_path": audio_path,
            "embedding": _encode_embedding(embedding), "source": source,
            "created_at": now_iso()}
    return create_doc("recordings", data)


def get_recordings_for_phrase(phrase_id: str) -> List[dict]:
    recs = query_docs("recordings", "phrase_id", phrase_id)
    for r in recs:
        r["embedding"] = decode_embedding(r.get("embedding"))
    return _newest_first(recs)


def get_recordings_for_user(user_id: str) -> List[dict]:
    """Every recording of every phrase this user has (each tagged with phrase text)."""
    out = []
    for phrase in get_phrases(user_id):
        for rec in get_recordings_for_phrase(phrase["id"]):
            rec["phrase_text"] = phrase["text"]
            rec["is_urgent"] = phrase.get("is_urgent", False)
            out.append(rec)
    return out


# --------------------------------------------------------------------------- #
#  5. utterances
# --------------------------------------------------------------------------- #
def add_utterance(user_id: str, audio_path: str, stt_transcript: str = "",
                  guesses: Optional[list] = None) -> dict:
    data = {"user_id": user_id, "audio_path": audio_path, "stt_transcript": stt_transcript,
            "guesses": guesses or [], "chosen_text": None, "created_at": now_iso()}
    return create_doc("utterances", data)


def get_utterance(utterance_id: str) -> Optional[dict]:
    return get_doc("utterances", utterance_id)


def set_utterance_choice(utterance_id: str, chosen_text: str) -> Optional[dict]:
    return update_doc("utterances", utterance_id, {"chosen_text": chosen_text})


def get_history(user_id: str, limit: int = 50) -> List[dict]:
    return _newest_first(query_docs("utterances", "user_id", user_id))[:limit]


# --------------------------------------------------------------------------- #
#  6. alerts
# --------------------------------------------------------------------------- #
def create_alert(user_id: str, phrase_text: str, sent_to: List[str], status: str = "sent") -> dict:
    data = {"user_id": user_id, "phrase_text": phrase_text, "sent_to": sent_to,
            "status": status, "created_at": now_iso()}
    return create_doc("alerts", data)


def get_alert(alert_id: str) -> Optional[dict]:
    return get_doc("alerts", alert_id)


def update_alert_status(alert_id: str, status: str) -> Optional[dict]:
    updates = {"status": status}
    if status == "acknowledged":
        updates["acknowledged_at"] = now_iso()
    return update_doc("alerts", alert_id, updates)


def get_alerts(user_id: str) -> List[dict]:
    return _newest_first(query_docs("alerts", "user_id", user_id))
