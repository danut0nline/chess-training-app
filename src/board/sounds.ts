export type BoardSound = 'move' | 'capture' | 'wrong' | 'success';

const SOUND_STORAGE_KEY = 'woodpecker.soundEnabled';

// Lichess' own sound files, served from its asset CDN.
const SOUND_BASE = 'https://lichess1.org/assets/sound/standard';

const SOUND_FILES: Record<BoardSound, string> = {
  move: 'Move.mp3',
  capture: 'Capture.mp3',
  wrong: 'Error.mp3',
  success: 'Victory.mp3',
};

let enabled = true;
const players = new Map<BoardSound, HTMLAudioElement>();

export const loadSoundEnabled = (): boolean => {
  try {
    const raw = localStorage.getItem(SOUND_STORAGE_KEY);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
  } catch {
    // Storage may be unavailable (private mode); fall back to the default.
  }
  return true;
};

export const saveSoundEnabled = (value: boolean): void => {
  enabled = value;
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, String(value));
  } catch {
    // Ignore storage errors; the choice still applies for this page.
  }
};

export const setSoundEnabled = (value: boolean): void => {
  enabled = value;
};

export const soundEnabled = (): boolean => enabled;

const player = (name: BoardSound): HTMLAudioElement | undefined => {
  if (typeof Audio === 'undefined') return undefined;
  let audio = players.get(name);
  if (!audio) {
    audio = new Audio(`${SOUND_BASE}/${SOUND_FILES[name]}`);
    audio.preload = 'auto';
    players.set(name, audio);
  }
  return audio;
};

// Preload so the first move does not lag behind the piece animation.
export const preloadBoardSounds = (): void => {
  for (const name of Object.keys(SOUND_FILES) as BoardSound[]) player(name);
};

export const playBoardSound = (name: BoardSound): void => {
  if (!enabled) return;
  try {
    const audio = player(name);
    // Also skips non-audio environments (e.g. jsdom), where play() would warn.
    if (!audio || !audio.canPlayType('audio/mpeg')) return;
    audio.currentTime = 0;
    const played = audio.play();
    if (played) void played.catch(() => undefined);
  } catch {
    // Audio is best-effort.
  }
};
