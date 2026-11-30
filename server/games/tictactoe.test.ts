import { describe, expect, it } from 'bun:test';
import type { GameContext } from '../game';
import {
  DRAW_POINTS,
  FINISHED_HOLD_MS,
  TURN_DURATION_MS,
  WIN_POINTS,
  ticTacToeGame,
} from './tictactoe';

interface TestPlayer {
  id: string;
  name: string;
  connected: boolean;
}

function createTestCtx(players: TestPlayer[]) {
  const timers: Array<{ ms: number; showCountdown?: boolean }> = [];
  let cleared = 0;
  let ended = false;
  const events: Array<{ event: string; payload: unknown }> = [];
  const scores = new Map<string, number>();

  const toGamePlayers = () =>
    players.map((p) => ({
      id: p.id,
      name: p.name,
      score: scores.get(p.id) ?? 0,
      totalScore: scores.get(p.id) ?? 0,
      connected: p.connected,
      meta: {},
    }));

  const ctx: GameContext = {
    roomCode: 'ttt-test',
    getPlayers: () => toGamePlayers(),
    getPlayer: (id) => toGamePlayers().find((p) => p.id === id),
    setPlayerScore: (id, score) => scores.set(id, score),
    addPlayerScore: (id, delta) => scores.set(id, (scores.get(id) ?? 0) + delta),
    setPlayerMeta: () => {},
    setTimer: (ms, showCountdown) => {
      timers.push({ ms, showCountdown });
    },
    clearTimer: () => {
      cleared++;
    },
    dispatch: () => {},
    broadcastEvent: (event, payload) => events.push({ event, payload }),
    sendEventToHost: () => {},
    sendEventToPlayer: () => {},
    emitWebhook: () => {},
    endGame: () => {
      ended = true;
    },
  };

  return {
    ctx,
    timers,
    events,
    getCleared: () => cleared,
    isEnded: () => ended,
    score: (id: string) => scores.get(id) ?? 0,
  };
}

const fourPlayers: TestPlayer[] = [
  { id: 'p1', name: 'Alice', connected: true },
  { id: 'p2', name: 'Bob', connected: true },
  { id: 'p3', name: 'Carol', connected: true },
  { id: 'p4', name: 'Dave', connected: true },
];

