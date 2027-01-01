import { chmod, mkdir, writeFile } from 'fs/promises';
import { dirname, resolve } from 'path';

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API_URL = 'https://api.spotify.com/v1';
const PLAYER_SCOPES =
  'streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state';
const AUTH_CACHE_PATH = resolve(import.meta.dir, './data/spotify-auth.json');
const PLAYLIST_PAGE_LIMIT = 100;
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const DEFAULT_TOKEN_TTL_MS = 3_600_000;

export interface SpotifyTrack {
  id: string;
  title: string;
  artists: string[];
}

export interface SpotifyPlayerTransport {
  play(): void | Promise<void>;
  pause(): void | Promise<void>;
  skip(): void | Promise<void>;
  queue(trackIdOrUri: string): void | Promise<void>;
  setVolume?(volumePercent: number): void | Promise<void>;
  transfer?(deviceId: string, play?: boolean): void | Promise<void>;
  clearDevice?(deviceId?: string): void;
}

export interface SpotifyPlaybackService {
  readonly isPlaying: boolean;
  readonly isInterrupted: boolean;
  readonly volume: number;
  play(): Promise<void>;
  pause(): Promise<void>;
  togglePlay(): Promise<boolean>;
  skip(): Promise<void>;
  setVolume(volumePercent: number): Promise<number>;
  interrupt(trackIdOrUri: string): Promise<void>;
  resume(): Promise<void>;
  transfer(deviceId: string): Promise<void>;
  clearDevice(deviceId?: string): void;
}

interface SpotifyApiTrack {
  id: string;
  type: string;
  name: string;
  artists: Array<{ name: string }>;
}

interface SpotifyPlaylistPage {
  total: number;
  items: Array<{ track: SpotifyApiTrack | null } | null>;
}

interface TokenGrantResult {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
}

export function toSpotifyTrackUri(trackIdOrUri: string): string {
  return trackIdOrUri.startsWith('spotify:track:')
    ? trackIdOrUri
    : `spotify:track:${trackIdOrUri}`;
}

export function resolveSpotifyCallbackUri(_req: Request, url: URL): string {
  if (url.hostname === 'party.apati.no') {
    return 'https://party.apati.no/callback';
  }
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
    const port = url.port || '3000';
    return `http://127.0.0.1:${port}/callback`;
  }
  const proto = url.protocol.replace(':', '');
  return `${proto}://${url.host}/callback`;
}

export class SpotifyClient implements SpotifyPlayerTransport {
  private token: string | null = null;
  private tokenExpiresAt = 0;
  private userToken: string | null = null;
  private userTokenExpiresAt = 0;
  private refreshToken: string | null;
  private loadedCachedAuth = false;
  private deviceId: string | null = null;

  constructor(
    private readonly clientId: string | undefined = process.env.SPOTIFY_CLIENT_ID,
    private readonly clientSecret: string | undefined = process.env.SPOTIFY_CLIENT_SECRET,
    initialRefreshToken: string | undefined = process.env.SPOTIFY_REFRESH_TOKEN,
    private readonly authCachePath: string | null = AUTH_CACHE_PATH
  ) {
    this.refreshToken = initialRefreshToken ?? null;
  }

  get configured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  get activeDeviceId(): string | null {
    return this.deviceId;
  }

  clearDevice(deviceId?: string): void {
    if (!deviceId || this.deviceId === deviceId) {
      this.deviceId = null;
    }
  }

  async getUserAccessToken(): Promise<string | null> {
    if (!this.configured) return null;
    if (this.userToken && Date.now() < this.userTokenExpiresAt) return this.userToken;
    if (!this.refreshToken && !this.loadedCachedAuth) {
      this.loadedCachedAuth = true;
      this.refreshToken = await this.loadRefreshToken();
    }
    if (!this.refreshToken) return null;
    try {
      return await this.refreshUserToken();
    } catch {
      return null;
    }
  }

