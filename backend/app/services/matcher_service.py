"""
VaakSetu - matcher_service.py
=============================
Personal acoustic matching: compares how the user says something *now* with
recordings of their enrolled phrases. This works even when STT fails on
dysarthric speech, because it compares the user's voice to their own voice.

Public functions
----------------
extract_embedding(audio_bytes) -> list[float]
    Returns [] if the audio cannot be decoded (never raises on bad audio).

find_top_matches(query_embedding, stored_phrases_with_embeddings, top_k=5)
    -> [{"phrase_id": str, "text": str, "score": float, "is_urgent": bool}]

stored_phrases_with_embeddings format (each item):
    {"phrase_id": "p1", "text": "मुझे पानी चाहिए", "is_urgent": False,
     "embedding": [...]}                 # one recording
  or
    {"phrase_id": "p1", "text": "...", "embeddings": [[...], [...]]}  # several

Backends (choose with MATCHER_BACKEND in .env)
----------------------------------------------
"mfcc"     (default) - librosa MFCC features. Fast, small, no GPU needed.
"wav2vec2"           - Hugging Face wav2vec2 embeddings on CUDA if available,
                       else CPU. Falls back to MFCC automatically on any error.

IMPORTANT: embeddings from different backends have different lengths and
cannot be compared. Enrol and match with the same backend. Mismatched stored
embeddings are skipped (with a warning), never crash.

Self-test (run from the `backend` folder):
    python -m app.services.matcher_service
    python -m app.services.matcher_service query.wav phrase1.wav phrase2.wav
"""

from __future__ import annotations

import io
import logging
import os
import shutil
import subprocess
import tempfile
import threading
from typing import Any, Optional

import numpy as np

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:  # pragma: no cover
    pass

logger = logging.getLogger("vaaksetu.matcher")

TARGET_SR = 16000
MATCHER_BACKEND = os.getenv("MATCHER_BACKEND", "mfcc").strip().lower()
WAV2VEC2_MODEL = os.getenv("WAV2VEC2_MODEL", "facebook/wav2vec2-base")
WAV2VEC2_LAYER = int(os.getenv("WAV2VEC2_LAYER", "8"))  # middle layers carry phonetic info

N_MFCC = 13           # coefficient 0 (loudness) is dropped -> 12 used
TRAJECTORY_FRAMES = 24  # every utterance is time-normalised to this many frames
MIN_SAMPLES = int(0.15 * TARGET_SR)  # shorter than 150 ms = not useful speech


# --------------------------------------------------------------------------
# Audio decoding: tries several decoders so WAV / WebM / OGG / MP3 all work
# --------------------------------------------------------------------------
def _to_mono_float(y: np.ndarray) -> np.ndarray:
    y = np.asarray(y, dtype=np.float32)
    if y.ndim == 2:
        # soundfile gives (samples, channels); torchaudio gives (channels, samples)
        axis = 1 if y.shape[0] > y.shape[1] else 0
        y = y.mean(axis=axis)
    return y.reshape(-1)


def _resample(y: np.ndarray, sr: int) -> np.ndarray:
    if sr == TARGET_SR:
        return y
    import librosa

    return librosa.resample(y, orig_sr=sr, target_sr=TARGET_SR)


def _decode_with_soundfile(audio_bytes: bytes) -> Optional[np.ndarray]:
    try:
        import soundfile as sf

        y, sr = sf.read(io.BytesIO(audio_bytes), dtype="float32", always_2d=False)
        return _resample(_to_mono_float(y), int(sr))
    except Exception as exc:  # noqa: BLE001
        logger.debug("soundfile could not decode: %s", exc)
        return None


