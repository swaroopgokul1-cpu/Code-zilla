// frontend/src/utils/audioRecorder.js
// ---------------------------------------------------------------------------
// VaakSetu — tiny, dependency-free audio helper built on MediaRecorder +
// Web Audio. Lightweight on purpose (no npm packages needed).
//
// What it gives you:
//   isRecordingSupported()          -> true/false
//   createRecorder({ maxDurationMs, onTick, onStop, onError })
//        .start()   -> asks for the mic and starts recording
//        .stop()    -> Promise<{ blob, durationMs, mimeType } | null>
//        .cancel()  -> stops and throws the recording away
//        .isRecording()
//   playBlob(blob, { onEnd })        -> { audio, stop() }
//   convertToWav(blob, 16000)        -> Promise<Blob> (16 kHz mono 16-bit WAV)
//   createDemoToneWav(durationMs)    -> Blob (soft beep, used for demo quick-fill)
//   blobToDataUrl(blob) / dataUrlToBlob(dataUrl)
//   formatDuration(ms)               -> "0:03"
//
// Recordings are capped at 30 seconds by default (maxDurationMs).
// ---------------------------------------------------------------------------

export const DEFAULT_MAX_DURATION_MS = 30000;

// Browsers support different formats: Chrome/Edge/Firefox -> WebM (Opus),
// Safari/iPhone -> MP4 (AAC). We pick the first one the browser supports.
const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

export function isRecordingSupported() {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) &&
    typeof window.MediaRecorder !== 'undefined'
  );
}

export function pickMimeType() {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') return '';
  if (typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
  return MIME_CANDIDATES.find((type) => window.MediaRecorder.isTypeSupported(type)) || '';
}

function friendlyMicError(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone permission was blocked. Tap the lock icon in the address bar, allow the microphone, then try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone was found. Please connect a microphone and try again.';
  }
  if (name === 'NotReadableError') {
    return 'The microphone is being used by another app. Close that app and try again.';
  }
  return 'Could not start the microphone. Please try again.';
}

/**
 * Creates a one-clip-at-a-time recorder.
 * onStop fires once per finished recording (manual stop OR auto-stop at the time limit).
 */
export function createRecorder(options = {}) {
  const {
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
    onTick,
    onStop,
    onError,
  } = options;

  let stream = null;
  let mediaRecorder = null;
  let chunks = [];
  let startedAt = 0;
  let tickTimer = null;
  let maxTimer = null;
  let cancelled = false;
  let recording = false;
  let resultPromise = null;
  let resolveResult = null;

  function cleanup() {
    if (tickTimer) clearInterval(tickTimer);
    if (maxTimer) clearTimeout(maxTimer);
    tickTimer = null;
    maxTimer = null;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    recording = false;
  }

  async function start() {
    if (recording) return;

    if (!isRecordingSupported()) {
      const err = new Error('Recording is not supported in this browser. Please use Chrome, Edge or Safari.');
      if (onError) onError(err);
      throw err;
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (micErr) {
      const err = new Error(friendlyMicError(micErr));
      if (onError) onError(err);
      throw err;
    }

    const mimeType = pickMimeType();
    try {
      mediaRecorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 })
        : new MediaRecorder(stream);
    } catch (e) {
      // Some browsers reject the bitrate option — fall back to defaults.
      mediaRecorder = new MediaRecorder(stream);
    }

    chunks = [];
    cancelled = false;
    resultPromise = new Promise((resolve) => {
      resolveResult = resolve;
    });

    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };

    mediaRecorder.onstop = () => {
      const durationMs = Date.now() - startedAt;
      const type = mediaRecorder.mimeType || mimeType || 'audio/webm';
      cleanup();
      if (cancelled || chunks.length === 0) {
        resolveResult(null);
        return;
      }
      const blob = new Blob(chunks, { type });
      const result = { blob, durationMs, mimeType: type };
      if (onStop) onStop(result);
      resolveResult(result);
    };

    mediaRecorder.onerror = () => {
      cleanup();
      const err = new Error('Recording failed. Please try again.');
      if (onError) onError(err);
      resolveResult(null);
    };

    mediaRecorder.start(250); // collect data every 250 ms
    startedAt = Date.now();
    recording = true;

    if (onTick) onTick(0);
    tickTimer = setInterval(() => {
      if (onTick) onTick(Math.min(Date.now() - startedAt, maxDurationMs));
    }, 200);
    maxTimer = setTimeout(() => {
      stop();
    }, maxDurationMs);
  }

  function stop() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    } else {
      cleanup();
    }
    return resultPromise || Promise.resolve(null);
  }

  function cancel() {
    cancelled = true;
    return stop();
  }

  return {
    start,
    stop,
    cancel,
    isRecording: () => recording,
  };
}

