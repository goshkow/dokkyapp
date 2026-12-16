import { copyText } from '../../lib/clipboard';
import { Camera, Copy, MousePointer2, ArrowLeft, ArrowRight, ExternalLink, Globe, Monitor, RotateCcwSquare, RotateCw, Smartphone, Tablet, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from 'react';
import { openExternal } from '../../lib/external';
import { closeBrowser, pickBrowser, sendBrowserInput, setBrowserDevice, useBrowser, watchBrowser } from '../../state/browser';

const SPECIAL_KEYS = new Set(['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const BUTTONS = ['left', 'middle', 'right'] as const;
// имя клавиши для Playwright: буквы, цифры и именованные клавиши; остальное (знаки) идёт текстом
const KEY_NAME = /^(?:[A-Za-z0-9]|F\d{1,2}|Enter|Backspace|Delete|Tab|Escape|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/;

const DEVICES = [['desktop', 'Компьютер', Monitor], ['tablet', 'Планшет', Tablet], ['phone', 'Телефон', Smartphone]] as const;

/** Живое окно страницы, которую открыл агент или пользователь: экран тот же, что у агента, в панели он уменьшен целиком, как в DevTools. */
export function BrowserView({ active }: { active: boolean }) {
  const sessions = useBrowser((s) => s.sessions);
  const current = useBrowser((s) => s.active);
  const frame = useBrowser((s) => s.frame);
  const error = useBrowser((s) => s.error);
  const [address, setAddress] = useState('');
  const [picking, setPicking] = useState(false);
  const [selector, setSelector] = useState('');
  const [before, setBefore] = useState(false);
  const [split, setSplit] = useState(50);
  const picture = useRef<HTMLImageElement>(null);
  const snapshot = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    setBefore(false);
    setSelector('');
    setPicking(false);
    if (snapshot.current) snapshot.current.width = 0;
  }, [current, frame?.url, frame?.width, frame?.height, frame?.device, active]);
  function capture() {
    const canvas = snapshot.current;
    const image = picture.current;
    if (before) {
      if (canvas) canvas.width = 0;
      setBefore(false);
    } else if (canvas && image?.complete && image.naturalWidth) {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d')?.drawImage(image, 0, 0);
      setSplit(50);
      setPicking(false);
      setBefore(true);
    }
  }
  const editing = useRef(false);
  const stage = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const lastMove = useRef(0);
  const wheel = useRef({ dx: 0, dy: 0, x: 0.5, y: 0.5, timer: 0 });

  useEffect(() => (active ? watchBrowser() : undefined), [active]);
  useEffect(() => { if (frame && !editing.current) setAddress(frame.url); }, [frame?.url]);

  useEffect(() => {
    const node = stage.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(() => setRoom({ width: node.clientWidth, height: node.clientHeight }));
    observer.observe(node);
    return () => observer.disconnect();
  }, [sessions.length > 0]);

  if (!sessions.length) {
    return (
      <div className="empty-list browser-empty">
        <Globe size={24} aria-hidden="true" />
        <h3>Страница не открыта</h3>
        <p>Когда агент откроет сайт или вы откроете ссылку из чата, страница появится здесь.</p>
      </div>
    );
  }

  // крупнее настоящего размера не растягиваем, а рамку оставляем и у экрана во всю ширину
  const scale = frame && room.width > 16 && room.height > 16 ? Math.min(1, (room.width - 16) / frame.width, (room.height - 16) / frame.height) : 0;
  const frameSize = frame && scale > 0 ? { width: Math.round(frame.width * scale), height: Math.round(frame.height * scale) } : undefined;
  const place = (event: MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };
  const button = (event: MouseEvent<HTMLElement>) => BUTTONS[event.button] ?? 'left';
  const onKey = async (event: KeyboardEvent<HTMLDivElement>) => {
    if (picking || before) {
      if (event.key === 'Escape') { setPicking(false); if (before) capture(); }
      return;
    }
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key.toLowerCase() === 'v') {
      event.preventDefault();
      try {
        const text = await navigator.clipboard.readText();
        if (text) void sendBrowserInput({ kind: 'type', text: text.slice(0, 2000) });
      } catch {
        /* буфер недоступен */
      }
      return;
    }
    if (!command && !event.altKey && event.key.length === 1) {
      event.preventDefault();
      void sendBrowserInput({ kind: 'type', text: event.key });
      return;
    }
    if (!KEY_NAME.test(event.key) || (!command && !event.altKey && !SPECIAL_KEYS.has(event.key))) return;
    event.preventDefault();
    const mods = [event.ctrlKey && 'Control', event.altKey && 'Alt', event.metaKey && 'Meta', event.shiftKey && event.key.length > 1 && 'Shift'].filter(Boolean);
    void sendBrowserInput({ kind: 'key', key: [...mods, event.key].join('+') });
  };
  const onMove = (event: MouseEvent<HTMLImageElement>) => {
    // наведение не чаще 20 раз в секунду: каждый шаг - запрос к странице
    const now = performance.now();
    if (now - lastMove.current < 50) return;
    lastMove.current = now;
    void sendBrowserInput({ kind: 'move', ...place(event) }, { quiet: true });
  };
  const onWheel = (event: WheelEvent<HTMLImageElement>) => {
    // прокрутка трекпадом - десятки событий в секунду: копим и отправляем пачкой
    const state = wheel.current;
    Object.assign(state, place(event), { dx: state.dx + event.deltaX, dy: state.dy + event.deltaY });
    if (state.timer) return;
    state.timer = window.setTimeout(() => {
      const { dx, dy, x, y } = state;
      Object.assign(state, { dx: 0, dy: 0, timer: 0 });
      void sendBrowserInput({ kind: 'wheel', x, y, dx, dy }, { quiet: true });
    }, 40);
  };

  return (
    <div className="browser-view">
      {sessions.length > 1 && (
        <div className="browser-tabs" role="tablist" aria-label="Открытые страницы">
          {sessions.map((item) => (
            <button key={item.session_id} type="button" role="tab" aria-selected={item.session_id === current} className="browser-tab" title={item.url} onClick={() => pickBrowser(item.session_id)}>
              <span>{item.title || item.url}</span>
            </button>
          ))}
        </div>
      )}
      <form
        className="browser-bar"
        onSubmit={(event) => {
          event.preventDefault();
          editing.current = false;
          if (address.trim()) void sendBrowserInput({ kind: 'navigate', url: address.trim() });
        }}
      >
        <button type="button" className="icon-button" title="Назад" aria-label="Назад" onClick={() => void sendBrowserInput({ kind: 'back' })}><ArrowLeft aria-hidden="true" /></button>
        <button type="button" className="icon-button" title="Вперёд" aria-label="Вперёд" onClick={() => void sendBrowserInput({ kind: 'forward' })}><ArrowRight aria-hidden="true" /></button>
        <button type="button" className="icon-button" title="Обновить" aria-label="Обновить" onClick={() => void sendBrowserInput({ kind: 'reload' })}><RotateCw aria-hidden="true" /></button>
        <input
          className="browser-address"
          aria-label="Адрес страницы"
          spellCheck={false}
          value={address}
          onFocus={() => { editing.current = true; }}
          onBlur={() => { editing.current = false; }}
          onChange={(event) => setAddress(event.target.value)}
        />
        {/^https?:\/\//i.test(frame?.url ?? '') && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(frame?.url ?? '') && (
          <button type="button" className="icon-button" title="Открыть в браузере по умолчанию" aria-label="Открыть в браузере по умолчанию" onClick={() => openExternal(frame!.url)}><ExternalLink aria-hidden="true" /></button>
        )}
        {current !== null && <button type="button" className="icon-button" title="Закрыть страницу" aria-label="Закрыть страницу" onClick={() => void closeBrowser(current)}><X aria-hidden="true" /></button>}
      </form>
      <div className="browser-devices" role="group" aria-label="Экран страницы">
        <button type="button" className="icon-button" disabled={!frame || before} aria-pressed={picking} title="Выбрать элемент" aria-label="Выбрать элемент" onClick={() => { setPicking(!picking); setSelector(''); }}><MousePointer2 /></button>
        <button type="button" className="icon-button" disabled={!frame} aria-pressed={before} title={before ? 'Закончить сравнение' : 'Запомнить вид до изменений'} aria-label="Сравнить до и после" onClick={capture}><Camera /></button>
        {DEVICES.map(([id, label, Icon]) => (
          <button key={id} type="button" className="icon-button" title={label} aria-label={label} aria-pressed={frame?.device === id} onClick={() => setBrowserDevice(id)}><Icon aria-hidden="true" /></button>
        ))}
        {(frame?.device === 'phone' || frame?.device === 'tablet') && (
          <button type="button" className="icon-button" title="Повернуть экран" aria-label="Повернуть экран" onClick={() => setBrowserDevice(frame.device, frame.width < frame.height)}><RotateCcwSquare aria-hidden="true" /></button>
        )}
        {frame && <span className="browser-size">{frame.width} × {frame.height}{scale > 0 && scale < 0.995 ? ` · ${Math.round(scale * 100)}%` : ''}</span>}
      </div>
      {selector && !before && (
        <button type="button" className="browser-selector" title={selector} aria-label={`Скопировать селектор ${selector}`} onClick={(event) => void copyText(selector, event, 'Селектор скопирован')}>
          <code dir="ltr">{selector}</code><Copy aria-hidden="true" />
        </button>
      )}
      {before && (
        <label className="browser-comparison">
          До<input type="range" aria-label="Граница сравнения" value={split} aria-valuetext={`До ${split}%, после ${100 - split}%`}
            onChange={(event) => setSplit(Number(event.target.value))} />После
        </label>
      )}
      <div ref={stage} className="browser-stage" tabIndex={0} role="application" aria-label="Страница в браузере" onKeyDown={(event) => void onKey(event)}>
        <div className="browser-snapshot" aria-hidden="true" hidden={!before} style={frameSize} data-device={frame?.device}>
          <canvas ref={snapshot} style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
          <span style={{ left: `${split}%` }} />
        </div>
        {frame ? (
          <img ref={picture}
            className="browser-frame"
            data-device={frame.device}
            style={frameSize}
            src={frame.src}
            alt={frame.title || frame.url}
            draggable={false}
            onMouseDown={(event) => {
              event.currentTarget.parentElement?.focus();
              if (picking || before) return;
              void sendBrowserInput({ kind: 'down', button: button(event), count: Math.min(event.detail || 1, 3), ...place(event) });
            }}
            onMouseUp={(event) => {
              if (before) return;
              if (picking) {
                if (event.button === 0) void sendBrowserInput({ kind: 'pick', ...place(event), width: frame.width, height: frame.height, url: frame.url }, { picked: setSelector });
                setPicking(false);
                return;
              }
              void sendBrowserInput({ kind: 'up', button: button(event), count: Math.min(event.detail || 1, 3), ...place(event) }); }}
            onMouseMove={picking || before ? undefined : onMove}
            onContextMenu={(event) => event.preventDefault()}
            onWheel={picking || before ? undefined : onWheel}
          />
        ) : (
          <div className="skeleton browser-skeleton" />
        )}
      </div>
      {error && <p className="muted browser-error">{error}</p>}
    </div>
  );
}
