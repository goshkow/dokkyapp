import { MousePointer2 } from 'lucide-react';
import { useState } from 'react';
import { actionText, journalLiveLabel, type ActionEvent, type JournalEntry } from '../../lib/journal';
import { notify } from '../../state/overlay';

interface Point { x: number; y: number; key: string; pending: boolean }
interface ComputerState { app: string; steps: number; current: string; image: string; point?: Point; screen?: boolean }
interface Bounds { x: number; y: number; width: number; height: number }
const WINDOW: Bounds = { x: 0, y: 0, width: 1000, height: 1000 };

function marker(event: ActionEvent, key: string, area?: Bounds): Point | undefined {
  const { x, y } = event.data?.arguments ?? event.data?.args ?? {};
  const pending = event.event === 'tool.call';
  if (!area || (!pending && event.data?.result?.ok !== true) || typeof x !== 'number' || typeof y !== 'number'
    || !Number.isInteger(x) || !Number.isInteger(y) || ![area.x, area.y, area.width, area.height].every(Number.isFinite)
    || area.width <= 0 || area.height <= 0) return;
  const left = (x - area.x) / area.width;
  const top = (y - area.y) / area.height;
  if (left < 0 || top < 0 || left >= 1 || top >= 1) return;
  return { x: left * 100, y: top * 100, key, pending };
}

export function computerState(entries: JournalEntry[]): ComputerState | null {
  let state: ComputerState | null = null;
  let frame: string | undefined;
  let display: Bounds | undefined;
  for (const entry of entries) {
    const event = entry.event as ActionEvent | undefined;
    if (entry.type !== 'action' || event?.data?.name !== 'computer.use') continue;
    const args = event.data.arguments ?? event.data.args ?? {};
    const command = String(args.command ?? '');
    const result = event.data.result;
    const data = result?.data as { image_url?: unknown; window_id?: unknown; screen_bounds?: Bounds } | undefined;
    const app = typeof args.app === 'string' ? args.app.trim() : '';
    state ??= { app: '', steps: 0, current: '', image: '' };
    state.steps++;
    state.current = event.event === 'tool.call' ? journalLiveLabel(event) : actionText(event);
    const nativeAction = command === 'native-click' || command === 'native-fill';
    const newTarget = command.startsWith('native-') && !nativeAction;
    if (newTarget || command === 'screen-view' || command === 'screenshot' ||
        (nativeAction && (!frame || args.window_id !== frame || app !== state.app)) ||
        (app && app !== state.app && !state.screen)) {
      state.image = '';
      state.app = '';
      delete state.screen;
      frame = undefined;
      display = undefined;
    }
    delete state.point;
    if (app) state.app = app;
    if (result?.ok === false) {
      state = null;
      frame = undefined;
      display = undefined;
      continue;
    }
    if ((command === 'screen-view' || command === 'native-screen') && result?.ok) state.screen = true;
    if (['native-view', 'screen-view', 'screenshot'].includes(command) && result?.ok === true &&
        typeof data?.image_url === 'string' && /^\/api\/attachments\/[1-9]\d*\/content$/.test(data.image_url)) {
      state.image = data.image_url;
      if (command === 'native-view' && typeof data.window_id === 'string') frame = data.window_id;
      if (command === 'screen-view') display = data.screen_bounds;
    }
    if (!state.image) continue;
    if (nativeAction && frame) state.point = marker(event, entry.key, WINDOW);
    if (display && ['mouse-click', 'mouse-move', 'mouse-wheel', 'hover'].includes(command)) {
      state.point = marker(event, entry.key, display);
    }
  }
  return state;
}

function Thumbnail({ state }: { state: ComputerState }) {
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState('');
  const [failed, setFailed] = useState('');
  const { image, point, app } = state;
  if (failed === image) return <span className="computer-missing">Снимок недоступен</span>;
  const label = expanded ? 'Уменьшить снимок' : 'Увеличить снимок';
  return (
    <button className="computer-thumbnail" type="button" aria-label={label} title={label}
      aria-expanded={expanded} aria-busy={loaded !== image} onClick={() => setExpanded(!expanded)}>
      <img key={image} className="computer-live-shot" src={image} draggable={false} onLoad={() => setLoaded(image)} onError={() => setFailed(image)}
        alt={state.screen ? 'Снимок экрана' : app ? `Окно ${app}` : 'Окно приложения'} />
      {point && loaded === image && <span className={point.pending ? 'computer-point pending' : 'computer-point'}
        key={point.key} aria-hidden="true" style={{ left: `${point.x}%`, top: `${point.y}%` }}>
        <svg width="16" height="16" viewBox="0 0 20 20"
          style={{ transform: `scale(${point.x > 80 ? -1 : 1}, ${point.y > 80 ? -1 : 1})` }}>
          <path d="M0 2C-.5 .4 .4 -.5 2 0L18 7C19.5 7.6 19.5 9 18 9.5L11.6 11.4 9.5 18C9 19.5 7.6 19.5 7 18Z"
            fill="#267cff" stroke="white" strokeWidth="3" strokeLinejoin="round" paintOrder="stroke" />
        </svg>
      </span>}
    </button>
  );
}

export function ComputerLive({ state }: { state: ComputerState }) {
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    setStopping(true);
    try {
      const { stopRun } = await import('../../state/chat');
      await stopRun();
    } catch (error) {
      setStopping(false);
      notify((error as Error).message || 'Не удалось остановить работу', true);
    }
  };
  const target = state.screen ? 'Докки управляет экраном' : state.app ? `Докки работает в ${state.app}` : 'Докки работает с приложением';
  return (
    <div className="computer-live">
      <div className="computer-live-copy" role="status" aria-live="polite">
        <b><MousePointer2 size={13} aria-hidden="true" />{target}</b>
        <span title={state.current}>{state.current}{state.steps > 1 ? ` · шагов: ${state.steps}` : ''}</span>
      </div>
      <button type="button" className="command-stop" disabled={stopping} onClick={() => void stop()} title="Остановить работу агента">
        <span className="command-stop-mark" aria-hidden="true" />{stopping ? 'Останавливаю…' : 'Остановить'}
      </button>
      {state.image && <Thumbnail state={state} />}
    </div>
  );
}
