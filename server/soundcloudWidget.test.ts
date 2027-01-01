import { describe, expect, it } from 'bun:test';
import { connectSoundCloudWidget, soundCloudEmbedUrl, type SoundCloudFactory } from '../web/src/lib/soundcloud';

function fixture() {
  const calls: string[] = [];
  const states: string[] = [];
  const listeners = new Map<string, () => void>();
  const factory: SoundCloudFactory = Object.assign(() => ({
    bind(event: string, fn: () => void) { listeners.set(event, fn); },
    unbind(event: string) { listeners.delete(event); },
    play() { calls.push('play'); },
    pause() { calls.push('pause'); },
  }), {
    Events: { READY: 'ready', PLAY: 'play', PAUSE: 'pause', FINISH: 'finish', ERROR: 'error' },
  });
  const player = connectSoundCloudWidget(factory, {} as HTMLIFrameElement, (state) => states.push(state));
  return { player, calls, states, listeners };
}

describe('SoundCloud music prototype', () => {
  it('accepts only canonical public SoundCloud links and disables autoplay', () => {
    const link = soundCloudEmbedUrl('https://soundcloud.com/example-user/sets/example-set?si=tracking');
    expect(link).toBe('https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fexample-user%2Fsets%2Fexample-set&auto_play=false');
    for (const value of [
      'http://soundcloud.com/user/track',
      'https://soundcloud.com.example.org/user/track',
      'https://example.org/soundcloud.com/user/track',
      'https://soundcloud.com:444/user/track',
      'https://user@soundcloud.com/user/track',
      'https://soundcloud.com/user/track/s-private',
      'https://on.soundcloud.com/short',
      'javascript:alert(1)',
    ]) expect(soundCloudEmbedUrl(value)).toBeNull();
  });

  it('gates commands until ready, delegates play and pause, and unbinds on exit', () => {
    const { player, calls, states, listeners } = fixture();
    player.play();
    player.pause();
    expect(calls).toEqual([]);
    listeners.get('ready')?.();
    player.play();
    listeners.get('play')?.();
    player.pause();
    listeners.get('pause')?.();
    expect(calls).toEqual(['play', 'pause']);
    expect(states).toEqual(['ready', 'playing', 'paused']);
    const lateEvent = listeners.get('play');
    player.dispose();
    player.play();
    lateEvent?.();
    expect(calls).toEqual(['play', 'pause', 'pause']);
    expect(states).toEqual(['ready', 'playing', 'paused']);
    expect(listeners.size).toBe(0);
  });

  it('stops accepting playback commands when the provider reports an error', () => {
    const { player, calls, states, listeners } = fixture();
    listeners.get('ready')?.();
    listeners.get('error')?.();
    player.play();
    listeners.get('play')?.();
    expect(calls).toEqual([]);
    expect(states).toEqual(['ready', 'error']);
    player.dispose();
  });
});
