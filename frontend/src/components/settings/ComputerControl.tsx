import { useEffect, useState } from 'react';
import { isLinux, isMac } from '../../lib/platform';
import { api } from '../../lib/api';
import { openPrivacySettings } from '../../lib/external';
import { confirmDialog } from '../../state/overlay';
import { Action, Section, Toggle, type Say } from './parts';

type ControlStatus = {
  enabled: boolean; screen_requests?: boolean; ok: boolean; platform?: string;
  accessibility?: boolean; screen_capture?: boolean; native_available?: boolean;
  elevated?: boolean; can_restart_elevated?: boolean;
};

function statusDetail(state: ControlStatus, linux: boolean): string {
  if (!state.ok) {
    if (state.native_available === false) return 'Модуль управления (agent-desktop) не найден в этой сборке.';
    if (linux && !state.accessibility) return 'Для доступа к интерфейсу в графическом сеансе нужны D-Bus и пакет at-spi2-core.';
    return 'Не хватает системных разрешений.';
  }
  if (isMac()) return `Системный доступ: интерфейс ${state.accessibility ? 'разрешён' : 'не разрешён'}, снимки ${state.screen_capture ? 'разрешены' : 'не разрешены'}.`;
  return 'Модуль управления готов к работе.';
}

export function ComputerControl({ say }: { say: Say }) {
  const [state, setState] = useState<ControlStatus | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<NonNullable<typeof state>>('/api/computer/status').then(setState).catch(() => setError('Не удалось проверить доступ')); }, []);
  const linux = isLinux() || state?.platform === 'linux';
  const hint = linux
    ? 'В Linux управление отдельным окном недоступно. Для управления всем экраном нужно отдельно разрешить запросы и подтвердить доступ в чате. В Wayland ввод и снимки экрана могут быть ограничены. Кнопка «Стоп» прерывает задачу.'
    : `Доступ к окну выдаётся один раз до конца хода. Докки может нажимать, вводить текст и передавать снимки окна модели. Снимки остаются в чате. Стрелка видна на миниатюре и на открытой части окна. ${isMac() ? 'В «Системных настройках» нужны разрешения «Универсальный доступ» и «Запись экрана».' : ''} Выключатель останавливает управление, кнопка «Стоп» в чате прерывает задачу.`;
  const consent = linux
    ? 'Докки сможет получать списки приложений, окон и дисплеев. Для ввода и передачи снимков всего экрана модели Докки отдельно запросит доступ в чате. Снимки останутся в чате.'
    : 'Докки один раз спросит доступ к выбранному окну до конца хода. Нажатия, ввод текста и передача снимков модели пройдут без повторных вопросов. Снимки останутся в чате.';
  return <Section title="Управление приложениями" hint={hint}>
    {error && <p role="status">{error}</p>}
    {state && <Toggle title="Разрешить Computer Use" detail={statusDetail(state, linux)} checked={state.enabled} save={async (enabled) => {
      if (enabled && !(await confirmDialog('Разрешить управление приложениями?', consent, 'Разрешить'))) throw new Error('Управление не включено');
      setState(await api('/api/computer/consent', { method: 'PUT', body: JSON.stringify({ enabled }) }));
    }} say={say} />}
    {state?.enabled && <Toggle title="Разрешить запросы на весь экран" detail="Докки отдельно спросит доступ в чате. Он разрешает управление мышью и клавиатурой и передачу модели снимков всего экрана до конца хода, максимум на 5 минут." checked={state.screen_requests === true} save={async (enabled) => {
      setState(await api('/api/computer/screen-requests', { method: 'PUT', body: JSON.stringify({ enabled }) }));
    }} say={say} />}
    {isMac() && state?.enabled && !state.accessibility && <Action title="Универсальный доступ" detail="Без него агент не видит и не нажимает элементы чужих приложений. Включите Докки в списке и перезапустите приложение." label="Открыть настройки" onClick={() => { openPrivacySettings('accessibility'); }} />}
    {isMac() && state?.enabled && !state.screen_capture && <Action title="Запись экрана" detail="Нужна для снимков окон. Включите Докки в списке и перезапустите приложение." label="Открыть настройки" onClick={() => { openPrivacySettings('screen_recording'); }} />}
    {state?.enabled && state.can_restart_elevated && <Action stack title="Окна с правами администратора" detail="Чтобы управлять окнами, запущенными от администратора, Докки нужны такие же права. При перезапуске Windows запросит подтверждение. Все действия агента будут выполняться с повышенными правами. Чтобы вернуться к обычным правам, закройте Докки и откройте снова." label="Перезапустить от администратора" onClick={async () => {
      if (!(await confirmDialog('Перезапустить Докки от администратора?', 'Окно закроется и откроется снова с правами администратора. Всё, что делает агент, будет выполняться с этими правами, поэтому подтверждайте его действия внимательно.', 'Перезапустить'))) return;
      try { await api('/api/computer/restart-elevated', { method: 'POST' }); } catch { setError('Не удалось запросить права администратора'); }
    }} />}
    {state?.elevated && <p role="status">Докки запущен с правами администратора: агент управляет и такими окнами.</p>}
  </Section>;
}

