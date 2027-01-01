import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mountSpotifyEmbed, parseSpotifyMusicUri, type SpotifyEmbedStatus } from './spotifyEmbed';

const id = '0123456789012345678901';
const uri = `spotify:playlist:${id}`;
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

function fixture() {
  const calls: string[] = [];
  const listeners = new Map<string, (event: { data?: { isPaused?: boolean; isBuffering?: boolean } }) => void>();
  const controller = {
    resume: () => { calls.push('resume'); },
    pause: () => { calls.push('pause'); },
    destroy: () => { calls.push('destroy'); },
    addListener: (event: string, listener: (event: { data?: { isPaused?: boolean; isBuffering?: boolean } }) => void) => {
      listeners.set(event, listener);
    },
  };
  return { calls, listeners, controller };
}

test('only canonical Spotify music URLs and URIs are accepted', () => {
  assert.equal(parseSpotifyMusicUri(uri), uri);
  assert.equal(parseSpotifyMusicUri(`https://open.spotify.com/playlist/${id}?si=example`), uri);
  assert.equal(parseSpotifyMusicUri(`https://open.spotify.com/intl-no/album/${id}`), `spotify:album:${id}`);
  assert.equal(parseSpotifyMusicUri(`spotify:track:${id}`), `spotify:track:${id}`);
  for (const value of ['', `http://open.spotify.com/playlist/${id}`, `https://open.spotify.com.evil.test/playlist/${id}`,
    `https://evil.test/playlist/${id}`, `https://evil@open.spotify.com/playlist/${id}`, `spotify:episode:${id}`,
    'spotify:playlist:bad', '<iframe src="https://open.spotify.com">']) {
    assert.equal(parseSpotifyMusicUri(value), null);
  }
});

test('play and pause only act on a ready embed; updates report the provider state', async () => {
  const { calls, listeners, controller } = fixture();
  const states: SpotifyEmbedStatus[] = [];
  const api = {
    createController: (_element: HTMLElement, options: { uri: string }, callback: (embed: typeof controller) => void) => {
      assert.equal(options.uri, uri);
      callback(controller);
    },
  };
  const player = mountSpotifyEmbed({} as HTMLElement, uri, (state) => states.push(state), async () => api);
  player.play();
  player.pause();
  await flush();
  assert.deepEqual(calls, []);
  listeners.get('ready')?.({});
  player.play();
  listeners.get('playback_update')?.({ data: { isPaused: false, isBuffering: true } });
  listeners.get('playback_update')?.({ data: { isPaused: false } });
  player.pause();
  listeners.get('playback_update')?.({ data: { isPaused: true } });
  player.dispose();
  player.dispose();
  listeners.get('playback_update')?.({ data: { isPaused: false } });
  player.play();
  assert.deepEqual(calls, ['resume', 'pause', 'destroy']);
  assert.deepEqual(states, ['loading', 'ready', 'buffering', 'playing', 'paused']);
});

test('late controller after leaving the page is destroyed without enabling controls', async () => {
  const { calls, controller } = fixture();
  const states: SpotifyEmbedStatus[] = [];
  const pending: { complete?: (embed: typeof controller) => void } = {};
  const api = {
    createController: (_element: HTMLElement, _options: { uri: string }, callback: (embed: typeof controller) => void) => {
      pending.complete = callback;
    },
  };
  const player = mountSpotifyEmbed({} as HTMLElement, uri, (state) => states.push(state), async () => api);
  await flush();
  player.dispose();
  assert.ok(pending.complete);
  pending.complete(controller);
  player.play();
  assert.deepEqual(calls, ['destroy']);
  assert.deepEqual(states, ['loading']);
});

test('a failed provider load is reported and leaves controls inert', async () => {
  const states: SpotifyEmbedStatus[] = [];
  const player = mountSpotifyEmbed({} as HTMLElement, uri, (state) => states.push(state), async () => {
    throw new Error('unavailable');
  });
  await flush();
  player.play();
  player.dispose();
  assert.deepEqual(states, ['loading', 'error']);
});
