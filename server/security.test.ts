import { test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  authorizedPrivateRequest, boundActor, clientAddress, OAuthStates, RateLimit, readLimitedText, validOrigin,
} from './security';
import { RoomManager, RoomCapacityError } from './roomManager';
import { GameRegistry } from './game';
import { createGameRegistry } from './games';
import { SpotifyPlayback } from './spotify';

test('a public player ID cannot reconnect another player or appear as a token', () => {
  const manager = new RoomManager({ sendToHost() {}, sendToPlayer() {}, broadcastAll() {} }, {
    registry: new GameRegistry(), enableTickInterval: false, roomTtlMs: 0, maxRooms: 2,
  });
  try {
    const { room, hostToken } = manager.createRoom();
    const joined = manager.joinRoom(room.code, 'Alice');
    assert.equal(joined.ok, true);
    if (!joined.ok) return;
    assert.notEqual(joined.player.id, joined.playerToken);
    assert.ok(!JSON.stringify(manager.buildStateForClient(room)).includes(joined.playerToken));
    assert.ok(!JSON.stringify(manager.buildStateForClient(room)).includes(hostToken));
    assert.equal(manager.reconnectPlayer(room.code, joined.player.id, joined.player.id).ok, false);
    assert.equal(manager.reconnectPlayer(room.code, joined.player.id, joined.playerToken).ok, true);
    const other = manager.createRoom().room;
    assert.equal(manager.reconnectPlayer(other.code, joined.player.id, joined.playerToken).ok, false);
    assert.throws(() => manager.createRoom(), RoomCapacityError);
    assert.equal(manager.createRoom(hostToken).reused, true);
    manager.leaveRoom(room.code, joined.player.id);
    assert.equal(manager.reconnectPlayer(room.code, joined.player.id, joined.playerToken).ok, false);
  } finally {
    manager.dispose();
  }
});

test('actions require the current authenticated socket and bound room and role', () => {
  const identity = { role: 'player' as const, roomCode: 'ABCD', playerId: 'alice' };
  assert.deepEqual(boundActor(identity, 'ABCD', {}, true, 'host-secret'), { playerId: 'alice' });
  for (const payload of [{ playerId: 'bob' }, { hostToken: 'host-secret' }]) {
    assert.equal(boundActor(identity, 'ABCD', payload, true, 'host-secret'), null);
  }
  assert.equal(boundActor(identity, 'EFGH', {}, true, 'other-host-secret'), null);
  assert.equal(boundActor(identity, 'ABCD', {}, false, 'host-secret'), null);
  assert.equal(boundActor({}, 'ABCD', { playerId: 'alice' }, true, 'host-secret'), null);
  const host = { role: 'host' as const, roomCode: 'ABCD' };
  assert.deepEqual(boundActor(host, 'ABCD', {}, true, 'host-secret'), { hostToken: 'host-secret' });
  assert.equal(boundActor(host, 'ABCD', { hostToken: 'wrong' }, true, 'host-secret'), null);
});

test('public registry excludes credential-backed games and exposes no legacy Spotify state', () => {
  const registry = createGameRegistry(false);
  assert.equal(registry.get('music-quiz'), undefined);
  assert.equal(registry.get('priceguess'), undefined);
  assert.ok(registry.get('quiz'));
  const spotify = new SpotifyPlayback({
    play() { assert.fail('Spotify must not play'); }, pause() {}, skip() {}, queue() {},
  });
  const manager = new RoomManager({ sendToHost() {}, sendToPlayer() {}, broadcastAll() {} }, {
    registry, spotify, spotifyEnabled: false, roomTtlMs: 0,
  });
  try {
    const { room, hostToken } = manager.createRoom();
    assert.equal(manager.controlSpotify(room.code, { hostToken }, 'play').ok, false);
    assert.equal(manager.buildStateForClient(room).spotifyPlaying, undefined);
  } finally { manager.dispose(); }
});

test('origin and trusted-proxy checks reject foreign websites and spoofed forwarded clients', () => {
  const make = (origin?: string) => new Request('http://party.example/ws', {
    headers: { ...(origin ? { origin } : {}), 'x-forwarded-for': '203.0.113.4, 198.51.100.5' },
  });
  assert.equal(validOrigin(make('https://party.example'), 'https://party.example'), true);
  assert.equal(validOrigin(make('https://evil.example'), 'https://party.example'), false);
  assert.equal(validOrigin(make(), 'https://party.example'), false);
  assert.equal(clientAddress(make(), '10.0.0.2', '10.0.0.1'), '10.0.0.2');
  assert.equal(clientAddress(make(), '10.0.0.1', '10.0.0.1'), '198.51.100.5');
});

test('bounded limits expire; private auth and OAuth state are fail closed', async () => {
  const limit = new RateLimit(2, 1000, 2);
  assert.equal(limit.allow('a', 2, 0), true);
  assert.equal(limit.allow('a', 1, 1), false);
  assert.equal(limit.allow('b', 1, 1), true);
  assert.equal(limit.allow('c', 1, 2), false);
  assert.equal(limit.allow('a', 1, 1000), true);
  const req = (authorization: string) => new Request('https://party.example', { headers: { authorization } });
  assert.equal(authorizedPrivateRequest(req('Bearer guessed'), 'private-key'), false);
  assert.equal(authorizedPrivateRequest(req('Basic ' + Buffer.from('lek:private-key').toString('base64')), 'private-key'), true);
  const states = new OAuthStates();
  const state = states.issue('https://party.example/callback', 0);
  assert.equal(states.consume(state, 'foreign', 1), undefined);
  assert.equal(states.consume(state, state, 2), 'https://party.example/callback');
  assert.equal(states.consume(state, state, 3), undefined);
  const old = states.issue('https://party.example/callback', 0);
  assert.equal(states.consume(old, old, 600001), undefined);
  await assert.rejects(readLimitedText(new Request('https://party.example', { method: 'POST', body: '12345' }), 4));
  assert.equal(await readLimitedText(new Response('1234'), 4), '1234');
});
