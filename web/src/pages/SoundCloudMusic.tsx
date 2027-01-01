import { createSignal, onSettled } from 'solid-js';
import { createDpadNav } from '../lib/dpad';
import { initTizenTv, isTizenReturnKey } from '../lib/tizen';
import { connectSoundCloudWidget, loadSoundCloudApi, soundCloudEmbedUrl } from '../lib/soundcloud';
import './SoundCloudMusic.css';

export function SoundCloudMusic() {
  const [url, setUrl] = createSignal('');
  const [status, setStatus] = createSignal('Enter your own public SoundCloud track or playlist link.');
  const [ready, setReady] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  let container: HTMLElement | undefined;
  let playerHost: HTMLDivElement | undefined;
  let player: ReturnType<typeof connectSoundCloudWidget> | undefined;
  let timer: number | undefined;
  let generation = 0;

  const stop = () => {
    generation++;
    window.clearTimeout(timer);
    try {
      player?.dispose();
    } catch {
      setStatus('SoundCloud did not respond.');
    } finally {
      player = undefined;
      playerHost?.replaceChildren();
    }
    setReady(false);
    setLoading(false);
  };

  const back = () => {
    stop();
    window.location.assign('/tv');
  };

  createDpadNav(() => container, { onReturn: back });
  onSettled(() => {
    initTizenTv();
    const stopHiddenPlayer = () => {
      if ((player || loading()) && document.hidden) {
        stop();
        setStatus('Player stopped while hidden. Load the link again to listen.');
      }
    };
    document.addEventListener('visibilitychange', stopHiddenPlayer);
    return () => {
      document.removeEventListener('visibilitychange', stopHiddenPlayer);
      stop();
    };
  });

  const load = async () => {
    const src = soundCloudEmbedUrl(url());
    if (!src) {
      setStatus('Use a full HTTPS soundcloud.com track or playlist link (not a shortened or private link).');
      return;
    }
    stop();
    const current = generation;
    setStatus('Loading SoundCloud…');
    setLoading(true);
    try {
      const factory = await loadSoundCloudApi();
      if (current !== generation || !playerHost) return;
      const frame = document.createElement('iframe');
      frame.title = 'SoundCloud player';
      frame.allow = 'autoplay';
      frame.src = src;
      playerHost.append(frame);
      timer = window.setTimeout(() => {
        if (current !== generation) return;
        stop();
        setStatus('SoundCloud did not respond. Try another link or an ordinary browser.');
      }, 15000);
      player = connectSoundCloudWidget(factory, frame, (state) => {
        if (current !== generation) return;
        window.clearTimeout(timer);
        setLoading(false);
        if (state === 'error') {
          setReady(false);
          setStatus('SoundCloud could not play this item. It may be unavailable or restricted.');
          return;
        }
        setReady(true);
        setStatus(state === 'playing' ? 'Playing' : state === 'paused' ? 'Paused' : 'Ready. Press Play.');
      });
    } catch {
      if (current !== generation) return;
      stop();
      setStatus('Could not load the SoundCloud player. Try again or use an ordinary browser.');
    }
  };

  return (
    <main class="soundcloud-music" ref={(el) => (container = el)}>
      <h1>Personal music · SoundCloud</h1>
      <p class="muted">Standalone player experiment. Use only music you are authorized to play; not part of a game.</p>
      <form noValidate onSubmit={(event) => {
        event.preventDefault();
        event.currentTarget.querySelector('input')?.blur();
        void load();
      }}>
        <label for="soundcloud-url">Track or playlist link</label>
        <div class="soundcloud-music-row">
          <input
            id="soundcloud-url"
            data-dpad="true"
            type="url"
            placeholder="https://soundcloud.com/…"
            value={url()}
            onInput={(event) => setUrl(event.currentTarget.value)}
            onClick={(event) => event.currentTarget.focus()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (isTizenReturnKey(event)) {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
          <button class="btn btn-lg" type="submit" disabled={loading()}>Load</button>
        </div>
      </form>
      <div ref={(el) => (playerHost = el)} class="soundcloud-music-widget" />
      <p role="status" aria-live="polite">{status()}</p>
      <div class="soundcloud-music-row">
        <button class="btn btn-lg" disabled={!ready()} onClick={() => {
          setStatus('Play requested. If playback is blocked, try the visible player.');
          player?.play();
        }}>Play</button>
        <button class="btn btn-lg" disabled={!ready()} onClick={() => {
          player?.pause();
        }}>Pause</button>
        <button class="btn btn-lg" onClick={back}>Back to TV</button>
      </div>
      <p class="muted">Playback depends on SoundCloud access, the selected item and your TV browser.</p>
    </main>
  );
}