  getAuthorizeUrl(redirectUri: string, state?: string): string {
    if (!this.clientId) {
      throw new Error('SPOTIFY_CLIENT_ID is not configured');
    }
    const params = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: PLAYER_SCOPES,
    });
    if (state) params.set('state', state);
    return `${AUTHORIZE_URL}?${params.toString()}`;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<void> {
    if (!this.configured) {
      throw new Error('Spotify client credentials missing (set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET)');
    }
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    const grant = await this.requestToken(body.toString());
    this.userToken = grant.accessToken;
    this.userTokenExpiresAt = grant.expiresAt;
    if (grant.refreshToken) {
      this.refreshToken = grant.refreshToken;
      await this.saveRefreshToken(grant.refreshToken);
    }
  }

  async getPlaylistTracks(playlistId: string): Promise<SpotifyTrack[]> {
    if (!this.configured) {
      throw new Error('Spotify client credentials missing (set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET)');
    }
    const tracks: SpotifyTrack[] = [];
    const seen = new Set<string>();
    let offset = 0;
    let total = Number.POSITIVE_INFINITY;
    do {
      const res = await this.authedFetch(
        `${API_URL}/playlists/${playlistId}/tracks?limit=${PLAYLIST_PAGE_LIMIT}&offset=${offset}`
      );
      if (!res.ok) throw new Error(`Spotify playlist request failed (${res.status})`);
      const page = (await res.json()) as SpotifyPlaylistPage;
      total = page.total;
      for (const item of page.items) {
        const track = item?.track;
        if (!track?.id || track.type !== 'track' || seen.has(track.id)) continue;
        seen.add(track.id);
        tracks.push({ id: track.id, title: track.name, artists: track.artists.map((artist) => artist.name) });
      }
      offset += PLAYLIST_PAGE_LIMIT;
    } while (offset < total);
    return tracks;
  }

  async play(): Promise<void> {
    await this.playerCommand(`${API_URL}/me/player/play`, 'PUT');
  }

  async pause(): Promise<void> {
    await this.playerCommand(`${API_URL}/me/player/pause`, 'PUT');
  }

  async skip(): Promise<void> {
    await this.playerCommand(`${API_URL}/me/player/next`, 'POST');
  }

  async queue(trackIdOrUri: string): Promise<void> {
    const uri = encodeURIComponent(toSpotifyTrackUri(trackIdOrUri));
    await this.playerCommand(`${API_URL}/me/player/queue?uri=${uri}`, 'POST');
  }

  async setVolume(volumePercent: number): Promise<void> {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    await this.playerCommand(`${API_URL}/me/player/volume?volume_percent=${clamped}`, 'PUT');
  }

  async transfer(deviceId: string, play = true): Promise<void> {
    this.deviceId = deviceId;
    await this.playerCommand(`${API_URL}/me/player`, 'PUT', {
      device_ids: [deviceId],
      play,
    });
  }

  private withDevice(url: string): string {
    if (!this.deviceId) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}device_id=${encodeURIComponent(this.deviceId)}`;
  }

  private async playerCommand(url: string, method: 'POST' | 'PUT', body?: unknown): Promise<void> {
    if (!this.configured) return;
    const init: RequestInit =
      body === undefined
        ? { method }
        : {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          };
    try {
      const targetUrl = body === undefined ? this.withDevice(url) : url;
      const res = await this.userAuthedFetch(targetUrl, init);
      if (res.status === 404 && body === undefined && this.deviceId) {
        this.deviceId = null;
        await this.userAuthedFetch(url, init);
      }
    } catch {
      return;
    }
  }

  private async authedFetch(url: string, init?: RequestInit): Promise<Response> {
    const res = await fetch(url, {
      ...init,
      headers: { ...init?.headers, Authorization: `Bearer ${await this.ensureToken()}` },
    });
    if (res.status === 401) {
      return fetch(url, {
        ...init,
        headers: { ...init?.headers, Authorization: `Bearer ${await this.fetchToken()}` },
      });
    }
    return res;
  }

  private async userAuthedFetch(url: string, init?: RequestInit): Promise<Response> {
    const res = await fetch(url, {
      ...init,
      headers: { ...init?.headers, Authorization: `Bearer ${await this.ensureUserToken()}` },
    });
    if (res.status === 401) {
      const freshToken = this.refreshToken ? await this.refreshUserToken() : await this.fetchToken();
      return fetch(url, {
        ...init,
        headers: { ...init?.headers, Authorization: `Bearer ${freshToken}` },
      });
    }
    return res;
  }

  private async ensureToken(): Promise<string> {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;
    return this.fetchToken();
  }

  private async fetchToken(): Promise<string> {
    const grant = await this.requestToken('grant_type=client_credentials');
    this.token = grant.accessToken;
    this.tokenExpiresAt = grant.expiresAt;
    return this.token;
  }

  private async ensureUserToken(): Promise<string> {
    return (await this.getUserAccessToken()) ?? this.ensureToken();
  }

  private async refreshUserToken(): Promise<string> {
    if (!this.refreshToken) return this.fetchToken();
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
    });
    const grant = await this.requestToken(body.toString());
    this.userToken = grant.accessToken;
    this.userTokenExpiresAt = grant.expiresAt;
    if (grant.refreshToken && grant.refreshToken !== this.refreshToken) {
      this.refreshToken = grant.refreshToken;
      await this.saveRefreshToken(grant.refreshToken);
    }
    return this.userToken;
  }

  private async requestToken(body: string): Promise<TokenGrantResult> {
    const basic = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });
    if (!res.ok) throw new Error(`Spotify token request failed (${res.status})`);
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      refresh_token?: string;
    };
    if (!data.access_token) throw new Error('Spotify token response missing access_token');
    let expiresAt = Date.now() + (data.expires_in ?? 1) * 1000 - TOKEN_REFRESH_MARGIN_MS;
    if (expiresAt <= Date.now()) expiresAt = Date.now() + DEFAULT_TOKEN_TTL_MS;
    return {
      accessToken: data.access_token,
      expiresAt,
      refreshToken: data.refresh_token,
    };
  }

  private async loadRefreshToken(): Promise<string | null> {
    if (!this.authCachePath) return null;
    try {
      const file = Bun.file(this.authCachePath);
      if (!(await file.exists())) return null;
      const parsed = (await file.json()) as { refreshToken?: unknown };
      return typeof parsed.refreshToken === 'string' && parsed.refreshToken ? parsed.refreshToken : null;
    } catch {
      return null;
    }
  }

  private async saveRefreshToken(refreshToken: string): Promise<void> {
    if (!this.authCachePath) return;
    try {
      await mkdir(dirname(this.authCachePath), { recursive: true });
      await writeFile(this.authCachePath, `${JSON.stringify({ refreshToken }, undefined, 2)}\n`, { mode: 0o600 });
      await chmod(this.authCachePath, 0o600);
    } catch {
      return;
    }
  }
}

export class SpotifyPlayback implements SpotifyPlaybackService {
  private playing = true;
  private interrupted = false;
  private volumeLevel = 100;

  constructor(private readonly transport: SpotifyPlayerTransport) {}

  get isPlaying(): boolean {
    return this.playing;
  }

  get isInterrupted(): boolean {
    return this.interrupted;
  }

  get volume(): number {
    return this.volumeLevel;
  }

  async play(): Promise<void> {
    this.playing = true;
    await this.transport.play();
  }

  async pause(): Promise<void> {
    this.playing = false;
    await this.transport.pause();
  }

  async togglePlay(): Promise<boolean> {
    if (this.playing) {
      await this.pause();
    } else {
      await this.play();
    }
    return this.playing;
  }

  async skip(): Promise<void> {
    this.playing = true;
    await this.transport.skip();
  }

  async setVolume(volumePercent: number): Promise<number> {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    this.volumeLevel = clamped;
    await this.transport.setVolume?.(clamped);
    return this.volumeLevel;
  }

  async interrupt(trackIdOrUri: string): Promise<void> {
    if (!trackIdOrUri) return;
    this.interrupted = true;
    this.playing = true;
    const queued = this.transport.queue(trackIdOrUri);
    if (queued instanceof Promise) {
      await queued;
    }
    await this.transport.skip();
  }

  async resume(): Promise<void> {
    if (!this.interrupted) return;
    this.interrupted = false;
    this.playing = true;
    await this.transport.skip();
  }

  async transfer(deviceId: string): Promise<void> {
    if (!deviceId) return;
    await this.transport.transfer?.(deviceId, this.playing);
    if (this.volumeLevel !== 100) {
      await this.transport.setVolume?.(this.volumeLevel);
    }
  }

  clearDevice(deviceId?: string): void {
    this.transport.clearDevice?.(deviceId);
  }
}

export const spotify = new SpotifyClient();
export const spotifyPlayback = new SpotifyPlayback(spotify);
