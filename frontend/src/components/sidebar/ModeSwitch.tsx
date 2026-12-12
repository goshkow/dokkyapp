import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { guarded } from '../../state/overlay';
import { switchScope } from '../../state/remote';
import { useUi } from '../../state/ui';
import { ChatGlyph, CodeGlyph } from '../ui/DokkyIcons';

type Mode = 'chat' | 'development';

/** Ход капсулы в пикселях: столько же в .mode-capsule (sidebar.css). */
const TRAVEL = 30;
/** Нажатие без сдвига пальца: меньше этого перетаскиванием не считается. */
const SLOP = 3;
/** Столько держится выбор человека, пока режим меняет главный вид: плитка меню узнаёт о нём с задержкой. */
const HOLD_MS = 900;
/** Смена режима перерисовывает всё окно. Сначала капсула трогается с места, потом начинается эта работа. */
const START_MS = 32;

/**
 * Переключатель «Чат / Код»: виден и текущий режим (залит и подписан), и второй рядом.
 * Движется только transform и прозрачность, по пружинной кривой из CSS: их ведёт видеокарта, и занятая страница
 * не даёт рывков. Капсулу можно нажать или перетащить.
 */
export function ModeSwitch() {
  const scope: Mode = useUi((state) => (state.scope === 'development' ? 'development' : 'chat'));
  const [pick, setPick] = useState<Mode | null>(null);
  const mode = pick ?? scope;

  const root = useRef<HTMLDivElement>(null);
  const hold = useRef(0);
  const start = useRef(0);
  const drag = useRef<{ id: number; x: number; from: number; share: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const place = (share: number) => root.current?.style.setProperty('--share', String(share));

  useLayoutEffect(() => {
    if (!drag.current?.moved) place(mode === 'development' ? 1 : 0);
  }, [mode]);
  useEffect(() => () => {
    window.clearTimeout(hold.current);
    window.clearTimeout(start.current);
  }, []);

  const choose = (next: Mode) => {
    place(next === 'development' ? 1 : 0);
    if (next === mode) return;
    setPick(next);
    window.clearTimeout(hold.current);
    window.clearTimeout(start.current);
    // режим не сменился (нет доступа, сбой) - капсула честно возвращается
    hold.current = window.setTimeout(() => setPick(null), HOLD_MS);
    start.current = window.setTimeout(guarded(() => switchScope(next)), START_MS);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragged.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, from: mode === 'development' ? 1 : 0, share: 0, moved: false };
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
      root.current?.setAttribute('data-dragging', '');
    }
    state.share = Math.min(1, Math.max(0, state.from + shift / TRAVEL));
    place(state.share);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    drag.current = null;
    root.current?.removeAttribute('data-pressed');
    root.current?.removeAttribute('data-dragging');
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
      <span className="mode-capsule" aria-hidden="true"><span className="mode-layer"><ChatGlyph /><CodeGlyph /><b>Чат</b><b>Код</b></span></span>
      {option('chat', 'Чат', 'Режим чата')}
      {option('development', 'Код', 'Режим кода')}
    </div>
  );
}
