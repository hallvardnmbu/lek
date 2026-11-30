const SDK_URL = 'https://sdk.scdn.co/spotify-player.js';
const PLAYER_NAME = 'Party TV';

interface SpotifyWebPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  activateElement?(): Promise<void>;
  setVolume?(volume: number): Promise<void>;
  addListener(
    event: 'ready' | 'not_ready',
    cb: (payload: { device_id: string }) => void
  ): void;
  addListener(
    event: 'initialization_error' | 'authentication_error' | 'account_error' | 'playback_error',
    cb: (payload: { message: string }) => void
  ): void;
}

interface SpotifyNamespace {
  Player: new (options: {
    name: string;
    volume?: number;
    getOAuthToken: (cb: (token: string) => void) => void;
  }) => SpotifyWebPlayer;
}

declare global {
  interface Window {
    Spotify?: SpotifyNamespace;
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

let sdkPromise: Promise<SpotifyNamespace | null> | null = null;
let activePlayer: SpotifyWebPlayer | null = null;
let desiredVolume = 1;

async function fetchAccessToken(): Promise<string | null> {
  try {
    const res = await fetch('/api/spotify/token');
    if (!res.ok) return null;
    const data = (await res.json()) as { accessToken?: unknown };
    return typeof data.accessToken === 'string' && data.accessToken ? data.accessToken : null;
  } catch {
    return null;
  }
}

function loadSpotifySdk(): Promise<SpotifyNamespace | null> {
  if (window.Spotify) return Promise.resolve(window.Spotify);
  if (sdkPromise) return sdkPromise;

  sdkPromise = new Promise((resolve) => {
    const prevReady = window.onSpotifyWebPlaybackSDKReady;
    window.onSpotifyWebPlaybackSDKReady = () => {
      prevReady?.();
      resolve(window.Spotify ?? null);
    };

    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => {
      sdkPromise = null;
      resolve(null);
    };
    document.head.appendChild(script);
  });

  return sdkPromise;
}

function reportDevice(method: 'POST' | 'DELETE', deviceId: string): void {
  void fetch('/api/spotify/device', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId }),
  }).catch(() => {});
}

export function activateSpotifyPlayer(): void {
  void activePlayer?.activateElement?.();
}

export function setSpotifyPlayerVolume(volumePercent: number): void {
  desiredVolume = Math.max(0, Math.min(1, volumePercent / 100));
  void activePlayer?.setVolume?.(desiredVolume).catch(() => {});
}

export function initSpotifyPlayer(): () => void {
  let disposed = false;
  let player: SpotifyWebPlayer | null = null;
  let currentDeviceId: string | null = null;

  const unlock = () => {
    void player?.activateElement?.();
  };

  window.addEventListener('keydown', unlock);
  window.addEventListener('pointerdown', unlock);

  void (async () => {
    const initialToken = await fetchAccessToken();
    if (disposed || !initialToken) return;

    const spotifySdk = await loadSpotifySdk();
    if (disposed || !spotifySdk) return;

    let cachedToken: string | null = initialToken;
    player = new spotifySdk.Player({
      name: PLAYER_NAME,
      volume: desiredVolume,
      getOAuthToken: (cb) => {
        if (cachedToken) {
          const token = cachedToken;
          cachedToken = null;
          cb(token);
          return;
        }
        void fetchAccessToken().then((token) => {
          if (token) cb(token);
        });
      },
    });
    activePlayer = player;

    player.addListener('ready', ({ device_id }) => {
      if (disposed) return;
      currentDeviceId = device_id;
      reportDevice('POST', device_id);
    });

    player.addListener('not_ready', ({ device_id }) => {
      if (currentDeviceId === device_id) {
        currentDeviceId = null;
      }
      reportDevice('DELETE', device_id);
    });

    void player.activateElement?.();
    void player.connect();
  })();

  return () => {
    disposed = true;
    window.removeEventListener('keydown', unlock);
    window.removeEventListener('pointerdown', unlock);
    if (currentDeviceId) {
      reportDevice('DELETE', currentDeviceId);
      currentDeviceId = null;
    }
    if (activePlayer === player) {
      activePlayer = null;
    }
    player?.disconnect();
    player = null;
  };
}