def _decode_with_ffmpeg(audio_bytes: bytes) -> Optional[np.ndarray]:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return None
    tmp_path = None
    try:
        # Write to a temp file: WebM from browsers often needs seeking.
        with tempfile.NamedTemporaryFile(delete=False, suffix=".bin") as tmp:
            tmp.write(audio_bytes)
            tmp_path = tmp.name
        proc = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", tmp_path,
             "-f", "f32le", "-ac", "1", "-ar", str(TARGET_SR), "pipe:1"],
            capture_output=True,
            timeout=30,
            check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            logger.debug("ffmpeg failed: %s", proc.stderr.decode(errors="ignore")[:200])
            return None
        return np.frombuffer(proc.stdout, dtype=np.float32).copy()
    except Exception as exc:  # noqa: BLE001
        logger.debug("ffmpeg decode error: %s", exc)
        return None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def _decode_with_librosa(audio_bytes: bytes) -> Optional[np.ndarray]:
    tmp_path = None
    try:
        import librosa

        with tempfile.NamedTemporaryFile(delete=False, suffix=".audio") as tmp:
            tmp.write(audio_bytes)
            tmp_path = tmp.name
        y, _ = librosa.load(tmp_path, sr=TARGET_SR, mono=True)
        return y.astype(np.float32)
    except Exception as exc:  # noqa: BLE001
        logger.debug("librosa could not decode: %s", exc)
        return None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def _decode_with_torchaudio(audio_bytes: bytes) -> Optional[np.ndarray]:
    try:
        import torchaudio

        waveform, sr = torchaudio.load(io.BytesIO(audio_bytes))
        return _resample(_to_mono_float(waveform.numpy()), int(sr))
    except Exception as exc:  # noqa: BLE001
        logger.debug("torchaudio could not decode: %s", exc)
        return None


def load_audio(audio_bytes: bytes) -> Optional[np.ndarray]:
    """Decode any audio bytes to mono float32 at 16 kHz. Returns None on failure."""
    if not audio_bytes:
        return None
    for decoder in (_decode_with_soundfile, _decode_with_ffmpeg,
                    _decode_with_librosa, _decode_with_torchaudio):
        y = decoder(audio_bytes)
        if y is not None and y.size > 0 and np.isfinite(y).all():
            return y
    logger.error(
        "Could not decode audio (%d bytes). For WebM install ffmpeg: "
        "winget install Gyan.FFmpeg", len(audio_bytes)
    )
    return None


def _preprocess(y: np.ndarray) -> Optional[np.ndarray]:
    """Trim silence and normalise volume."""
    import librosa

    y = y - float(np.mean(y))  # remove DC offset
    trimmed, _ = librosa.effects.trim(y, top_db=30)
    if trimmed.size >= MIN_SAMPLES:
        y = trimmed
    if y.size < MIN_SAMPLES:
        y = np.pad(y, (0, MIN_SAMPLES - y.size))
    peak = float(np.max(np.abs(y)))
    if peak < 1e-5:
        return None  # pure silence
    return (y / peak).astype(np.float32)


# --------------------------------------------------------------------------
# MFCC embedding (default, fast)
# --------------------------------------------------------------------------
def _time_normalise(features: np.ndarray, n_frames: int) -> np.ndarray:
    """Stretch/squash (coeffs, T) to (coeffs, n_frames) by linear interpolation.

    This makes slow and fast versions of the same phrase comparable, which
    matters a lot for dysarthric speech where speaking rate varies.
    """
    n_coeffs, t = features.shape
    if t == 1:
        return np.repeat(features, n_frames, axis=1)
    old_x = np.linspace(0.0, 1.0, t)
    new_x = np.linspace(0.0, 1.0, n_frames)
    return np.stack([np.interp(new_x, old_x, features[i]) for i in range(n_coeffs)])


def _mfcc_embedding(y: np.ndarray) -> np.ndarray:
    import librosa

    mfcc = librosa.feature.mfcc(
        y=y, sr=TARGET_SR, n_mfcc=N_MFCC, n_fft=512, hop_length=160, win_length=400
    )[1:]  # drop c0 (overall loudness)
    mfcc = mfcc - mfcc.mean(axis=1, keepdims=True)  # cepstral mean normalisation (mic/room)

    trajectory = _time_normalise(mfcc, TRAJECTORY_FRAMES).reshape(-1)  # 12 * 24 = 288
    spread = mfcc.std(axis=1)                                            # 12
    if mfcc.shape[1] >= 9:
        delta_spread = librosa.feature.delta(mfcc, width=9).std(axis=1)  # 12
    else:
        delta_spread = np.zeros(mfcc.shape[0], dtype=np.float32)

    vec = np.concatenate([trajectory, spread, delta_spread]).astype(np.float32)  # 312 dims
    norm = float(np.linalg.norm(vec))
    return vec / norm if norm > 0 else vec


