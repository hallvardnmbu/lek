import type {
  TicTacToeAction,
  TicTacToeCell,
  TicTacToeHostView,
  TicTacToeMark,
  TicTacToeOutcome,
  TicTacToePhase,
  TicTacToePlayerSlot,
  TicTacToePlayerView,
} from '../../shared/games/tictactoe';
import type { GameContext, GameDefinition } from '../game';
import { awardCappedScore, connectedOrAllPlayers, playerName, shuffle } from './helpers';

export const TURN_DURATION_MS = 15_000;
export const FINISHED_HOLD_MS = 4_500;
export const WIN_POINTS = 2;
export const DRAW_POINTS = 1;
const BOARD_SIZE = 9;

const WINNING_LINES: readonly [number, number, number][] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export interface TicTacToeState {
  phase: TicTacToePhase;
  board: TicTacToeCell[];
  playerXId: string | null;
  playerOId: string | null;
  currentTurn: TicTacToeMark;
  outcome: TicTacToeOutcome;
  winnerMark: TicTacToeMark | null;
  winnerId: string | null;
  loserId: string | null;
  winningLine: number[] | null;
}

function emptyBoard(): TicTacToeCell[] {
  return Array.from({ length: BOARD_SIZE }, () => null);
}

function activePlayerId(state: TicTacToeState): string | null {
  return state.currentTurn === 'X' ? state.playerXId : state.playerOId;
}

function findWinningLine(board: TicTacToeCell[], mark: TicTacToeMark): number[] | null {
  for (const line of WINNING_LINES) {
    if (board[line[0]] === mark && board[line[1]] === mark && board[line[2]] === mark) {
      return [...line];
    }
  }
  return null;
}

function finishMatch(
  ctx: GameContext,
  state: TicTacToeState,
  outcome: Exclude<TicTacToeOutcome, null>,
  winnerMark: TicTacToeMark | null,
  winnerId: string | null,
  loserId: string | null,
  winningLine: number[] | null
): TicTacToeState {
  if (outcome === 'WIN' || outcome === 'FORFEIT') {
    if (winnerId) {
      awardCappedScore(ctx, winnerId, WIN_POINTS);
    }
  } else if (outcome === 'DRAW') {
    if (state.playerXId) awardCappedScore(ctx, state.playerXId, DRAW_POINTS);
    if (state.playerOId) awardCappedScore(ctx, state.playerOId, DRAW_POINTS);
  }

  ctx.broadcastEvent('tictactoe_finished', {
    outcome,
    winnerMark,
    winnerId,
    loserId,
  });
  ctx.setTimer(FINISHED_HOLD_MS, false);

  return {
    ...state,
    phase: 'FINISHED',
    outcome,
    winnerMark,
    winnerId,
    loserId,
    winningLine,
  };
}

function applyMove(ctx: GameContext, state: TicTacToeState, index: number): TicTacToeState {
  const mark = state.currentTurn;
  const playerId = activePlayerId(state);
  const opponentId = mark === 'X' ? state.playerOId : state.playerXId;
  const board = [...state.board];
  board[index] = mark;

  const nextState: TicTacToeState = {
    ...state,
    board,
  };

  const winningLine = findWinningLine(board, mark);
  if (winningLine) {
    return finishMatch(ctx, nextState, 'WIN', mark, playerId, opponentId, winningLine);
  }

  if (board.every((cell) => cell !== null)) {
    return finishMatch(ctx, nextState, 'DRAW', null, null, null, null);
  }

  const nextTurn: TicTacToeMark = mark === 'X' ? 'O' : 'X';
  ctx.setTimer(TURN_DURATION_MS);
  return {
    ...nextState,
    currentTurn: nextTurn,
  };
}

function buildSlot(
  ctx: GameContext,
  playerId: string | null,
  mark: TicTacToeMark
): TicTacToePlayerSlot | null {
  if (!playerId) return null;
  const name = playerName(ctx, playerId);
  if (!name) return null;
  return { id: playerId, name, mark };
}

