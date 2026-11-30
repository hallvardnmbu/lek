import { For, Show } from 'solid-js';
import type {
  TicTacToeCell,
  TicTacToeHostView,
  TicTacToeMark,
  TicTacToePlayerSlot,
  TicTacToePlayerView,
} from '../../../../shared/games/tictactoe';
import type { PlayerSummary } from '../../../../shared/protocol';
import { ArmCrop } from '../../components/ArmCrop';
import { ARMS, type Arm } from '../../components/arms';
import type { GameUiDefinition, MobileGameViewProps, TvGameViewProps } from '../registry';
import './tictactoe.css';

function markClass(mark: TicTacToeCell): string {
  if (mark === 'X') return 'ttt-mark-x';
  if (mark === 'O') return 'ttt-mark-o';
  return '';
}

function armForPlayer(
  players: PlayerSummary[],
  playerId: string | null | undefined
): Arm | undefined {
  if (!playerId) return undefined;
  const player = players.find((p) => p.id === playerId);
  return player ? ARMS[player.seat] : undefined;
}

function armForMark(
  players: PlayerSummary[],
  view: TicTacToeHostView | undefined,
  mark: TicTacToeCell
): Arm | undefined {
  if (!view || !mark) return undefined;
  const slot = mark === 'X' ? view.playerX : view.playerO;
  return armForPlayer(players, slot?.id);
}

function headlineText(view: TicTacToeHostView | undefined): string {
  if (!view) return 'Tic-Tac-Toe';
  if (view.phase === 'FINISHED') {
    if (view.outcome === 'WIN') return `${view.winnerName ?? view.winnerMark} wins!`;
    if (view.outcome === 'FORFEIT') return `${view.winnerName ?? view.winnerMark} wins by forfeit!`;
    return "It's a draw!";
  }
  return `${view.currentPlayerName ?? view.currentTurn}'s turn`;
}

function CellMark(props: { mark: TicTacToeCell; arm: Arm | undefined }) {
  return (
    <Show
      when={props.mark && props.arm}
      fallback={<span class={markClass(props.mark)}>{props.mark ?? ''}</span>}
    >
      {(arm) => (
        <div class={`ttt-cell-arm from-${arm().enter}`}>
          <ArmCrop arm={arm()} class="ttt-cell-arm-crop" />
        </div>
      )}
    </Show>
  );
}

function PlayerSlotCard(props: {
  slot: TicTacToePlayerSlot | null;
  mark: TicTacToeMark;
  arm: Arm | undefined;
  isTurn: boolean;
  isWinner: boolean;
  isLoser: boolean;
}) {
  return (
    <div
      class={`ttt-player-card ${props.isTurn ? 'is-turn' : ''} ${props.isWinner ? 'is-winner' : ''} ${props.isLoser ? 'is-loser' : ''}`}
    >
      <Show
        when={props.arm}
        fallback={<span class={`ttt-mark-badge ${markClass(props.mark)}`}>{props.mark}</span>}
      >
        {(arm) => (
          <div class={`tally-arm from-${arm().enter}`}>
            <ArmCrop arm={arm()} class="tally-arm-crop" />
          </div>
        )}
      </Show>
      <span>{props.slot?.name ?? '—'}</span>
      <Show when={props.isLoser}>
        <span class="status-badge badge-loser">DRINK</span>
      </Show>
    </div>
  );
}

