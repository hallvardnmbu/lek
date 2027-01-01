import { join, resolve, sep } from 'path';
import type { ServerWebSocket } from 'bun';
import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { RoomManager, RoomCapacityError, type ActionResult, type InternalRoom, type RoomBroadcaster } from './roomManager';
import { WebhookManager, verifyWebhookSignature } from './webhooks';
import { createGameRegistry, handleGameApi, initGames } from './games';
import type { GamePlayer } from './game';
import { resolveSpotifyCallbackUri, SpotifyPlayback, spotify, spotifyPlayback } from './spotify';
import { authorizedPrivateRequest, boundActor, clientAddress, MAX_BODY_BYTES, MAX_FRAME_BYTES, MAX_SOCKETS, OAuthStates, RateLimit, readLimitedText, tokenEqual, validOrigin, validRoomCode, type SocketIdentity } from './security';

interface SocketData extends SocketIdentity {
  ip: string;
  socketId: string;
  registrationTimer?: ReturnType<typeof setTimeout>;
}

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';
const WEB_DIST_DIR = resolve(import.meta.dir, '../web/dist');

const privateMode = process.env.LEK_PRIVATE_MODE === '1';
const privateKey = process.env.LEK_PRIVATE_KEY ?? '';
if (privateMode && privateKey.length < 24) throw new Error('LEK_PRIVATE_MODE requires a strong LEK_PRIVATE_KEY (at least 24 characters).');
const configuredOrigin = process.env.LEK_ORIGIN ? new URL(process.env.LEK_ORIGIN).origin : undefined;
const trustedProxy = process.env.LEK_TRUST_PROXY_IP;
const oauthStates = new OAuthStates();
const connectionRate = new RateLimit(90, 60_000);
const joinRate = new RateLimit(40, 60_000);
const createRate = new RateLimit(8, 60_000);
const apiRate = new RateLimit(120, 60_000);
const authRate = new RateLimit(12, 60_000);
const messageRate = new RateLimit(40, 1000, MAX_SOCKETS);
const byteRate = new RateLimit(1024 * 1024, 1000, MAX_SOCKETS);
const socketsByIp = new Map<string, number>();
const roomActionRate = new RateLimit(220, 1000, 128);
const roomControlRate = new RateLimit(20, 10_000, 128);
const heavyActionRate = new RateLimit(4, 1000, MAX_SOCKETS * 2);

const hostSockets = new Map<string, Set<ServerWebSocket<SocketData>>>();
const playerSockets = new Map<string, Map<string, ServerWebSocket<SocketData>>>();

function safeSend(ws: ServerWebSocket<SocketData>, message: ServerMessage): void {
  try {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(message));
    }
  } catch {
    // Socket may be closing
  }
}

function sendError(ws: ServerWebSocket<SocketData>, code: string, message: string): void {
  safeSend(ws, { type: 'error', payload: { code, message } });
}

