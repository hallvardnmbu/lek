import { expect, test } from 'bun:test';
import { mountYouTubePlayer, parseYouTubeUrl, youtubeEmbedUrl } from '../web/src/lib/youtube';

test('accepts only YouTube video and playlist URLs', () => {
  expect(parseYouTubeUrl('https://www.youtube.com/watch?v=abcdefghijk')).toEqual({ videoId: 'abcdefghijk' });
  expect(parseYouTubeUrl('https://youtu.be/abcdefghijk')).toEqual({ videoId: 'abcdefghijk' });
  expect(parseYouTubeUrl('https://music.youtube.com/playlist?list=PL_demo')).toEqual({ playlistId: 'PL_demo' });
  expect(parseYouTubeUrl('https://www.youtube.com/watch?v=abcdefghijk&list=PL_demo')).toEqual({ playlistId: 'PL_demo' });
  for (const bad of [
    'https://youtube.com.evil.example/watch?v=abcdefghijk',
    'https://evil.example/?v=abcdefghijk',
    'javascript:alert(1)',
    'https://youtube.com/@channel',
    'https://youtube.com/watch?v=bad',
    'https://user@youtube.com/watch?v=abcdefghijk',
    'http://youtube.com/watch?v=abcdefghijk'
  ]) {
    expect(parseYouTubeUrl(bad)).toBeNull();
  }
});

test('official iframe preserves visible controls and never autoplays', () => {
  const url = new URL(youtubeEmbedUrl({ playlistId: 'PL_demo' }, 'https://party.example'));
  expect(url.origin).toBe('https://www.youtube.com');
  expect(url.pathname).toBe('/embed/videoseries');
  expect(url.searchParams.get('list')).toBe('PL_demo');
  expect(url.searchParams.get('origin')).toBe('https://party.example');
  expect(url.searchParams.get('enablejsapi')).toBe('1');
  expect(url.searchParams.get('controls')).toBe('1');
  expect(url.searchParams.get('autoplay')).toBe('0');
});

test('TV controller waits for SDK readiness, delegates explicit commands and stops on exit', async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const previous = new Map(['window', 'document', 'IntersectionObserver'].map((key) => [
    key, Object.getOwnPropertyDescriptor(globalThis, key)
  ]));
  const calls: string[] = [];
  const states: [boolean, string][] = [];
  let frameRemoved = false;
  let iframe: HTMLIFrameElement | undefined;
  const frame = {
    remove: () => { frameRemoved = true; }
  } as unknown as HTMLIFrameElement;
  const host = {
    replaceChildren: (el: HTMLIFrameElement) => { iframe = el; }
  } as unknown as HTMLElement;
  const player = {
    playVideo: () => calls.push('play'),
    pauseVideo: () => calls.push('pause'),
    nextVideo: () => calls.push('next'),
    previousVideo: () => calls.push('previous'),
    destroy: () => calls.push('destroy')
  };
  type Handler = (event: { target: typeof player; data: number }) => void;
  let events: Record<string, Handler> = {};
  const listeners = new Map<string, () => void>();
  const doc = {
    hidden: false,
    createElement: () => frame,
    addEventListener: (event: string, cb: () => void) => listeners.set(event, cb),
    removeEventListener: (event: string) => listeners.delete(event)
  };
  const win = {
    YT: {
      Player: class {
        constructor(el: HTMLIFrameElement, options: { events: Record<string, Handler> }) {
          expect(el).toBe(frame);
          events = options.events;
          return player;
        }
      }
    },
    location: { origin: 'https://party.example' },
    setTimeout,
    clearTimeout,
    addEventListener: (event: string, cb: () => void) => listeners.set(event, cb),
    removeEventListener: (event: string) => listeners.delete(event)
  };
  try {
    Object.defineProperty(globals, 'window', { configurable: true, value: win });
    Object.defineProperty(globals, 'document', { configurable: true, value: doc });
    Object.defineProperty(globals, 'IntersectionObserver', { configurable: true, value: undefined });
    const controls = mountYouTubePlayer(host, { playlistId: 'PL_demo' }, (ready, message) => {
      states.push([ready, message]);
    });
    expect(iframe).toBe(frame);
    controls.play();
    expect(calls).toEqual([]);
    await Promise.resolve();
    events.onReady({ target: player, data: 0 });
    expect(states.at(-1)?.[0]).toBe(true);
    expect(calls).toEqual([]);
    controls.play();
    controls.pause();
    controls.next();
    controls.previous();
    expect(calls).toEqual(['play', 'pause', 'next', 'previous']);
    events.onStateChange({ target: player, data: 1 });
    expect(states.at(-1)).toEqual([true, 'Playing']);
    doc.hidden = true;
    listeners.get('visibilitychange')?.();
    controls.play();
    expect(calls.at(-1)).toBe('pause');
    expect(calls.filter((call) => call === 'play')).toHaveLength(1);
    controls.destroy();
    controls.play();
    expect(calls.at(-1)).toBe('destroy');
    expect(frameRemoved).toBe(true);
    expect(listeners.size).toBe(0);
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globals, key, descriptor);
      else delete globals[key];
    }
  }
});
