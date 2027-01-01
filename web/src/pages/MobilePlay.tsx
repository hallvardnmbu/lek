import { Show, createMemo, createSignal, onSettled } from 'solid-js';
import { MobileJoinForm } from '../components/mobile/MobileJoinForm';
import { MobileStage } from '../components/mobile/MobileStage';
import {
  clearPlayerSession,
  createGameSocket,
  loadPlayerSession,
  savePlayerSession,
} from '../lib/ws';

interface MobilePlayProps {
  initialCode?: string;
}

export function MobilePlay(props: MobilePlayProps) {
  onSettled(() => {
    const preventGesture = (e: Event) => e.preventDefault();
    const preventPinch = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    };

    document.addEventListener('gesturestart', preventGesture, { passive: false });
    document.addEventListener('gesturechange', preventGesture, { passive: false });
    document.addEventListener('gestureend', preventGesture, { passive: false });
    document.addEventListener('touchmove', preventPinch, { passive: false });

    return () => {
      document.removeEventListener('gesturestart', preventGesture);
      document.removeEventListener('gesturechange', preventGesture);
      document.removeEventListener('gestureend', preventGesture);
      document.removeEventListener('touchmove', preventPinch);
    };
  });

  const existing = loadPlayerSession();
  const [codeInput, setCodeInput] = createSignal(() =>
    (props.initialCode || existing?.code || '').toUpperCase()
  );
  const [nameInput, setNameInput] = createSignal(existing?.name || '');
  const [playerId, setPlayerId] = createSignal<string | null>(existing?.playerId ?? null);
  const [joinedCode, setJoinedCode] = createSignal<string | null>(null);

  const socket = createGameSocket({
    onOpen(send) {
      const saved = loadPlayerSession();
      if (saved && (!props.initialCode || props.initialCode.toUpperCase() === saved.code)) {
        send({
          type: 'reconnect',
          payload: { code: saved.code, playerId: saved.playerId, playerToken: saved.playerToken },
        });
      }
    },
    onMessage(msg) {
      if (msg.type === 'joined') {
        setPlayerId(msg.payload.playerId);
        setJoinedCode(msg.payload.code);
        savePlayerSession({
          code: msg.payload.code,
          playerId: msg.payload.playerId,
          playerToken: msg.payload.playerToken,
          name: msg.payload.name,
        });
      } else if (msg.type === 'left') {
        clearPlayerSession();
        setJoinedCode(null);
        setPlayerId(null);
      } else if (msg.type === 'error') {
        if (
          msg.payload.code === 'ROOM_NOT_FOUND' ||
          msg.payload.code === 'PLAYER_NOT_FOUND'
        ) {
          clearPlayerSession();
          setJoinedCode(null);
          setPlayerId(null);
        }
      }
    },
  });

  const state = () => socket.roomState();

  const me = createMemo(() => {
    const s = state();
    const id = playerId();
    if (!s || !id) return null;
    return s.players.find((p) => p.id === id) ?? null;
  });

  const secondsLeft = createMemo(() => {
    const ms = socket.remainingMs();
    return ms === null ? null : Math.ceil(ms / 1000);
  });

  const handleJoin = (e: Event) => {
    e.preventDefault();
    socket.setError(null);
    socket.send({
      type: 'join_room',
      payload: {
        code: codeInput().trim().toUpperCase(),
        name: nameInput().trim(),
      },
    });
  };

  const handleLeave = () => {
    const s = state();
    const id = playerId();
    if (s && id) {
      socket.send({
        type: 'leave_room',
        payload: { code: s.code, playerId: id },
      });
    }
    clearPlayerSession();
    setJoinedCode(null);
    setPlayerId(null);
  };

  return (
    <main class="mobile-shell">
      <header class="mobile-header">
        <span class="brand">Party</span>
        <Show when={joinedCode() && me()}>
          <div class="mobile-player-pill">
            <span>{me()!.name}</span>
            <Show
              when={state()?.phase === 'PLAYING' || state()?.phase === 'ENDED'}
              fallback={
                <strong>
                  {me()!.totalScore > 0 ? `${me()!.totalScore} total` : `${me()!.score} pts`}
                </strong>
              }
            >
              <strong>{me()!.score} pts</strong>
              <Show when={me()!.totalScore !== me()!.score}>
                <span class="muted">({me()!.totalScore} total)</span>
              </Show>
            </Show>
          </div>
        </Show>
      </header>

      <Show when={socket.error()}>
        <div class="mobile-error">{socket.error()}</div>
      </Show>

      <Show
        when={Boolean(joinedCode()) && state()}
        fallback={
          <MobileJoinForm
            codeInput={codeInput()}
            nameInput={nameInput()}
            connected={socket.connected()}
            onCodeInput={setCodeInput}
            onNameInput={setNameInput}
            onSubmit={handleJoin}
          />
        }
      >
        {(s) => (
          <div class="mobile-stage">
            <Show when={secondsLeft() !== null}>
              <div class="mobile-timer">{secondsLeft()}s</div>
            </Show>

            <MobileStage
              state={s()}
              playerId={playerId()!}
              me={me()}
              remainingMs={socket.remainingMs()}
              lastEvent={socket.lastEvent()}
              send={socket.send}
              sendAction={(action) =>
                socket.sendAction(action, { playerId: playerId() ?? undefined })
              }
              onLeave={handleLeave}
            />
          </div>
        )}
      </Show>
    </main>
  );
}
