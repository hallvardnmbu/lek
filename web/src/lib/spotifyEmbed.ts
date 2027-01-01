interface PlaybackUpdate {
  data?: { isPaused?: boolean; isBuffering?: boolean };
}

interface EmbedController {
  resume(): void;
  pause(): void;
  destroy(): void;
  addListener(event: 'ready' | 'playback_update', listener: (event: PlaybackUpdate) => void): void;
}

interface EmbedApi {
  createController(
    element: HTMLElement,
    options: { uri: string; width: string; height: number },
    callback: (controller: EmbedController) => void
  ): void;
}

export type SpotifyEmbedStatus = 'loading' | 'ready' | 'playing' | 'paused' | 'buffering' | 'error';

export function parseSpotifyMusicUri(value: string): string | null {
  const uri = value.trim();
  if (/^spotify:(playlist|album|track):[A-Za-z0-9]{22}$/.test(uri)) return uri;
  try {
    const url = new URL(uri);
    if (url.origin !== 'https://open.spotify.com' || url.username || url.password) return null;
    const match = url.pathname.match(/^\/(?:intl-[a-z]{2}\/)?(playlist|album|track)\/([A-Za-z0-9]{22})\/?$/);
    return match ? `spotify:${match[1]}:${match[2]}` : null;
  } catch {
    return null;
  }
}

let apiPromise: Promise<EmbedApi> | undefined;

function loadSpotifyApi(): Promise<EmbedApi> {
  if (apiPromise) return apiPromise;

  apiPromise = new Promise<EmbedApi>((resolve, reject) => {
    const browser = window as Window & { onSpotifyIframeApiReady?: (api: EmbedApi) => void };
    const script = document.createElement('script');
    const finish = () => {
      window.clearTimeout(timeout);
      delete browser.onSpotifyIframeApiReady;
      script.remove();
    };
    const fail = () => {
      finish();
      reject(new Error('Spotify Embed API unavailable.'));
    };
    const timeout = window.setTimeout(fail, 12000);
    browser.onSpotifyIframeApiReady = (api) => {
      finish();
      resolve(api);
    };
    script.src = 'https://open.spotify.com/embed/iframe-api/v1';
    script.async = true;
    script.onerror = fail;
    document.body.append(script);
  }).catch((error) => {
    apiPromise = undefined;
    throw error;
  });

  return apiPromise;
}

export function mountSpotifyEmbed(
  element: HTMLElement,
  uri: string,
  onStatus: (status: SpotifyEmbedStatus) => void,
  getApi: () => Promise<EmbedApi> = loadSpotifyApi
) {
  let controller: EmbedController | undefined;
  let disposed = false;
  let ready = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    ready = false;
    clearTimeout(timeout);
    try {
      controller?.destroy();
    } catch {
      controller = undefined;
      return;
    }
    controller = undefined;
  };

  const fail = () => {
    if (disposed) return;
    dispose();
    onStatus('error');
  };

  const timeout = setTimeout(fail, 20000);

  onStatus('loading');
  getApi().then((api) => {
    if (disposed) return;
    api.createController(element, { uri, width: '100%', height: 352 }, (embed) => {
      if (disposed) {
        embed.destroy();
        return;
      }
      controller = embed;
      embed.addListener('ready', () => {
        if (disposed) return;
        clearTimeout(timeout);
        ready = true;
        onStatus('ready');
      });
      embed.addListener('playback_update', (event) => {
        if (disposed || !ready || typeof event.data?.isPaused !== 'boolean') return;
        onStatus(event.data.isBuffering ? 'buffering' : event.data.isPaused ? 'paused' : 'playing');
      });
    });
  }).catch(fail);

  return {
    play() {
      if (ready) controller?.resume();
    },
    pause() {
      if (ready) controller?.pause();
    },
    dispose,
  };
}
