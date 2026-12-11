/** Call during the microphone tap, before permission or other async work. */
export function openVoiceAudioContext(): AudioContext | null {
  try {
    const Audio = window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    const audio = Audio ? new Audio() : null;
    if (audio) resumeVoiceAudioContext(audio);
    return audio;
  } catch {
    return null;
  }
}

export function resumeVoiceAudioContext(audio: AudioContext) {
  if (audio.state === "suspended") void audio.resume().catch(() => {});
}

export function closeVoiceAudioContext(audio: AudioContext | null | undefined) {
  if (audio && audio.state !== "closed") void audio.close().catch(() => {});
}

export function createVoiceAnalyser(audio: AudioContext): AnalyserNode {
  const analyser = audio.createAnalyser();
  analyser.fftSize = 1024;
  // Keep the graph running on WebKit without playing the microphone back.
  const mute = audio.createGain();
  mute.gain.value = 0;
  analyser.connect(mute).connect(audio.destination);
  return analyser;
}