# --------------------------------------------------------------------------
# wav2vec2 embedding (optional, uses GPU if available)
# --------------------------------------------------------------------------
_w2v_lock = threading.Lock()
_w2v_state: dict[str, Any] = {"model": None, "extractor": None, "device": None, "failed": False}


def _load_wav2vec2() -> bool:
    if _w2v_state["model"] is not None:
        return True
    if _w2v_state["failed"]:
        return False
    with _w2v_lock:
        if _w2v_state["model"] is not None:
            return True
        try:
            import torch
            from transformers import AutoFeatureExtractor, AutoModel

            device = "cuda" if torch.cuda.is_available() else "cpu"
            logger.info("Loading %s on %s (first time downloads the model)...",
                        WAV2VEC2_MODEL, device)
            extractor = AutoFeatureExtractor.from_pretrained(WAV2VEC2_MODEL)
            model = AutoModel.from_pretrained(WAV2VEC2_MODEL)
            model.eval()
            try:
                model.to(device)
                # Smoke test: catches GPUs the installed torch build doesn't support.
                with torch.no_grad():
                    model(torch.zeros(1, TARGET_SR, device=device))
            except Exception as exc:  # noqa: BLE001
                logger.warning("CUDA failed (%s) - using CPU for wav2vec2", exc)
                device = "cpu"
                model.to(device)
            _w2v_state.update(model=model, extractor=extractor, device=device)
            return True
        except Exception as exc:  # noqa: BLE001
            logger.warning("wav2vec2 unavailable (%s) - falling back to MFCC", exc)
            _w2v_state["failed"] = True
            return False


def _wav2vec2_embedding(y: np.ndarray) -> Optional[np.ndarray]:
    if not _load_wav2vec2():
        return None
    try:
        import torch

        extractor = _w2v_state["extractor"]
        model = _w2v_state["model"]
        device = _w2v_state["device"]
        inputs = extractor(y, sampling_rate=TARGET_SR, return_tensors="pt")
        values = inputs["input_values"].to(device)
        with torch.no_grad():
            out = model(values, output_hidden_states=True)
        hidden_states = out.hidden_states
        layer = max(0, min(WAV2VEC2_LAYER, len(hidden_states) - 1))
        vec = hidden_states[layer][0].mean(dim=0).float().cpu().numpy()
        norm = float(np.linalg.norm(vec))
        return (vec / norm if norm > 0 else vec).astype(np.float32)
    except Exception as exc:  # noqa: BLE001
        logger.warning("wav2vec2 embedding failed (%s) - using MFCC", exc)
        return None


# --------------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------------
def get_backend_info() -> dict[str, Any]:
    """Handy for a /health endpoint or debugging."""
    info: dict[str, Any] = {"backend": MATCHER_BACKEND, "ffmpeg": bool(shutil.which("ffmpeg"))}
    try:
        import torch

        info["torch"] = torch.__version__
        info["cuda_available"] = bool(torch.cuda.is_available())
        if torch.cuda.is_available():
            info["gpu"] = torch.cuda.get_device_name(0)
    except ImportError:
        info["torch"] = None
        info["cuda_available"] = False
    return info


def extract_embedding(audio_bytes: bytes) -> list[float]:
    """
    Turn an audio clip into a fixed-length vector.
    Returns [] if the audio is empty, silent or undecodable (logs the reason).
    """
    try:
        y = load_audio(audio_bytes)
        if y is None:
            return []
        y = _preprocess(y)
        if y is None:
            logger.warning("Audio is silent - no embedding produced")
            return []

        vec: Optional[np.ndarray] = None
        if MATCHER_BACKEND == "wav2vec2":
            vec = _wav2vec2_embedding(y)
        if vec is None:
            vec = _mfcc_embedding(y)
        return [round(float(v), 6) for v in vec]
    except Exception as exc:  # noqa: BLE001 - this function must never crash the API
        logger.exception("extract_embedding failed: %s", exc)
        return []


