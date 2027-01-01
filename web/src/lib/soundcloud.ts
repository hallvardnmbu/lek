export type SoundCloudState = 'ready' | 'playing' | 'paused' | 'error';

export interface SoundCloudWidget {
  bind(event: string, listener: () => void): void;
  unbind(event: string): void;
  play(): void;
  pause(): void;
}

export interface SoundCloudFactory {
  (frame: HTMLIFrameElement): SoundCloudWidget;
  Events: Record<'READY' | 'PLAY' | 'PAUSE' | 'FINISH' | 'ERROR', string>;
}

export function soundCloudEmbedUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || !['soundcloud.com', 'www.soundcloud.com'].includes(url.hostname) ||
        url.username || url.password || url.port) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    if (!(parts.length === 2 || (parts.length === 3 && parts[1] === 'sets'))) return null;
    if (parts.some((part) => !/^[a-zA-Z0-9_-]+$/.test(part))) return null;
    const track = 'https://soundcloud.com/' + parts.join('/');
    return 'https://w.soundcloud.com/player/?url=' + encodeURIComponent(track) + '&auto_play=false';
  } catch {
    return null;
  }
}

function getFactory(): SoundCloudFactory | undefined {
  return (window as Window & { SC?: { Widget?: SoundCloudFactory } }).SC?.Widget;
}

let loading: Promise<SoundCloudFactory> | undefined;

export function loadSoundCloudApi(): Promise<SoundCloudFactory> {
  const factory = getFactory();
  if (factory) return Promise.resolve(factory);
  if (!loading) {
    loading = new Promise<SoundCloudFactory>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://w.soundcloud.com/player/api.js';
      script.async = true;
      const fail = () => {
        clearTimeout(timer);
        script.remove();
        reject(new Error('SoundCloud API unavailable'));
      };
      const timer = window.setTimeout(fail, 15000);
      script.onerror = fail;
      script.onload = () => {
        clearTimeout(timer);
        const api = getFactory();
        if (api) resolve(api);
        else fail();
      };
      document.head.append(script);
    }).catch((error) => {
      loading = undefined;
      throw error;
    });
  }
  return loading;
}

export function connectSoundCloudWidget(
  factory: SoundCloudFactory,
  frame: HTMLIFrameElement,
  onState: (state: SoundCloudState) => void
) {
  const widget = factory(frame);
  const events = factory.Events;
  let active = true;
  let ready = false;
  const bind = (event: string, state: SoundCloudState) =>
    widget.bind(event, () => {
      if (!active) return;
      if (state === 'ready') ready = true;
      if (state === 'error') ready = false;
      if (!ready && state !== 'error') return;
      onState(state);
    });
  bind(events.READY, 'ready');
  bind(events.PLAY, 'playing');
  bind(events.PAUSE, 'paused');
  bind(events.FINISH, 'paused');
  bind(events.ERROR, 'error');
  return {
    play() { if (active && ready) widget.play(); },
    pause() { if (active && ready) widget.pause(); },
    dispose() {
      if (!active) return;
      active = false;
      if (ready) widget.pause();
      for (const event of [events.READY, events.PLAY, events.PAUSE, events.FINISH, events.ERROR]) {
        widget.unbind(event);
      }
    },
  };
}