describe('Tic-Tac-Toe game', () => {
  it('picks two distinct random players as X and O and marks remaining players as spectators', () => {
    const { ctx, timers } = createTestCtx(fourPlayers);
    const state = ticTacToeGame.onStart(ctx);

    expect(state.phase).toBe('PLAYING');
    expect(state.playerXId).not.toBeNull();
    expect(state.playerOId).not.toBeNull();
    expect(state.playerXId).not.toBe(state.playerOId);
    expect(state.currentTurn).toBe('X');
    expect(timers).toEqual([{ ms: TURN_DURATION_MS, showCountdown: undefined }]);

    const views = fourPlayers.map((p) => ticTacToeGame.getPlayerView(state, p.id, ctx));
    expect(views.filter((v) => v.myMark === 'X').length).toBe(1);
    expect(views.filter((v) => v.myMark === 'O').length).toBe(1);
    expect(views.filter((v) => v.isSpectator).length).toBe(2);
    expect(views.filter((v) => v.isMyTurn).length).toBe(1);
  });

  it('rejects out-of-turn, spectator, occupied, and out-of-range moves, and detects a winning line', () => {
    const { ctx, timers, events, isEnded, score } = createTestCtx(fourPlayers);
    let state = ticTacToeGame.onStart(ctx);
    const xId = state.playerXId!;
    const oId = state.playerOId!;
    const spectatorId = fourPlayers.find((p) => p.id !== xId && p.id !== oId)!.id;

    state = ticTacToeGame.onPlayerAction(ctx, state, oId, {
      type: 'move',
      payload: { index: 0 },
    })!;
    expect(state.board[0]).toBeNull();

    state = ticTacToeGame.onPlayerAction(ctx, state, spectatorId, {
      type: 'move',
      payload: { index: 0 },
    })!;
    expect(state.board[0]).toBeNull();

    state = ticTacToeGame.onPlayerAction(ctx, state, xId, {
      type: 'move',
      payload: { index: 9 },
    })!;
    expect(state.currentTurn).toBe('X');

    state = ticTacToeGame.onPlayerAction(ctx, state, xId, {
      type: 'move',
      payload: { index: 0 },
    })!;
    expect(state.board[0]).toBe('X');
    expect(state.currentTurn).toBe('O');

    state = ticTacToeGame.onPlayerAction(ctx, state, oId, {
      type: 'move',
      payload: { index: 0 },
    })!;
    expect(state.currentTurn).toBe('O');

    state = ticTacToeGame.onPlayerAction(ctx, state, oId, {
      type: 'move',
      payload: { index: 3 },
    })!;
    state = ticTacToeGame.onPlayerAction(ctx, state, xId, {
      type: 'move',
      payload: { index: 1 },
    })!;
    state = ticTacToeGame.onPlayerAction(ctx, state, oId, {
      type: 'move',
      payload: { index: 4 },
    })!;
    state = ticTacToeGame.onPlayerAction(ctx, state, xId, {
      type: 'move',
      payload: { index: 2 },
    })!;

    expect(state.phase).toBe('FINISHED');
    expect(state.outcome).toBe('WIN');
    expect(state.winnerMark).toBe('X');
    expect(state.winnerId).toBe(xId);
    expect(state.loserId).toBe(oId);
    expect(state.winningLine).toEqual([0, 1, 2]);
    expect(score(xId)).toBe(WIN_POINTS);
    expect(score(oId)).toBe(0);
    expect(ticTacToeGame.getPlayerView(state, oId, ctx).drinks).toBe(true);
    expect(ticTacToeGame.getPlayerView(state, xId, ctx).drinks).toBe(false);
    expect(ticTacToeGame.getPlayerView(state, spectatorId, ctx).drinks).toBe(false);
    expect(ticTacToeGame.getHostView(state, ctx).loserId).toBe(oId);
    expect(events.some((e) => e.event === 'tictactoe_finished')).toBe(true);
    expect(timers[timers.length - 1]).toEqual({ ms: FINISHED_HOLD_MS, showCountdown: false });

    state = ticTacToeGame.onTimerExpired!(ctx, state)!;
    expect(isEnded()).toBe(true);
  });

  it('detects a draw when the board fills without a winner', () => {
    const { ctx, score } = createTestCtx(fourPlayers);
    let state = ticTacToeGame.onStart(ctx);
    const xId = state.playerXId!;
    const oId = state.playerOId!;

    const moves: Array<[string, number]> = [
      [xId, 0],
      [oId, 1],
      [xId, 2],
      [oId, 4],
      [xId, 3],
      [oId, 5],
      [xId, 7],
      [oId, 6],
      [xId, 8],
    ];

    for (const [id, index] of moves) {
      state = ticTacToeGame.onPlayerAction(ctx, state, id, {
        type: 'move',
        payload: { index },
      })!;
    }

    expect(state.phase).toBe('FINISHED');
    expect(state.outcome).toBe('DRAW');
    expect(state.winnerId).toBeNull();
    expect(state.loserId).toBeNull();
    expect(state.winningLine).toBeNull();
    expect(ticTacToeGame.getPlayerView(state, xId, ctx).drinks).toBe(false);
    expect(ticTacToeGame.getPlayerView(state, oId, ctx).drinks).toBe(false);
    expect(score(xId)).toBe(DRAW_POINTS);
    expect(score(oId)).toBe(DRAW_POINTS);
  });

  it('auto-places a mark when a turn timer expires and awards forfeit win if a contender leaves', () => {
    const { ctx, score } = createTestCtx(fourPlayers);
    let state = ticTacToeGame.onStart(ctx);
    const xId = state.playerXId!;
    const oId = state.playerOId!;

    state = ticTacToeGame.onTimerExpired!(ctx, state)!;
    expect(state.board.filter((c) => c === 'X').length).toBe(1);
    expect(state.currentTurn).toBe('O');

    state = ticTacToeGame.onPlayerLeave!(ctx, state, oId)!;
    expect(state.phase).toBe('FINISHED');
    expect(state.outcome).toBe('FORFEIT');
    expect(state.winnerId).toBe(xId);
    expect(state.winnerMark).toBe('X');
    expect(score(xId)).toBe(WIN_POINTS);
  });
});
