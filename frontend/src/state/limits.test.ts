import { afterEach, expect, it } from 'vitest';
import { limitState } from '../lib/recovery';
import { applyBillingLimits, limitsStore, normalizeLimits, resetLimits } from './limits';
import { trayPayload } from './tray';

afterEach(() => {
  resetLimits();
  limitsStore.set({ cap: 35 });
});

it('без окна оставляет только общий баланс в меню и после ответа модели', () => {
  const limits = normalizeLimits({
    plan: 'atlas', remaining_percent: 67,
    developer: { allowed: true, window_hours: null, window_percent: null, window_used_percent: null },
  });
  limitsStore.set({ value: limits });
  applyBillingLimits({ window_used_percent: null, remaining_percent: 61 });
  applyBillingLimits({ window_used_percent: 35, window_resets_at: '2027-01-01' });
  const next = limitsStore.get().value;
  expect(next).toMatchObject({ windowHours: null, windowRemaining: null, windowResetsAt: null, remaining: 61 });
  expect(trayPayload(next, null)).toMatchObject({ window: null, total: { remaining: 61 } });
  expect(limitState(next).restored).toBe(true);
});

it('не придумывает окно по названию тарифа и учитывает нулевой расход старого сервера', () => {
  expect(normalizeLimits({ developer: { allowed: true } }).windowHours).toBeNull();
  const old = normalizeLimits({ plan: 'atlas', developer: { window_percent: 35, window_used_percent: 0 } });
  expect(old).toMatchObject({ windowHours: 5, windowRemaining: 100 });
  limitsStore.set({ value: old });
  applyBillingLimits({ remaining_percent: 45 });
  expect(limitsStore.get().value?.windowRemaining).toBe(100);
  applyBillingLimits({ window_used_percent: null, remaining_percent: 0 });
  expect(limitsStore.get().value?.windowHours).toBeNull();
  expect(limitState(limitsStore.get().value)).toMatchObject({ overall: true, restored: false });
});

it('после смены тарифа использует фактическую длину и ёмкость окна', () => {
  const limits = normalizeLimits({ developer: { window_hours: 6, window_percent: 20, window_used_percent: 15 } });
  expect(limits).toMatchObject({ windowHours: 6, windowRemaining: 25 });
  expect(trayPayload(limits, null).window).toMatchObject({ hours: 6, remaining: 25 });
});
