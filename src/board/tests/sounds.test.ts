// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSoundEnabled, playBoardSound, saveSoundEnabled, setSoundEnabled, soundEnabled } from '../sounds';

const SOUND_BASE = 'https://lichess1.org/assets/sound/standard';

type FakeAudio = {
  src: string;
  preload: string;
  currentTime: number;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  load: ReturnType<typeof vi.fn>;
  removeAttribute: (name: string) => void;
  canPlayType: (type: string) => string;
};

let created: FakeAudio[] = [];

const createFakeAudio = (src: string): FakeAudio => {
  const audio: FakeAudio = {
    src,
    preload: '',
    currentTime: 0,
    play: vi.fn(() => Promise.resolve()),
    pause: vi.fn(),
    load: vi.fn(),
    removeAttribute: (name: string) => {
      if (name === 'src') audio.src = '';
    },
    canPlayType: () => 'audio/mpeg',
  };
  created.push(audio);
  return audio;
};

describe('board sounds', () => {
  beforeEach(() => {
    created = [];
    localStorage.clear();
    vi.stubGlobal(
      'Audio',
      vi.fn(function (src: string) {
        return createFakeAudio(src);
      }),
    );
    // Start each test from the muted state so module-level players are released.
    setSoundEnabled(false);
  });

  afterEach(() => {
    setSoundEnabled(false);
    vi.unstubAllGlobals();
  });

  it('does not create audio elements while sound is disabled', () => {
    playBoardSound('move');
    expect(created).toHaveLength(0);
  });

  it('preloads every sound when enabled', () => {
    setSoundEnabled(true);
    expect(created.map(audio => audio.src).sort()).toEqual(
      [
        `${SOUND_BASE}/Capture.mp3`,
        `${SOUND_BASE}/Error.mp3`,
        `${SOUND_BASE}/Move.mp3`,
        `${SOUND_BASE}/Victory.mp3`,
      ].sort(),
    );
    expect(created.every(audio => audio.preload === 'auto')).toBe(true);
  });

  it('releases audio elements when disabled and re-creates them when enabled again', () => {
    setSoundEnabled(true);
    const first = [...created];
    setSoundEnabled(false);

    expect(first.every(audio => audio.src === '')).toBe(true);
    expect(first.every(audio => audio.pause.mock.calls.length === 1)).toBe(true);
    expect(first.every(audio => audio.load.mock.calls.length === 1)).toBe(true);

    setSoundEnabled(true);
    expect(created).toHaveLength(8);
    expect(created.slice(4).some(audio => first.includes(audio))).toBe(false);
  });

  it('plays the matching sound when enabled', () => {
    setSoundEnabled(true);
    const move = created.find(audio => audio.src.endsWith('/Move.mp3'));
    expect(move).toBeDefined();
    if (!move) return;
    move.currentTime = 5;

    playBoardSound('move');

    expect(move.currentTime).toBe(0);
    expect(move.play).toHaveBeenCalledTimes(1);
  });

  it('persists the setting and applies it immediately', () => {
    saveSoundEnabled(false);

    expect(soundEnabled()).toBe(false);
    expect(localStorage.getItem('woodpecker.soundEnabled')).toBe('false');
    expect(created).toHaveLength(0);

    saveSoundEnabled(true);

    expect(soundEnabled()).toBe(true);
    expect(localStorage.getItem('woodpecker.soundEnabled')).toBe('true');
    expect(created).toHaveLength(4);
  });

  it('loads the persisted setting', () => {
    localStorage.setItem('woodpecker.soundEnabled', 'false');
    expect(loadSoundEnabled()).toBe(false);
    localStorage.setItem('woodpecker.soundEnabled', 'true');
    expect(loadSoundEnabled()).toBe(true);
  });
});
