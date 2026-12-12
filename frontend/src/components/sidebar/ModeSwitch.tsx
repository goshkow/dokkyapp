import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { reducedMotion } from '../../lib/motion';
import { atRest, stepEdge, type SpringEdge } from '../../lib/spring';
import { guarded } from '../../state/overlay';
import { switchScope } from '../../state/remote';
import { useUi } from '../../state/ui';
import { ChatGlyph, CodeGlyph } from '../ui/DokkyIcons';

type Mode = 'chat' | 'development';

/* размеры пилюли: свёрнутая и раскрытая половины у обоих режимов одинаковые, поэтому её ширина не меняется */
const PAD = 2;
const SMALL = 30;
const WIDE = 66;
export const WIDTH = PAD * 2 + SMALL + WIDE;
const TRAVEL = SMALL;
/* ход короткий, 30 px: с пружиной больших вкладок отскок был бы меньше пикселя, поэтому здесь она мягче */
const LEAD = { stiffness: 480, damping: 26 };
const TRAIL = { stiffness: 270, damping: 20 };
/** Нажатие без сдвига пальца: меньше этого перетаскиванием не считается. */
const SLOP = 3;
/** Столько держится выбор человека, пока режим меняет главный вид: плитка меню узнаёт о нём с задержкой. */
const HOLD_MS = 900;

const mix = (from: number, to: number, share: number): number => from + (to - from) * share;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Раскладка пилюли по краям капсулы: значки и подписи едут вместе с ней, а не своей анимацией. */
export function layout(left: number, right: number) {
  const share = ((left - PAD) + (right - PAD - WIDE)) / 2 / TRAVEL;
  const edge = PAD + mix(WIDE, SMALL, share);
  return {
    share,
    // у стенки капсула сжимается, а не вылезает за дорожку
    left: clamp(left, PAD, WIDTH - PAD - SMALL),
    right: clamp(right, PAD + SMALL, WIDTH - PAD),
    chat: PAD + mix(10, 7, share),
    code: edge + mix(7, 10, share),
    chatLabel: clamp(1 - share * 1.6, 0, 1),
    codeLabel: clamp(1 - (1 - share) * 1.6, 0, 1),
  };
}

/** Натяжение за краем: палец уходит дальше, капсула сопротивляется. */
const rubber = (share: number): number => (share < 0 ? share * 0.15 : share > 1 ? 1 + (share - 1) * 0.15 : share);

/**
 * Переключатель «Чат / Код»: виден и текущий режим (залит и подписан), и второй рядом.
 * Капсула на пружине: передний край быстрее заднего, её можно нажать или перетащить.
 */
export function ModeSwitch() {
  const scope: Mode = useUi((state) => (state.scope === 'development' ? 'development' : 'chat'));
  const [pick, setPick] = useState<Mode | null>(null);
  const mode = pick ?? scope;

  const root = useRef<HTMLDivElement>(null);
  const edges = useRef<{ left: SpringEdge; right: SpringEdge } | null>(null);
  const goal = useRef(0);
  const frame = useRef(0);
  const hold = useRef(0);
  const drag = useRef<{ id: number; x: number; from: number; share: number; moved: boolean } | null>(null);
  const dragged = useRef(false);

  const paint = useCallback((left: number, right: number) => {
    const node = root.current;
    if (!node) return;
    const place = layout(left, right);
    const set = (name: string, value: number, unit = 'px') => node.style.setProperty(`--${name}`, `${Math.round(value * 100) / 100}${unit}`);
    set('cap-left', place.left);
    set('cap-right', WIDTH - place.right);
    set('chat-x', place.chat);
    set('code-x', place.code);
    set('chat-label', place.chatLabel, '');
    set('code-label', place.codeLabel, '');
  }, []);

  /** Отправить капсулу к доле пути: 0 - чат, 1 - код. Скорость с прошлого движения сохраняется. */
  const run = useCallback((share: number, instant = false) => {
    goal.current = share;
    const ends = () => ({ left: PAD + goal.current * TRAVEL, right: PAD + WIDE + goal.current * TRAVEL });
    if (!edges.current || instant || reducedMotion()) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      const { left, right } = ends();
      edges.current = { left: { x: left, v: 0 }, right: { x: right, v: 0 } };
      paint(left, right);
      return;
    }
    if (frame.current) return;
    let before = performance.now();
    const tick = (now: number) => {
      const state = edges.current!;
      const { left, right } = ends();
      const seconds = Math.max(0, now - before) / 1000;
      before = now;
      const forward = left + right > state.left.x + state.right.x;
      state.left = stepEdge(state.left, left, forward ? TRAIL : LEAD, seconds);
      state.right = stepEdge(state.right, right, forward ? LEAD : TRAIL, seconds);
      if (atRest(state.left, left) && atRest(state.right, right)) {
        frame.current = 0;
        edges.current = { left: { x: left, v: 0 }, right: { x: right, v: 0 } };
        paint(left, right);
        return;
      }
      paint(state.left.x, state.right.x);
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }, [paint]);

  useLayoutEffect(() => {
    if (!drag.current?.moved) run(mode === 'development' ? 1 : 0);
  }, [mode, run]);
  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    window.clearTimeout(hold.current);
  }, []);

  const choose = (next: Mode) => {
    run(next === 'development' ? 1 : 0);
    if (next === mode) return;
    setPick(next);
    window.clearTimeout(hold.current);
    // режим не сменился (нет доступа, сбой) - капсула честно возвращается
    hold.current = window.setTimeout(() => setPick(null), HOLD_MS);
    guarded(() => switchScope(next))();
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragged.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, from: goal.current, share: goal.current, moved: false };
    root.current?.setAttribute('data-pressed', '');
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    const shift = event.clientX - state.x;
    if (!state.moved) {
      if (Math.abs(shift) < SLOP) return;
      state.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    state.share = rubber(state.from + shift / TRAVEL);
    run(state.share);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    drag.current = null;
    root.current?.removeAttribute('data-pressed');
    if (!state.moved) return;
    dragged.current = true;
    window.setTimeout(() => { dragged.current = false; });
    choose(event.type === 'pointercancel' ? mode : state.share > 0.5 ? 'development' : 'chat');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next: Mode | null = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 'development' : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? 'chat' : null;
    if (!next) return;
    event.preventDefault();
    choose(next);
    root.current?.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus();
  };

  const option = (id: Mode, label: string, hint: string) => (
    <button
      id={id === 'chat' ? 'mode-chat' : 'mode-code'}
      type="button"
      role="radio"
      data-mode={id}
      aria-checked={mode === id}
      aria-label={label}
      title={hint}
      tabIndex={mode === id ? 0 : -1}
      // после перетаскивания браузер присылает ещё и нажатие по той половине, где отпустили
      onClick={() => { if (!dragged.current) choose(id); }}
    />
  );
  return (
    <div
      ref={root}
      className="mode-switch"
      role="radiogroup"
      aria-label="Режим"
      data-mode={mode}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDown={onKeyDown}
    >
      <span className="mode-layer" aria-hidden="true"><ChatGlyph /><CodeGlyph /></span>
      {/* тот же ряд в цветах капсулы и обрезан по ней: цвет меняется ровно там, где проходит её край */}
      <span className="mode-layer mode-capsule" aria-hidden="true"><ChatGlyph /><CodeGlyph /><b>Чат</b><b>Код</b></span>
      {option('chat', 'Чат', 'Режим чата')}
      {option('development', 'Код', 'Режим кода')}
    </div>
  );
}
