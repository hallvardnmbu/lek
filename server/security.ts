import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export const MAX_FRAME_BYTES = 256 * 1024;
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_ROOMS = 32;
export const MAX_SOCKETS = 450;

export interface SocketIdentity {
  roomCode?: string;
  role?: 'host' | 'player';
  playerId?: string;
}

export function boundActor(
  identity: SocketIdentity, code: string, payload: Record<string, unknown>,
  current: boolean, hostToken: string,
): { playerId?: string; hostToken?: string } | null {
  if (!current || identity.roomCode !== code) return null;
  if (identity.role === 'player' && identity.playerId) {
    if (payload.hostToken !== undefined ||
        (payload.playerId !== undefined && payload.playerId !== identity.playerId)) return null;
    return { playerId: identity.playerId };
  }
  if (identity.role === 'host' && payload.playerId === undefined &&
      (payload.hostToken === undefined || tokenEqual(typeof payload.hostToken === 'string' ? payload.hostToken : null, hostToken))) {
    return { hostToken };
  }
  return null;
}

export function validRoomCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{4}$/.test(code) ? code : undefined;
}

export function generateCode(alphabet: string, length: number): string {
  return Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export function tokenEqual(left: string | null | undefined, right: string): boolean {
  if (!left || left.length > 512) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

export function validOrigin(req: Request, expectedOrigin?: string): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    const target = new URL(req.url);
    if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol)) return false;
    return expectedOrigin ? parsed.origin === expectedOrigin : parsed.host === target.host &&
      (parsed.protocol === target.protocol || parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

export function clientAddress(req: Request, peer: string, trustedProxy?: string): string {
  if (trustedProxy && peer === trustedProxy) {
    const forwarded = req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return peer;
}

export class RateLimit {
  private buckets = new Map<string, { remaining: number; expiresAt: number }>();

  constructor(private limit: number, private windowMs: number, private maxKeys = 4096) {}

  allow(key: string, cost = 1, now = Date.now()): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.expiresAt <= now) {
      if (this.buckets.size >= this.maxKeys) {
        for (const [id, item] of this.buckets) {
          if (item.expiresAt <= now) this.buckets.delete(id);
        }
        if (this.buckets.size >= this.maxKeys && !this.buckets.has(key)) return false;
      }
      bucket = { remaining: this.limit, expiresAt: now + this.windowMs };
      this.buckets.set(key, bucket);
    }
    if (cost > bucket.remaining) return false;
    bucket.remaining -= cost;
    return true;
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }
}

export function authorizedPrivateRequest(req: Request, key: string): boolean {
  const header = req.headers.get('authorization');
  if (!header?.startsWith('Basic ') || header.length > 1024) return false;
  try {
    const value = Buffer.from(header.slice(6), 'base64').toString('utf8');
    return tokenEqual(value, `lek:${key}`);
  } catch {
    return false;
  }
}

export async function readLimitedText(source: Request | Response, limit = MAX_BODY_BYTES): Promise<string> {
  const length = Number(source.headers.get('content-length') ?? 0);
  if (!Number.isFinite(length) || length < 0 || length > limit) throw new Error('Body too large');
  if (!source.body) return '';
  const reader = source.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error('Body too large');
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export class OAuthStates {
  private pending = new Map<string, { redirectUri: string; expiresAt: number }>();

  issue(redirectUri: string, now = Date.now()): string {
    for (const [state, data] of this.pending) {
      if (data.expiresAt <= now) this.pending.delete(state);
    }
    if (this.pending.size >= 100) throw new Error('Too many pending authorizations');
    const state = crypto.randomUUID();
    this.pending.set(state, { redirectUri, expiresAt: now + 10 * 60 * 1000 });
    return state;
  }

  consume(state: string | null, cookie: string | undefined, now = Date.now()): string | undefined {
    if (!state || cookie !== state) return undefined;
    const data = this.pending.get(state);
    this.pending.delete(state);
    return data && now < data.expiresAt ? data.redirectUri : undefined;
  }
}
