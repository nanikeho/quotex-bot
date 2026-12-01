import { PredictionType } from './quantexMath';

let audioCtx: AudioContext | null = null;
let lastSoundTime = 0;

/**
 * Replicates winsound.Beep from the Python script using Web Audio API:
 * - Avoids rapid double-beeping within 3 seconds (unless forced via manual test)
 * - Duration: 200ms if confidence < 75 else 500ms
 * - CALL: 1200 Hz (High pitch for Call)
 * - PUT: 500 Hz (Low pitch for Put)
 * - Other: 800 Hz for 100ms
 */
export function playSignalSound(
  soundType: PredictionType = 'CALL',
  confidence = 0,
  force = false
): boolean {
  const now = Date.now() / 1000;
  if (!force && now - lastSoundTime < 5) {
    return false;
  }
  lastSoundTime = now;

  try {
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return false;

    if (!audioCtx) {
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }

    const durationMs = soundType === 'NO TRADE' ? 100 : confidence >= 90 ? 350 : 200;
    const frequency = soundType === 'CALL' ? 1200 : soundType === 'PUT' ? 500 : 800;

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(frequency, audioCtx.currentTime);

    gain.gain.setValueAtTime(0.001, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + durationMs / 1000);

    osc.connect(gain);
    gain.connect(audioCtx.destination);

    osc.start(audioCtx.currentTime);
    osc.stop(audioCtx.currentTime + durationMs / 1000 + 0.02);
    return true;
  } catch {
    return false;
  }
}
