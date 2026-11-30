export type TicTacToeMark = 'X' | 'O';
export type TicTacToeCell = TicTacToeMark | null;
export type TicTacToePhase = 'PLAYING' | 'FINISHED';
export type TicTacToeOutcome = 'WIN' | 'DRAW' | 'FORFEIT' | null;

export interface TicTacToePlayerSlot {
  id: string;
  name: string;
  mark: TicTacToeMark;
}

export interface TicTacToeHostView {
  phase: TicTacToePhase;
  board: TicTacToeCell[];
  playerX: TicTacToePlayerSlot | null;
  playerO: TicTacToePlayerSlot | null;
  currentTurn: TicTacToeMark;
  currentPlayerId: string | null;
  currentPlayerName: string | null;
  outcome: TicTacToeOutcome;
  winnerMark: TicTacToeMark | null;
  winnerId: string | null;
  winnerName: string | null;
  loserId: string | null;
  loserName: string | null;
  winningLine: number[] | null;
}

export interface TicTacToePlayerView extends TicTacToeHostView {
  myMark: TicTacToeMark | null;
  isMyTurn: boolean;
  isSpectator: boolean;
  drinks: boolean;
}

export type TicTacToeAction = {
  type: 'move';
  payload?: { index?: number };
};
