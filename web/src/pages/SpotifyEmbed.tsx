import { createSignal, onSettled } from 'solid-js';
import { createDpadNav } from '../lib/dpad';
import { mountSpotifyEmbed, parseSpotifyMusicUri, type SpotifyEmbedStatus } from '../lib/spotifyEmbed';
import { initTizenTv, isTizenReturnKey } from '../lib/tizen';
import './spotifyEmbed.css';

const STATUS_LABEL: Record<SpotifyEmbedStatus | 'idle', string> = {
  idle: 'Enter a Spotify link to load the player.',
  loading: 'Loading Spotify…',
  ready: 'Ready. Select Play to begin.',
  playing: 'Playing',
  paused: 'Paused',
  buffering: 'Buffering…',
  error: 'Spotify could not initialise. Try loading again or use the official Spotify app.',
};

export function SpotifyEmbed() {
  const [link, setLink] = createSignal('');
  const [status, setStatus] = createSignal<SpotifyEmbedStatus | 'idle'>('idle');
  const [error, setError] = createSignal('');
  let container: HTMLElement | undefined;
  let playerRoot: HTMLDivElement | undefined;
  let player: ReturnType<typeof mountSpotifyEmbed> | undefined;

  const ready = () => ['ready', 'playing', 'paused', 'buffering'].includes(status());
  const stop = () => {
    try {
      player?.dispose();
    } finally {
      player = undefined;
      playerRoot?.replaceChildren();
    }
  };
  const back = () => {
    stop();
    window.location.assign('/tv');
  };

  const load = () => {
    if (!playerRoot) return;
    const uri = parseSpotifyMusicUri(link());
    if (!uri) {
      setError('Enter a Spotify playlist, album or track link.');
      return;
    }
    setError('');
    stop();
    const element = document.createElement('div');
    playerRoot.append(element);
    player = mountSpotifyEmbed(element, uri, setStatus);
  };

  const control = (action: 'play' | 'pause') => {
    try {
      player?.[action]();
      setError('');
    } catch {
      setError('Playback command failed. Try the controls in the Spotify player.');
    }
  };

  onSettled(() => {
    initTizenTv();
    return stop;
  });

  createDpadNav(() => container, { onReturn: back });

  return (
    <main class="music-demo" ref={(el) => (container = el)}>
      <h1>Spotify music</h1>
      <p>Personal listening demo. Playback is separate from Party games.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          load();
        }}
      >
        <label for="spotify-link">Spotify playlist, album or track link</label>
        <div class="music-demo-controls">
          <input
            id="spotify-link"
            type="text"
            data-dpad
            inputmode="url"
            autocomplete="off"
            spellcheck={false}
            value={link()}
            placeholder="Spotify URL or URI"
            onInput={(event) => setLink(event.currentTarget.value)}
            onClick={(event) => event.currentTarget.focus()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (isTizenReturnKey(event)) {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === 'Enter' || event.keyCode === 13) {
                event.preventDefault();
                event.currentTarget.blur();
                load();
              }
            }}
          />
          <button class="btn btn-lg" type="submit">Load</button>
        </div>
      </form>
      <div class="music-demo-controls">
        <button class="btn btn-tv" disabled={!ready()} onClick={() => control('play')}>Play</button>
        <button class="btn btn-tv" disabled={!ready()} onClick={() => control('pause')}>Pause</button>
        <button class="btn btn-tv" onClick={back}>Back to TV</button>
      </div>
      <p role="status" aria-live="polite">{error() || STATUS_LABEL[status()]}</p>
      <div class="music-demo-player" ref={(el) => (playerRoot = el)} />
      <p class="muted">
        Spotify may require its own sign-in, and some browsers only play previews. If the TV cannot
        stream, use the official Spotify app separately. Do not rely on this demo for public deployment.
      </p>
    </main>
  );
}