def _cosine(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    if na == 0 or nb == 0:
        return -1.0
    return float(np.dot(a, b) / (na * nb))


def find_top_matches(
    query_embedding: list[float],
    stored_phrases_with_embeddings: list[dict[str, Any]],
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """
    Rank enrolled phrases by cosine similarity to the query.
    score is in [0, 1] (1 = identical). If a phrase has several recordings,
    its best-matching recording is used.
    """
    if not query_embedding or not stored_phrases_with_embeddings:
        return []
    query = np.asarray(query_embedding, dtype=np.float32)
    if query.ndim != 1 or float(np.linalg.norm(query)) == 0:
        return []

    results: list[dict[str, Any]] = []
    skipped = 0
    for item in stored_phrases_with_embeddings:
        if not isinstance(item, dict):
            continue
        candidates = item.get("embeddings")
        if not candidates:
            single = item.get("embedding")
            candidates = [single] if single else []

        best: Optional[float] = None
        for emb in candidates:
            try:
                vec = np.asarray(emb, dtype=np.float32)
            except (TypeError, ValueError):
                continue
            if vec.shape != query.shape:
                skipped += 1
                continue
            sim = _cosine(query, vec)
            if best is None or sim > best:
                best = sim

        if best is None:
            continue
        results.append({
            "phrase_id": str(item.get("phrase_id", item.get("id", ""))),
            "text": str(item.get("text", "")),
            "score": round((best + 1.0) / 2.0, 4),  # map [-1, 1] -> [0, 1]
            "is_urgent": bool(item.get("is_urgent", False)),
        })

    if skipped:
        logger.warning(
            "Skipped %d stored embeddings with a different size than the query "
            "(enrolled with another MATCHER_BACKEND? re-enrol those phrases).", skipped
        )

    results.sort(key=lambda r: r["score"], reverse=True)
    return results[: max(1, int(top_k))]


# --------------------------------------------------------------------------
# Self-test
# --------------------------------------------------------------------------
if __name__ == "__main__":
    import json
    import sys
    import wave

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    print("Backend info:", json.dumps(get_backend_info()))

    def _wav_bytes(signal: np.ndarray) -> bytes:
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(TARGET_SR)
            w.writeframes((np.clip(signal, -1, 1) * 32767).astype("<i2").tobytes())
        return buf.getvalue()

    if len(sys.argv) >= 3:
        paths = sys.argv[1:]
        clips = {}
        for p in paths:
            with open(p, "rb") as f:
                clips[p] = f.read()
        query_path, *phrase_paths = paths
    else:
        # Synthetic test: two rising "sweeps" should match better than a falling one.
        t = np.linspace(0, 1.0, TARGET_SR, endpoint=False)
        rng = np.random.default_rng(0)
        rising = np.sin(2 * np.pi * (200 + 300 * t) * t)
        rising_slow = np.sin(2 * np.pi * (200 + 300 * t) * t * 0.97) + 0.02 * rng.standard_normal(t.size)
        falling = np.sin(2 * np.pi * (700 - 300 * t) * t)
        clips = {
            "query (rising)": _wav_bytes(0.5 * rising),
            "same pattern (rising, slightly different)": _wav_bytes(0.5 * rising_slow),
            "different pattern (falling)": _wav_bytes(0.5 * falling),
        }
        query_path, *phrase_paths = list(clips)

    query_emb = extract_embedding(clips[query_path])
    print(f"Query embedding length: {len(query_emb)}")
    stored = [
        {"phrase_id": f"p{i}", "text": name, "is_urgent": False,
         "embedding": extract_embedding(clips[name])}
        for i, name in enumerate(phrase_paths, start=1)
    ]
    for match in find_top_matches(query_emb, stored, top_k=5):
        print(json.dumps(match, ensure_ascii=False))
