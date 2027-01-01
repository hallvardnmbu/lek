import { Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import { TvExitModal } from '../components/tv/TvExitModal';
import { TvStage } from '../components/tv/TvStage';
import { createDpadNav } from '../lib/dpad';
import { playJoinPling } from '../lib/sfx';
import { activateSpotifyPlayer, initSpotifyPlayer, setSpotifyPlayerVolume } from '../lib/spotify';
import { exitTizenApp, initTizenTv, reloadApp } from '../lib/tizen';
import { createGameSocket, loadHostToken, saveHostToken } from '../lib/ws';

export function TvHost() {
  const [hostToken, setHostToken] = createSignal<string | undefined>(loadHostToken());
  const [showExitModal, setShowExitModal] = createSignal(false);
  let canvasRef: HTMLDivElement | undefined;
  let seenRoomCode: string | null = null;
  let seenPlayerIds = new Set<string>();

  const socket = createGameSocket({
    onOpen(send) {
      send({ type: 'create_room', payload: { hostToken: hostToken() } });
    },
    onMessage(msg) {
      if (msg.type === 'room_created') {
        setHostToken(msg.payload.hostToken);
        saveHostToken(msg.payload.hostToken);
      }
    },
  });

  const state = () => socket.roomState();

  const secondsLeft = createMemo(() => {
    const ms = socket.remainingMs();
    return ms === null ? null : Math.ceil(ms / 1000);
  });

  onSettled(() => {
    initTizenTv();
    let disposed = false;
    let stop: (() => void) | undefined;
    void fetch('/api/features').then(async (res) => res.ok ? res.json() : null).then((features) => {
      if (!disposed && features?.privateMode === true) stop = initSpotifyPlayer();
    }).catch(() => {});
    return () => { disposed = true; stop?.(); };
  });

  createDpadNav(() => canvasRef, {
    onReturn: () => setShowExitModal((prev) => !prev),
    getFocusKey: () => state()?.phase,
  });

  createEffect(
    () => {
      const s = state();
      return s
        ? { code: s.code, phase: s.phase, ids: s.players.map((p) => p.id) }
        : null;
    },
    (snap) => {
      if (!snap) return;
      if (seenRoomCode !== snap.code) {
        seenRoomCode = snap.code;
        seenPlayerIds = new Set(snap.ids);
        return;
      }
      const hasNewJoin = snap.ids.some((id) => !seenPlayerIds.has(id));
      seenPlayerIds = new Set(snap.ids);
      if (hasNewJoin && snap.phase === 'LOBBY') {
        playJoinPling();
      }
    }
  );

  const spotifyVolume = createMemo(() => state()?.spotifyVolume);
  createEffect(
    spotifyVolume,
    (vol) => {
      if (typeof vol === 'number') {
        setSpotifyPlayerVolume(vol);
      }
    }
  );

  const abortGame = () => {
    const s = state();
    if (!s) return;
    socket.send({
      type: 'abort_game',
      payload: { code: s.code, hostToken: hostToken() },
    });
  };

  const controlSpotify = (action: 'toggle' | 'skip') => {
    const s = state();
    if (!s) return;
    activateSpotifyPlayer();
    socket.send({
      type: 'spotify_control',
      payload: { code: s.code, hostToken: hostToken(), action },
    });
  };

  const setSpotifyVolume = (volume: number) => {
    const s = state();
    if (!s) return;
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    activateSpotifyPlayer();
    setSpotifyPlayerVolume(clamped);
    socket.send({
      type: 'spotify_control',
      payload: { code: s.code, hostToken: hostToken(), action: 'volume', volume: clamped },
    });
  };

  return (
    <div class="tv-viewport">
      <div
        class={`tv-canvas ${state()?.phase === 'LOBBY' ? 'tv-canvas-lobby' : ''}`}
        ref={(el) => (canvasRef = el)}
      >
        <header class="tv-header">
          <div class="tv-brand">
            <span class="brand">Party</span>
            <Show when={!socket.connected()}>
              <span class="conn-pill">Reconnecting</span>
            </Show>
          </div>

          <Show when={state()}>
            {(s) => (
              <div class="tv-room-strip">
                <Show when={s().spotifyPlaying !== undefined}>
                  <button class="btn" onClick={() => controlSpotify('toggle')}>
                    {s().spotifyPlaying === false ? 'Play' : 'Pause'}
                  </button>
                  <button class="btn" onClick={() => controlSpotify('skip')}>
                    Skip
                  </button>
                  <div class="spotify-volume">
                    <button
                      class="btn"
                      onClick={() => setSpotifyVolume((s().spotifyVolume ?? 100) - 10)}
                      disabled={(s().spotifyVolume ?? 100) <= 0}
                      aria-label="Decrease Spotify volume"
                    >
                      Vol -
                    </button>
                    <span class="spotify-volume-value">{s().spotifyVolume ?? 100}%</span>
                    <button
                      class="btn"
                      onClick={() => setSpotifyVolume((s().spotifyVolume ?? 100) + 10)}
                      disabled={(s().spotifyVolume ?? 100) >= 100}
                      aria-label="Increase Spotify volume"
                    >
                      Vol +
                    </button>
                  </div>
                </Show>
                <Show when={s().phase === 'PLAYING'}>
                  <button class="btn" onClick={abortGame}>
                    Abort
                  </button>
                </Show>
                <Show when={secondsLeft() !== null}>
                  <div class={`timer-pill ${(secondsLeft() ?? 99) <= 5 ? 'urgent' : ''}`}>
                    {secondsLeft()}s
                  </div>
                </Show>
                <div class="room-code-badge">
                  ROOM <strong>{s().code}</strong>
                </div>
              </div>
            )}
          </Show>
        </header>

        <Show when={socket.error()}>
          <div class="tv-toast-error">{socket.error()}</div>
        </Show>

        <Show
          when={state()}
          fallback={
            <div class="tv-center-loading">
              <div class="spinner" />
              <p>Creating room</p>
            </div>
          }
        >
          {(s) => (
            <TvStage
              state={s()}
              hostToken={hostToken()}
              remainingMs={socket.remainingMs()}
              lastEvent={socket.lastEvent()}
              send={socket.send}
              sendAction={(action) => socket.sendAction(action, { hostToken: hostToken() })}
            />
          )}
        </Show>

        <Show when={showExitModal()}>
          <TvExitModal
            canAbort={state()?.phase === 'PLAYING'}
            onAbort={() => {
              abortGame();
              setShowExitModal(false);
            }}
            onKeepPlaying={() => setShowExitModal(false)}
            onReload={reloadApp}
            onExit={() => exitTizenApp('/')}
          />
        </Show>
      </div>
    </div>
  );
}
