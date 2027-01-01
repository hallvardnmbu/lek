export type YouTubeSource = { videoId: string } | { playlistId: string };

export function parseYouTubeUrl(raw: string): YouTubeSource | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(url.hostname)) {
      return null;
    }
    const path = url.pathname.split('/').filter(Boolean);
    if (url.hostname !== 'youtu.be' && !['watch', 'playlist', 'shorts', 'live', 'embed'].includes(path[0])) {
      return null;
    }
    const playlistId = url.searchParams.get('list');
    if (playlistId && /^[A-Za-z0-9_-]{2,128}$/.test(playlistId)) return { playlistId };
    const videoId = url.hostname === 'youtu.be' ? path[0] :
      path[0] === 'watch' ? url.searchParams.get('v') :
      ['shorts', 'live', 'embed'].includes(path[0]) ? path[1] : null;
    return videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) ? { videoId } : null;
  } catch {
    return null;
  }
}

export function youtubeEmbedUrl(source: YouTubeSource, origin: string): string {
  const url = new URL('https://www.youtube.com/embed/' + ('videoId' in source ? source.videoId : 'videoseries'));
  if ('playlistId' in source) url.searchParams.set('list', source.playlistId);
  url.searchParams.set('enablejsapi', '1');
  url.searchParams.set('origin', origin);
  url.searchParams.set('autoplay', '0');
  url.searchParams.set('controls', '1');
  url.searchParams.set('playsinline', '1');
  return url.toString();
}

interface YouTubePlayer {
  playVideo(): void;
  pauseVideo(): void;
  nextVideo(): void;
  previousVideo(): void;
  destroy(): void;
}

interface YouTubeEvent {
  target: YouTubePlayer;
  data: number;
}

interface YouTubeApi {
  Player: new (iframe: HTMLIFrameElement, options: {
    events: {
      onReady: (event: YouTubeEvent) => void;
      onStateChange: (event: YouTubeEvent) => void;
      onError: (event: YouTubeEvent) => void;
      onAutoplayBlocked: () => void;
    };
  }) => YouTubePlayer;
}

interface YouTubeWindow extends Window {
  YT?: YouTubeApi;
  onYouTubeIframeAPIReady?: () => void;
}

let apiPromise: Promise<YouTubeApi> | undefined;

function loadYouTubeApi(): Promise<YouTubeApi> {
  const w = window as YouTubeWindow;
  if (w.YT?.Player) return Promise.resolve(w.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<YouTubeApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    const previous = w.onYouTubeIframeAPIReady;
    const done = (error?: Error) => {
      window.clearTimeout(timer);
      w.onYouTubeIframeAPIReady = previous;
      if (error || !w.YT?.Player) {
        script.remove();
        reject(error ?? new Error('YouTube player unavailable.'));
      } else {
        resolve(w.YT);
      }
    };
    const timer = window.setTimeout(() => done(new Error('YouTube API timed out.')), 12000);
    w.onYouTubeIframeAPIReady = () => {
      done();
      previous?.();
    };
    script.onerror = () => done(new Error('Could not load YouTube API.'));
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    apiPromise = undefined;
    throw error;
  });
  return apiPromise;
}

const STATE_TEXT: Record<number, string> = {
  [-1]: 'Ready',
  0: 'Ended',
  1: 'Playing',
  2: 'Paused',
  3: 'Buffering',
  5: 'Ready',
};

export interface YouTubeControls {
  play(): void;
  pause(): void;
  next(): void;
  previous(): void;
  destroy(): void;
}

export function mountYouTubePlayer(
  host: HTMLElement,
  source: YouTubeSource,
  report: (ready: boolean, message: string) => void,
): YouTubeControls {
  let player: YouTubePlayer | undefined;
  let ready = false;
  let disposed = false;
  let visible = true;
  const notify = (message: string) => { if (!disposed) report(ready, message); };
  const frame = document.createElement('iframe');
  frame.src = youtubeEmbedUrl(source, window.location.origin);
  frame.title = 'YouTube video player';
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  frame.allowFullscreen = true;
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  host.replaceChildren(frame);
  notify('Loading YouTube player…');

  const pause = () => { if (ready && !disposed) player?.pauseVideo(); };
  const canPlay = () => ready && !disposed && visible && !document.hidden;
  const onVisibility = () => { if (document.hidden) pause(); };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', pause);

  const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries) => {
    visible = entries[0]?.isIntersecting ?? false;
    if (!visible) pause();
  });
  observer?.observe(frame);

  const timer = window.setTimeout(() => notify('Player did not respond. Use its visible controls or try loading again.'), 20000);
  void loadYouTubeApi().then((api) => {
    if (disposed) return;
    player = new api.Player(frame, {
      events: {
        onReady(event) {
          if (disposed) return;
          player = event.target;
          ready = true;
          window.clearTimeout(timer);
          notify('Ready — press Play.');
        },
        onStateChange(event) {
          if (event.data === 1 && (!visible || document.hidden)) pause();
          notify(STATE_TEXT[event.data] ?? 'Ready');
        },
        onError(event) {
          window.clearTimeout(timer);
          notify('This video or playlist cannot be played in the embedded player (code ' + event.data + ').');
        },
        onAutoplayBlocked() {
          notify('Playback was blocked. Try the visible YouTube player controls.');
        },
      },
    });
  }).catch(() => {
    window.clearTimeout(timer);
    notify('YouTube API unavailable. Try the visible player or load another link.');
  });

  return {
    play: () => { if (canPlay()) player?.playVideo(); },
    pause,
    next: () => { if (canPlay()) player?.nextVideo(); },
    previous: () => { if (canPlay()) player?.previousVideo(); },
    destroy() {
      disposed = true;
      window.clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', pause);
      player?.destroy();
      frame.remove();
    },
  };
}