function buildHostView(state: TicTacToeState, ctx: GameContext): TicTacToeHostView {
  const currentId = state.phase === 'PLAYING' ? activePlayerId(state) : null;
  return {
    phase: state.phase,
    board: state.board,
    playerX: buildSlot(ctx, state.playerXId, 'X'),
    playerO: buildSlot(ctx, state.playerOId, 'O'),
    currentTurn: state.currentTurn,
    currentPlayerId: currentId,
    currentPlayerName: playerName(ctx, currentId),
    outcome: state.outcome,
    winnerMark: state.winnerMark,
    winnerId: state.winnerId,
    winnerName: playerName(ctx, state.winnerId),
    loserId: state.loserId,
    loserName: playerName(ctx, state.loserId),
    winningLine: state.winningLine,
  };
}

export const ticTacToeGame: GameDefinition<
  TicTacToeState,
  TicTacToeHostView,
  TicTacToePlayerView,
  TicTacToeAction
> = {
  id: 'tictactoe',
  name: 'Tic-Tac-Toe',
  description: 'Two random players face off one-on-one in Tic-Tac-Toe.',
  minPlayers: 2,
  maxPlayers: 12,

  onStart(ctx) {
    const picked = shuffle(connectedOrAllPlayers(ctx)).slice(0, 2);
    if (picked.length < 2) {
      ctx.clearTimer();
      ctx.endGame();
      return {
        phase: 'FINISHED',
        board: emptyBoard(),
        playerXId: picked[0]?.id ?? null,
        playerOId: null,
        currentTurn: 'X',
        outcome: null,
        winnerMark: null,
        winnerId: null,
        loserId: null,
        winningLine: null,
      };
    }

    ctx.setTimer(TURN_DURATION_MS);
    return {
      phase: 'PLAYING',
      board: emptyBoard(),
      playerXId: picked[0].id,
      playerOId: picked[1].id,
      currentTurn: 'X',
      outcome: null,
      winnerMark: null,
      winnerId: null,
      loserId: null,
      winningLine: null,
    };
  },

  onPlayerAction(ctx, state, playerId, action) {
    if (state.phase !== 'PLAYING' || action.type !== 'move') {
      return state;
    }
    if (playerId !== activePlayerId(state)) {
      return state;
    }

    const index = action.payload?.index;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= BOARD_SIZE ||
      state.board[index] !== null
    ) {
      return state;
    }

    return applyMove(ctx, state, index);
  },

  onTimerExpired(ctx, state) {
    if (state.phase === 'FINISHED') {
      ctx.clearTimer();
      ctx.endGame();
      return state;
    }

    const emptyIndices: number[] = [];
    for (let i = 0; i < state.board.length; i++) {
      if (state.board[i] === null) emptyIndices.push(i);
    }

    if (emptyIndices.length === 0) {
      return finishMatch(ctx, state, 'DRAW', null, null, null, null);
    }

    const randomIndex = emptyIndices[Math.floor(Math.random() * emptyIndices.length)];
    return applyMove(ctx, state, randomIndex);
  },

  onPlayerLeave(ctx, state, playerId) {
    const isX = state.playerXId === playerId;
    const isO = state.playerOId === playerId;
    if (!isX && !isO) return state;

    const nextState: TicTacToeState = {
      ...state,
      playerXId: isX ? null : state.playerXId,
      playerOId: isO ? null : state.playerOId,
    };

    if (state.phase !== 'PLAYING') {
      return nextState;
    }

    const remainingMark: TicTacToeMark | null = isX ? 'O' : 'X';
    const remainingId = isX ? nextState.playerOId : nextState.playerXId;

    if (!remainingId) {
      ctx.clearTimer();
      ctx.endGame();
      return {
        ...nextState,
        phase: 'FINISHED',
      };
    }

    return finishMatch(ctx, nextState, 'FORFEIT', remainingMark, remainingId, null, null);
  },

  getHostView(state, ctx): TicTacToeHostView {
    return buildHostView(state, ctx);
  },

  getPlayerView(state, playerId, ctx): TicTacToePlayerView {
    const hostView = buildHostView(state, ctx);
    const myMark: TicTacToeMark | null =
      playerId === state.playerXId ? 'X' : playerId === state.playerOId ? 'O' : null;

    return {
      ...hostView,
      myMark,
      isMyTurn: state.phase === 'PLAYING' && myMark !== null && state.currentTurn === myMark,
      isSpectator: myMark === null,
      drinks: state.phase === 'FINISHED' && state.loserId !== null && state.loserId === playerId,
    };
  },
};