function sendResultError(
  ws: ServerWebSocket<SocketData>,
  res: { ok: boolean; code?: string; message?: string }
): void {
  if (!res.ok) {
    sendError(ws, res.code ?? 'ERROR', res.message ?? 'Request failed.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function resolveActor(
  ws: ServerWebSocket<SocketData>,
  code: string,
  payload: Record<string, unknown>
): { ok: true; actor: { playerId?: string; hostToken?: string } } | { ok: false } {
  const room = roomManager.getRoom(code);
  if (!room) return { ok: false };
  const current = ws.data.role === 'host'
    ? hostSockets.get(code)?.has(ws) === true
    : Boolean(ws.data.playerId && room.players.has(ws.data.playerId) && playerSockets.get(code)?.get(ws.data.playerId) === ws);
  const actor = boundActor(ws.data, code, payload, current, room.hostToken);
  return actor ? { ok: true, actor } : { ok: false };
}

function sendJoinedState(
  ws: ServerWebSocket<SocketData>,
  res: ActionResult<{ room: InternalRoom; player: GamePlayer; playerToken: string }>
): void {
  if (!res.ok) {
    sendResultError(ws, res);
    return;
  }
  registerPlayerSocket(res.room.code, res.player.id, ws);
  safeSend(ws, {
    type: 'joined',
    payload: {
      code: res.room.code,
      playerId: res.player.id,
      playerToken: res.playerToken,
      name: res.player.name,
    },
  });
  safeSend(ws, {
    type: 'room_state',
    payload: roomManager.buildStateForClient(res.room, res.player.id),
  });
}

function withActorCode(
  ws: ServerWebSocket<SocketData>,
  payload: Record<string, unknown>,
  missingMsg: string,
  fn: (code: string, actor: { playerId?: string; hostToken?: string }) => ActionResult
): void {
  const code = validRoomCode(payload.code);
  if (!code) {
    sendError(ws, 'BAD_PAYLOAD', missingMsg);
    return;
  }
  const resolved = resolveActor(ws, code, payload);
  if (!resolved.ok) {
    sendError(ws, 'UNAUTHORIZED', 'Socket is not authorized for this room.');
    return;
  }
  if (!isRecord(payload.action) && !roomControlRate.allow(code)) {
    sendError(ws, 'RATE_LIMIT', 'Too many room controls. Try again shortly.');
    return;
  }
  sendResultError(ws, fn(code, resolved.actor));
}

const broadcaster: RoomBroadcaster = {
  sendToHost(roomCode, message) {
    const hosts = hostSockets.get(roomCode);
    if (!hosts) return;
    for (const ws of hosts) {
      safeSend(ws, message as ServerMessage);
    }
  },
  sendToPlayer(roomCode, playerId, message) {
    const ws = playerSockets.get(roomCode)?.get(playerId);
    if (ws) {
      safeSend(ws, message as ServerMessage);
    }
  },
  broadcastAll(roomCode, message) {
    this.sendToHost(roomCode, message);
    const players = playerSockets.get(roomCode);
    if (!players) return;
    for (const ws of players.values()) {
      safeSend(ws, message as ServerMessage);
    }
  },
  onRoomDisposed(roomCode) {
    roomActionRate.clear(roomCode);
    roomControlRate.clear(roomCode);
    const sockets = [...(hostSockets.get(roomCode) ?? []), ...(playerSockets.get(roomCode)?.values() ?? [])];
    hostSockets.delete(roomCode);
    playerSockets.delete(roomCode);
    for (const ws of sockets) ws.close(1008, 'Room expired');
  },
};

const disabledSpotify = new SpotifyPlayback({ play() {}, pause() {}, skip() {}, queue() {} });
const roomManager = new RoomManager(broadcaster, {
  registry: createGameRegistry(privateMode),
  spotify: privateMode ? spotifyPlayback : disabledSpotify,
  spotifyEnabled: privateMode,
  roomTtlMs: privateMode ? 4 * 60 * 60 * 1000 : 30 * 60 * 1000,
  cleanupIntervalMs: 60_000,
  webhooks: new WebhookManager({ useEnvironment: privateMode }),
});

function armRegistrationTimeout(ws: ServerWebSocket<SocketData>): void {
  clearTimeout(ws.data.registrationTimer);
  ws.data.registrationTimer = setTimeout(() => {
    if (!ws.data.role) ws.close(1008, 'Registration timed out');
  }, 120_000);
}


function registerHostSocket(roomCode: string, ws: ServerWebSocket<SocketData>): void {
  ws.data.roomCode = roomCode;
  ws.data.role = 'host';
  clearTimeout(ws.data.registrationTimer);
  let set = hostSockets.get(roomCode);
  if (!set) {
    set = new Set();
    hostSockets.set(roomCode, set);
  }
  const previous = [...set];
  set.clear();
  set.add(ws);
  for (const old of previous) if (old !== ws) old.close(4001, 'Host reconnected');
}

function registerPlayerSocket(
  roomCode: string,
  playerId: string,
  ws: ServerWebSocket<SocketData>
): void {
  ws.data.roomCode = roomCode;
  ws.data.role = 'player';
  ws.data.playerId = playerId;
  clearTimeout(ws.data.registrationTimer);
  let map = playerSockets.get(roomCode);
  if (!map) {
    map = new Map();
    playerSockets.set(roomCode, map);
  }
  const old = map.get(playerId);
  map.set(playerId, ws);
  if (old && old !== ws) old.close(4001, 'Player reconnected');
}

function unregisterPlayerSocket(roomCode: string, playerId: string, ws?: ServerWebSocket<SocketData>): boolean {
  const map = playerSockets.get(roomCode);
  if (!map) return false;
  if (!ws || map.get(playerId) === ws) {
    const deleted = map.delete(playerId);
    if (map.size === 0) {
      playerSockets.delete(roomCode);
    }
    return deleted;
  }
  return false;
}

async function handleApiRequest(req: Request, url: URL): Promise<Response | null> {
  if (url.pathname === '/health') {
    return Response.json({ ok: true, uptime: process.uptime() });
  }

  if (url.pathname === '/api/games' && req.method === 'GET') {
    return Response.json({ games: roomManager.registry.list() });
  }

  if (url.pathname === '/api/features' && req.method === 'GET') {
    return Response.json({ privateMode }, { headers: { 'Cache-Control': 'no-store' } });
  }

  if (url.pathname === '/spotify' || url.pathname === '/callback' ||
      url.pathname.startsWith('/api/spotify/') || url.pathname === '/api/musicquiz/songs') {
    if (!privateMode) return new Response('Not found', { status: 404 });
  }

  if ((url.pathname === '/spotify' || url.pathname === '/callback') && req.method === 'GET') {
    if (!spotify.configured) return Response.json({ error: 'Spotify not configured' }, { status: 503 });
    const redirectUri = configuredOrigin ? configuredOrigin + '/callback' : resolveSpotifyCallbackUri(req, url);
    if (url.pathname === '/callback') {
      const cookie = req.headers.get('cookie')?.match(/(?:^|;\s*)lek_oauth=([^;]+)/)?.[1];
      const expectedUri = oauthStates.consume(url.searchParams.get('state'), cookie);
      const code = url.searchParams.get('code');
      if (!expectedUri || !code || code.length > 2048 || url.searchParams.has('error')) {
        return Response.json({ error: 'Invalid or expired Spotify authorization' }, { status: 400 });
      }
      try {
        await spotify.exchangeCode(code, expectedUri);
        return new Response(null, { status: 302, headers: { Location: '/', 'Cache-Control': 'no-store',
          'Set-Cookie': 'lek_oauth=; Path=/callback; HttpOnly; SameSite=Lax; Max-Age=0' } });
      } catch {
        return Response.json({ error: 'Spotify token exchange failed' }, { status: 502 });
      }
    }
    const state = oauthStates.issue(redirectUri);
    return new Response(null, {
      status: 302,
      headers: {
        Location: spotify.getAuthorizeUrl(redirectUri, state),
        'Cache-Control': 'no-store',
        'Set-Cookie': `lek_oauth=${state}; Path=/callback; HttpOnly; SameSite=Lax; Max-Age=600${redirectUri.startsWith('https:') ? '; Secure' : ''}`,
      },
    });
  }

  if (url.pathname === '/api/spotify/token' && req.method === 'GET') {
    const accessToken = await spotify.getUserAccessToken();
    return Response.json({ accessToken }, { headers: { 'Cache-Control': 'no-store' } });
  }

  if (url.pathname === '/api/spotify/device' && (req.method === 'POST' || req.method === 'DELETE')) {
    if (!validOrigin(req, configuredOrigin)) return new Response('Forbidden origin', { status: 403 });
    let body: unknown;
    try {
      body = JSON.parse(await readLimitedText(req, 4096));
    } catch {
      return Response.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const deviceId = isRecord(body) ? asString(body.deviceId)?.trim() : undefined;
    if (!deviceId || !/^[A-Za-z0-9_-]{1,128}$/.test(deviceId)) {
      return Response.json({ error: 'Invalid deviceId' }, { status: 400 });
    }
    if (req.method === 'POST') await spotifyPlayback.transfer(deviceId);
    else spotifyPlayback.clearDevice(deviceId);
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  }

  if (privateMode) {
    const gameApiResponse = handleGameApi(req, url);
    if (gameApiResponse) return gameApiResponse;
  }

  const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z]{4})$/);
  if (privateMode && roomMatch && req.method === 'GET') {
    const room = roomManager.getRoom(roomMatch[1]);
    if (!room) {
      return Response.json({ error: 'Room not found' }, { status: 404 });
    }
    return Response.json({
      code: room.code,
      phase: room.phase,
      gameId: room.gameId,
      playerCount: room.players.size,
    });
  }

  const webhookMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z]{4})\/(webhook|events)$/);
  if (privateMode && webhookMatch && req.method === 'POST') {
    const code = webhookMatch[1].toUpperCase();
    let rawBody: string;
    try { rawBody = await readLimitedText(req); } catch { return new Response('Body too large', { status: 413 }); }
    const webhookSecret = process.env.WEBHOOK_SECRET;
    const hostTokenHeader = req.headers.get('x-host-token');
    const authHeader = req.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const sigHeader = req.headers.get('x-webhook-signature');

    const authorizedByHost = roomManager.isValidHostToken(code, hostTokenHeader ?? bearerToken);
    const authorizedBySecret = Boolean(
      webhookSecret &&
        (tokenEqual(bearerToken, webhookSecret) || verifyWebhookSignature(rawBody, webhookSecret, sigHeader))
    );

    if (!authorizedByHost && !authorizedBySecret) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    let body: { event?: string; payload?: unknown };
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (!isRecord(parsed)) throw new Error('Invalid JSON body');
      body = parsed;
    } catch {
      return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    if (!body.event || typeof body.event !== 'string' || body.event.length > 128) {
      return Response.json({ error: 'Missing "event" field' }, { status: 400 });
    }

    const res = roomManager.handleExternalEvent(code, body.event, body.payload);
    if (!res.ok) {
      return Response.json({ error: res.message, code: res.code }, { status: 400 });
    }
    return Response.json({ ok: true });
  }

  return null;
}

