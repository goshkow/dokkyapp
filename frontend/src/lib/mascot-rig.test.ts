import { expect, it, vi } from 'vitest';
import './mascot-rig.js';

it('keeps breathing at rest, wakes for pointer movement and stops on unmount', () => {
  vi.useFakeTimers();
  const frame = vi.fn((fn: FrameRequestCallback) => window.setTimeout(() => fn(performance.now()), 16));
  vi.stubGlobal('requestAnimationFrame', frame);
  vi.stubGlobal('cancelAnimationFrame', window.clearTimeout.bind(window));
  const host = document.createElement('div');
  const rig = window.DokkyMascot!.create(host, { followPointer: true, reduced: false });
  try {
    // The first random blink or gaze change cannot start before 1.4 seconds.
    vi.advanceTimersByTime(1200);
    expect(frame.mock.calls.length).toBeGreaterThan(10);
    expect(frame.mock.calls.length).toBeLessThan(32);
    frame.mockClear();
    window.dispatchEvent(Object.assign(new MouseEvent('pointermove', { clientX: 100 }), { pointerType: 'mouse' }));
    vi.advanceTimersByTime(160);
    expect(frame.mock.calls.length).toBeGreaterThanOrEqual(10);
  } finally {
    rig.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
  expect(host.childElementCount).toBe(0);
});
