import { createSignal, onSettled } from 'solid-js';
import { createDpadNav } from '../lib/dpad';
import { initTizenTv, isTizenReturnKey } from '../lib/tizen';
import { mountYouTubePlayer, parseYouTubeUrl, type YouTubeControls } from '../lib/youtube';
import './YoutubeMusic.css';

export function YoutubeMusic() {
  let root: HTMLElement | undefined;
  let input: HTMLInputElement | undefined;
  let host: HTMLDivElement | undefined;
  let controls: YouTubeControls | undefined;
  const [ready, setReady] = createSignal(false);
  const [playlist, setPlaylist] = createSignal(false);
  const [status, setStatus] = createSignal('Enter a YouTube video or playlist link.');

  const closePlayer = () => {
    controls?.destroy();
    controls = undefined;
    setReady(false);
  };

  const back = () => {
    closePlayer();
    window.history.pushState({}, '', '/tv');
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  const load = () => {
    if (!host || !input) return;
    const source = parseYouTubeUrl(input.value);
    input.blur();
    if (!source) {
      setStatus('Enter a valid HTTPS YouTube video or playlist link.');
      return;
    }
    closePlayer();
    setPlaylist('playlistId' in source);
    controls = mountYouTubePlayer(host, source, (isReady, message) => {
      setReady(isReady);
      setStatus(message);
    });
  };

  onSettled(() => {
    initTizenTv();
    return closePlayer;
  });
  createDpadNav(() => root, { onReturn: back });

  return (
    <main class="youtube-player-page" ref={(el) => (root = el)}>
      <header class="youtube-player-header tv-header">
        <h1>YouTube player</h1>
        <button class="btn" onClick={back}>Back to TV</button>
      </header>
      <p class="muted">Choose your own embeddable video or playlist. Playback stays on this device.</p>
      <form class="youtube-player-form" noValidate onSubmit={(e) => { e.preventDefault(); load(); }}>
        <label for="youtube-url">YouTube link</label>
        <input
          id="youtube-url"
          ref={(el) => (input = el)}
          type="url"
          data-dpad=""
          placeholder="https://www.youtube.com/playlist?list=…"
          onClick={(e) => e.currentTarget.focus()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (isTizenReturnKey(e)) {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === 'Enter' || e.keyCode === 13) {
              e.preventDefault();
              load();
            }
          }}
        />
        <button class="btn" type="submit">Load</button>
      </form>
      <div class="youtube-player-actions">
        <button class="btn btn-tv" type="button" disabled={!ready()} onClick={() => controls?.play()}>Play</button>
        <button class="btn btn-tv" type="button" disabled={!ready()} onClick={() => controls?.pause()}>Pause</button>
        <button class="btn" type="button" disabled={!ready() || !playlist()} onClick={() => controls?.previous()}>Previous</button>
        <button class="btn" type="button" disabled={!ready() || !playlist()} onClick={() => controls?.next()}>Next</button>
      </div>
      <div role="status" aria-live="polite">{status()}</div>
      <div class="youtube-player-frame" ref={(el) => (host = el)} />
    </main>
  );
}