async function serveStatic(pathname: string): Promise<Response> {
  const cleanPath = pathname === '/' ? '/index.html' : pathname;
  const candidate = resolve(WEB_DIST_DIR, `.${cleanPath}`);

  if (cleanPath !== '/index.html' && candidate.startsWith(WEB_DIST_DIR + sep)) {
    const file = Bun.file(candidate);
    if (await file.exists()) {
      return new Response(file);
    }
  }

  const indexFile = Bun.file(join(WEB_DIST_DIR, 'index.html'));
  if (await indexFile.exists()) {
    return new Response(indexFile, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        ...(privateMode ? {} : { 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-src 'none'" }),
      },
    });
  }

  return new Response(
    'Frontend build not found. Run `bun run build:web` or use `bun run dev:web` during development.',
    { status: 404 }
  );
}

await initGames(privateMode);

const server = Bun.serve<SocketData>({
  hostname: HOST,
  port: PORT,
  maxRequestBodySize: MAX_BODY_BYTES,
  async fetch(req, serverInstance) {
    try {
      const url = new URL(req.url);
      const peer = serverInstance.requestIP(req)?.address ?? 'unknown';
      const ip = clientAddress(req, peer, trustedProxy);
      if (configuredOrigin && url.host !== new URL(configuredOrigin).host) return new Response('Invalid host', { status: 421 });
      const webhook = /^\/api\/rooms\/[A-Za-z]{4}\/(webhook|events)$/.test(url.pathname);
      if (privateMode && url.pathname !== '/health' && !webhook && !authorizedPrivateRequest(req, privateKey)) {
        if (!authRate.allow(ip)) return new Response('Too many requests', { status: 429 });
        return new Response('Private Lek: authentication required', {
          status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Private Lek", charset="UTF-8"', 'Cache-Control': 'no-store' },
        });
      }
      if (!privateMode && (url.pathname.startsWith('/debug') || webhook)) return new Response('Not found', { status: 404 });

      if (url.pathname === '/ws') {
        if (!validOrigin(req, configuredOrigin)) return new Response('Forbidden origin', { status: 403 });
        if (!connectionRate.allow(ip) || serverInstance.pendingWebSockets >= MAX_SOCKETS || (socketsByIp.get(ip) ?? 0) >= 64) {
          return new Response('Too many connections', { status: 429 });
        }
        const data: SocketData = { ip, socketId: crypto.randomUUID() };
        if (serverInstance.upgrade(req, { data })) {
          socketsByIp.set(ip, (socketsByIp.get(ip) ?? 0) + 1);
          return undefined;
        }
        return new Response('WebSocket upgrade failed', { status: 400 });
      }

      if (url.pathname.startsWith('/api/') || url.pathname === '/spotify' || url.pathname === '/callback') {
        if (!apiRate.allow(ip)) return new Response('Too many requests', { status: 429 });
      }
      const apiResponse = await handleApiRequest(req, url);
      if (apiResponse) return apiResponse;
      if (url.pathname.startsWith('/api/') || req.method !== 'GET') return new Response('Not found', { status: 404 });
      return await serveStatic(url.pathname);
    } catch {
      return new Response('Request failed', { status: 500 });
    }
  },
  websocket: {
    idleTimeout: 120,
    maxPayloadLength: MAX_FRAME_BYTES,
    backpressureLimit: 4 * 1024 * 1024,
    closeOnBackpressureLimit: true,
    open(ws) {
      armRegistrationTimeout(ws);
    },
    message(ws, raw) {
      const bytes = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
      if (typeof raw !== 'string' || bytes > MAX_FRAME_BYTES ||
          !messageRate.allow(ws.data.socketId) || !byteRate.allow(ws.data.socketId, bytes)) {
        ws.close(1008, 'Message limit exceeded');
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        sendError(ws, 'BAD_JSON', 'Invalid JSON message.');
        return;
      }

      if (!isRecord(parsed) || typeof parsed.type !== 'string') {
        sendError(ws, 'BAD_MESSAGE', 'Message must be an object with a string "type".');
        return;
      }

      const msg = parsed as ClientMessage;
      if (!isRecord(parsed.payload)) {
        sendError(ws, 'BAD_PAYLOAD', 'Message payload must be an object.');
        return;
      }
      const payload = parsed.payload;
      if (['create_room', 'join_room', 'reconnect'].includes(msg.type) && ws.data.role) {
        sendError(ws, 'ALREADY_JOINED', 'Leave the current room before registering again.');
        return;
      }
      try {
        switch (msg.type) {
          case 'ping': {
            const ts = typeof payload.ts === 'number' ? payload.ts : Date.now();
            safeSend(ws, { type: 'pong', payload: { ts } });
            return;
          }

          case 'create_room': {
            if (!createRate.allow(ws.data.ip)) { sendError(ws, 'RATE_LIMIT', 'Too many room creation attempts.'); return; }
            const hostTokenInput = asString(payload.hostToken);
            if (hostTokenInput && hostTokenInput.length > 64) { sendError(ws, 'BAD_PAYLOAD', 'Invalid host token.'); return; }
            const { room, hostToken } = roomManager.createRoom(hostTokenInput, asString(payload.gameId));
            registerHostSocket(room.code, ws);
            safeSend(ws, {
              type: 'room_created',
              payload: { code: room.code, hostToken },
            });
            safeSend(ws, {
              type: 'room_state',
              payload: roomManager.buildStateForClient(room),
            });
            return;
          }

          case 'join_room': {
            if (!joinRate.allow(ws.data.ip)) { sendError(ws, 'RATE_LIMIT', 'Too many join attempts.'); return; }
            const code = validRoomCode(payload.code);
            const name = asString(payload.name);
            if (!code || !name || name.length > 64 || payload.playerId !== undefined || payload.playerToken !== undefined) {
              sendError(ws, 'BAD_PAYLOAD', 'Join requires a room code and name. Use reconnect for an existing session.');
              return;
            }
            sendJoinedState(ws, roomManager.joinRoom(code, name));
            return;
          }

          case 'reconnect': {
            if (!joinRate.allow(ws.data.ip)) { sendError(ws, 'RATE_LIMIT', 'Too many reconnect attempts.'); return; }
            const code = validRoomCode(payload.code);
            const playerId = asString(payload.playerId);
            const playerToken = asString(payload.playerToken);
            if (!code || !playerId || !playerToken || playerId.length > 64 || playerToken.length > 64) {
              sendError(ws, 'PLAYER_NOT_FOUND', 'Session expired. Please rejoin the room.');
              return;
            }
            sendJoinedState(ws, roomManager.reconnectPlayer(code, playerId, playerToken));
            return;
          }

          case 'leave_room': {
            const code = validRoomCode(payload.code);
            const resolved = code ? resolveActor(ws, code, payload) : { ok: false as const };
            const playerId = resolved.ok ? resolved.actor.playerId : undefined;
            if (!code || !playerId) {
              sendError(ws, 'UNAUTHORIZED', 'Socket is not authorized for this room.');
              return;
            }
            const res = roomManager.leaveRoom(code, playerId);
            if (!res.ok) { sendResultError(ws, res); return; }
            unregisterPlayerSocket(code, playerId, ws);
            ws.data.roomCode = undefined;
            ws.data.playerId = undefined;
            ws.data.role = undefined;
            armRegistrationTimeout(ws);
            safeSend(ws, { type: 'left', payload: { code, playerId } });
            return;
          }

          case 'open_game_selector':
          case 'start_random_game':
          case 'stop_randomized':
          case 'end_game':
          case 'abort_game':
          case 'return_to_lobby': {
            const handlers = {
              open_game_selector: roomManager.openGameSelector.bind(roomManager),
              start_random_game: roomManager.startRandomGame.bind(roomManager),
              stop_randomized: roomManager.stopRandomized.bind(roomManager),
              end_game: roomManager.endGame.bind(roomManager),
              abort_game: roomManager.abortGame.bind(roomManager),
              return_to_lobby: roomManager.returnToLobby.bind(roomManager),
            };
            withActorCode(ws, payload, `${msg.type} requires "code".`, handlers[msg.type]);
            return;
          }

          case 'set_game_select_mode': {
            const mode = payload.mode;
            if (mode !== 'CHOOSE' && mode !== 'VOTE') {
              sendError(ws, 'BAD_PAYLOAD', 'set_game_select_mode requires mode "CHOOSE" or "VOTE".');
              return;
            }
            withActorCode(ws, payload, 'set_game_select_mode requires "code".', (code, actor) =>
              roomManager.setGameSelectMode(code, actor, mode)
            );
            return;
          }

          case 'vote_game': {
            const gameId = asString(payload.gameId);
            if (!gameId) {
              sendError(ws, 'BAD_PAYLOAD', 'vote_game requires string "code" and "gameId".');
              return;
            }
            withActorCode(ws, payload, 'vote_game requires string "code" and "gameId".', (code, actor) =>
              roomManager.voteGame(code, actor, gameId)
            );
            return;
          }

          case 'start_game': {
            withActorCode(ws, payload, 'start_game requires "code".', (code, actor) =>
              roomManager.startGame(code, actor, {
                gameId: asString(payload.gameId),
                config: isRecord(payload.config) ? payload.config : undefined,
              })
            );
            return;
          }

          case 'spotify_control': {
            const action = payload.action;
            if (
              action !== 'play' &&
              action !== 'pause' &&
              action !== 'toggle' &&
              action !== 'skip' &&
              action !== 'volume'
            ) {
              sendError(
                ws,
                'BAD_PAYLOAD',
                'spotify_control requires action "play", "pause", "toggle", "skip", or "volume".'
              );
              return;
            }
            const volume = payload.volume;
            if (action === 'volume' && (typeof volume !== 'number' || !Number.isFinite(volume))) {
              sendError(
                ws,
                'BAD_PAYLOAD',
                'spotify_control "volume" requires a numeric "volume" (0-100).'
              );
              return;
            }
            withActorCode(ws, payload, 'spotify_control requires "code".', (code, actor) =>
              roomManager.controlSpotify(code, actor, action, volume as number | undefined)
            );
            return;
          }

          case 'game_action': {
            const action = payload.action;
            if (!isRecord(action) || typeof action.type !== 'string' || action.type.length > 64 ||
                (action.payload !== undefined && !isRecord(action.payload))) {
              sendError(ws, 'BAD_PAYLOAD', 'game_action requires "code" and an "action" with a string "type".');
              return;
            }
            if (typeof payload.roundId !== 'string' || payload.roundId.length === 0 || payload.roundId.length > 64) { sendError(ws, 'BAD_PAYLOAD', 'game_action requires the current round ID.'); return; }
            withActorCode(
              ws,
              payload,
              'game_action requires "code" and an "action" with a string "type".',
              (code, actor) => {
                if (!roomActionRate.allow(code) ||
                    (['sync_drawing', 'submit_drawing', 'navigate'].includes(action.type as string) &&
                      !heavyActionRate.allow(ws.data.socketId))) {
                  return { ok: false, code: 'RATE_LIMIT', message: 'Too many actions. Try again shortly.' };
                }
                return roomManager.handleAction(
                  code, actor, { type: action.type as string, payload: action.payload }, asString(payload.roundId)
                );
              }
            );
            return;
          }
          default: sendError(ws, 'BAD_MESSAGE', 'Unknown message type.');
        }
      } catch (error) {
        if (error instanceof RoomCapacityError) sendError(ws, 'ROOM_LIMIT', error.message);
        else sendError(ws, 'ERROR', 'Request failed.');
      }
    },
    close(ws) {
      clearTimeout(ws.data.registrationTimer);
      messageRate.clear(ws.data.socketId);
      byteRate.clear(ws.data.socketId);
      heavyActionRate.clear(ws.data.socketId);
      const remaining = (socketsByIp.get(ws.data.ip) ?? 1) - 1;
      if (remaining > 0) socketsByIp.set(ws.data.ip, remaining); else socketsByIp.delete(ws.data.ip);
      const { roomCode, role, playerId } = ws.data;
      if (!roomCode) return;

      if (role === 'host') {
        const set = hostSockets.get(roomCode);
        if (set) {
          set.delete(ws);
          if (set.size === 0) {
            hostSockets.delete(roomCode);
          }
        }
      } else if (role === 'player' && playerId) {
        if (unregisterPlayerSocket(roomCode, playerId, ws)) {
          roomManager.markPlayerDisconnected(roomCode, playerId);
        }
      }
    },
  },
});

console.log(`Party foundation server listening on http://${HOST}:${server.port}`);