function TicTacToeTvView(props: TvGameViewProps<TicTacToeHostView>) {
  const host = () => props.state.hostState;
  const isWinningCell = (index: number) => host()?.winningLine?.includes(index) ?? false;

  return (
    <div class="tv-phase-center">
      <p class="eyebrow">TIC-TAC-TOE</p>
      <h1 class="tv-hero-title">{headlineText(host())}</h1>

      <div class="ttt-matchup">
        <PlayerSlotCard
          slot={host()?.playerX ?? null}
          mark="X"
          arm={armForMark(props.state.players, host(), 'X')}
          isTurn={host()?.phase === 'PLAYING' && host()?.currentTurn === 'X'}
          isWinner={host()?.phase === 'FINISHED' && host()?.winnerMark === 'X'}
          isLoser={
            host()?.phase === 'FINISHED' &&
            host()?.loserId !== null &&
            host()?.loserId === host()?.playerX?.id
          }
        />
        <span class="ttt-vs">VS</span>
        <PlayerSlotCard
          slot={host()?.playerO ?? null}
          mark="O"
          arm={armForMark(props.state.players, host(), 'O')}
          isTurn={host()?.phase === 'PLAYING' && host()?.currentTurn === 'O'}
          isWinner={host()?.phase === 'FINISHED' && host()?.winnerMark === 'O'}
          isLoser={
            host()?.phase === 'FINISHED' &&
            host()?.loserId !== null &&
            host()?.loserId === host()?.playerO?.id
          }
        />
      </div>

      <div class="ttt-tv-board">
        <For each={host()?.board ?? []}>
          {(cell, idx) => (
            <div class={`ttt-cell ${isWinningCell(idx()) ? 'is-winning' : ''}`}>
              <CellMark mark={cell} arm={armForMark(props.state.players, host(), cell)} />
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

function TicTacToeMobileView(props: MobileGameViewProps<TicTacToePlayerView>) {
  const view = () => props.state.playerState;
  const isWinningCell = (index: number) => view()?.winningLine?.includes(index) ?? false;
  const canTap = (cell: TicTacToeCell) => Boolean(view()?.isMyTurn && cell === null);
  const myArm = () => armForMark(props.state.players, view(), view()?.myMark ?? null);

  const subText = () => {
    const v = view();
    if (!v) return '';
    if (v.phase === 'FINISHED') {
      if (v.outcome === 'DRAW') return 'Nobody drinks.';
      if (v.drinks) return 'Drink up!';
      if (v.loserName) return `${v.loserName} drinks!`;
      if (v.winnerId === props.playerId) return 'Victory is yours!';
      return 'Match complete.';
    }
    if (v.isSpectator) {
      return `${v.playerX?.name ?? 'X'} vs ${v.playerO?.name ?? 'O'} — spectating`;
    }
    return v.isMyTurn ? 'Tap an empty square to place your mark.' : 'Waiting for opponent...';
  };

  return (
    <div class="mobile-card">
      <div class="ttt-mobile-header">
        <span class="eyebrow">TIC-TAC-TOE</span>
        <Show
          when={view()?.myMark}
          fallback={<span class="status-badge badge-muted">SPECTATOR</span>}
        >
          {(mark) => (
            <Show
              when={myArm()}
              fallback={<span class="status-badge badge-accent">YOU ARE {mark()}</span>}
            >
              {(arm) => (
                <div class={`tally-arm from-${arm().enter}`}>
                  <ArmCrop arm={arm()} class="tally-arm-crop" />
                </div>
              )}
            </Show>
          )}
        </Show>
      </div>

      <h2 class="ttt-mobile-status">
        <Show when={view()?.phase === 'PLAYING' && view()?.isMyTurn} fallback={headlineText(view())}>
          Your turn
        </Show>
      </h2>
      <p class="ttt-mobile-sub">{subText()}</p>

      <div class="ttt-mobile-board">
        <For each={view()?.board ?? []}>
          {(cell, idx) => (
            <button
              type="button"
              class={`ttt-cell ttt-mobile-cell ${isWinningCell(idx()) ? 'is-winning' : ''} ${canTap(cell) ? 'is-interactive' : ''}`}
              disabled={!canTap(cell)}
              onClick={() => props.sendAction({ type: 'move', payload: { index: idx() } })}
            >
              <CellMark mark={cell} arm={armForMark(props.state.players, view(), cell)} />
            </button>
          )}
        </For>
      </div>
    </div>
  );
}

export const ticTacToeGameUi: GameUiDefinition<TicTacToeHostView, TicTacToePlayerView> = {
  id: 'tictactoe',
  name: 'Tic-Tac-Toe',
  TvView: TicTacToeTvView,
  MobileView: TicTacToeMobileView,
};