/** Plays a Blob. Returns { audio, stop }. Only one call needed per playback. */
export function playBlob(blob, { onEnd } = {}) {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    URL.revokeObjectURL(url);
    if (onEnd) onEnd();
  };

  audio.onended = finish;
  audio.onerror = finish;
  audio.play().catch(finish);

  return {
    audio,
    stop: () => {
      audio.pause();
      finish();
    },
  };
}

/** Encodes mono Float32 samples into a 16-bit PCM WAV Blob. */
export function encodeWav(samples, sampleRate) {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Converts any recorded clip (WebM/MP4) into a clean 16 kHz mono WAV —
 * the format most speech-to-text APIs (including Gnani) prefer.
 */
export async function convertToWav(blob, targetSampleRate = 16000) {
  if (blob.type === 'audio/wav') return blob;

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AudioCtx || !OfflineCtx) throw new Error('Web Audio is not supported in this browser.');

  const arrayBuffer = await blob.arrayBuffer();
  const ctx = new AudioCtx();
  let decoded;
  try {
    decoded = await new Promise((resolve, reject) => {
      const maybePromise = ctx.decodeAudioData(arrayBuffer, resolve, reject);
      if (maybePromise && typeof maybePromise.then === 'function') maybePromise.then(resolve, reject);
    });
  } finally {
    if (typeof ctx.close === 'function') ctx.close();
  }

  // Mix all channels down to mono.
  const channels = decoded.numberOfChannels;
  const mono = new Float32Array(decoded.length);
  for (let ch = 0; ch < channels; ch += 1) {
    const data = decoded.getChannelData(ch);
    for (let i = 0; i < data.length; i += 1) mono[i] += data[i] / channels;
  }

  // Resample to the target rate.
  const outLength = Math.max(1, Math.ceil(decoded.duration * targetSampleRate));
  const offline = new OfflineCtx(1, outLength, targetSampleRate);
  const monoBuffer = offline.createBuffer(1, mono.length, decoded.sampleRate);
  monoBuffer.getChannelData(0).set(mono);
  const source = offline.createBufferSource();
  source.buffer = monoBuffer;
  source.connect(offline.destination);
  source.start(0);
  const rendered = await offline.startRendering();

  return encodeWav(rendered.getChannelData(0), targetSampleRate);
}

/** A short, soft beep as a WAV Blob — used only for "Demo Quick-Fill". */
export function createDemoToneWav(durationMs = 700, frequency = 440, sampleRate = 16000) {
  const length = Math.floor((durationMs / 1000) * sampleRate);
  const samples = new Float32Array(length);
  const fade = Math.floor(sampleRate * 0.05);
  for (let i = 0; i < length; i += 1) {
    let envelope = 1;
    if (i < fade) envelope = i / fade;
    else if (i > length - fade) envelope = (length - i) / fade;
    samples[i] = 0.15 * envelope * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
  }
  return encodeWav(samples, sampleRate);
}

/** Blob -> "data:audio/webm;base64,..." (so it can be saved in localStorage). */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** "data:...;base64,..." -> Blob */
export function dataUrlToBlob(dataUrl) {
  const [header, base64] = dataUrl.split(',');
  const mimeMatch = header.match(/data:([^;]+)/);
  const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** 3240 -> "0:03" */
export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}