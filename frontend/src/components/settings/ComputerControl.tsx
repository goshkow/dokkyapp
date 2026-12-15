import { useEffect, useState } from 'react';
import { isMac } from '../../lib/platform';
import { api } from '../../lib/api';
import { openPrivacySettings } from '../../lib/external';
import { confirmDialog } from '../../state/overlay';
import { Action, Section, Toggle, type Say } from './parts';

export function ComputerControl({ say }: { say: Say }) {
  const [state, setState] = useState<{ enabled: boolean; screen_requests?: boolean; ok: boolean; accessibility?: boolean; screen_capture?: boolean; native_available?: boolean; elevated?: boolean; can_restart_elevated?: boolean } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<NonNullable<typeof state>>('/api/computer/status').then(setState).catch(() => setError('Не удалось проверить доступ')); }, []);
  return <Section title="Управление приложениями" hint={`Доступ к окну выдаётся один раз до конца хода. Докки может нажимать, вводить текст и передавать снимки окна модели. Снимки остаются в чате. Стрелка видна на миниатюре и на открытой части окна. ${isMac() ? 'В «Системных настройках» нужны разрешения «Универсальный доступ» и «Запись экрана».' : ''} Выключатель останавливает управление, кнопка «Стоп» в чате прерывает задачу.`}>
    {error && <p role="status">{error}</p>}
    {state && <Toggle title="Разрешить Computer Use" detail={state.ok ? (isMac() ? `Системный доступ: интерфейс ${state.accessibility ? 'разрешён' : 'не разрешён'}, снимки ${state.screen_capture ? 'разрешены' : 'не разрешены'}.` : 'Модуль управления готов к работе.') : state.native_available === false ? 'Модуль управления (agent-desktop) не найден в этой сборке.' : 'Не хватает системных разрешений.'} checked={state.enabled} save={async (enabled) => {
      if (enabled && !(await confirmDialog('Разрешить управление приложениями?', 'Докки один раз спросит доступ к выбранному окну до конца хода. Нажатия, ввод текста и передача снимков модели пройдут без повторных вопросов. Снимки останутся в чате.', 'Разрешить'))) throw new Error('Управление не включено');
      setState(await api('/api/computer/consent', { method: 'PUT', body: JSON.stringify({ enabled }) }));
    }} say={say} />}
    {state?.enabled && <Toggle title="Разрешить запросы на весь экран" detail="Докки отдельно спросит доступ в чате. Он разрешает управление мышью и клавиатурой и передачу модели снимков всего экрана до конца хода, максимум на 5 минут." checked={state.screen_requests === true} save={async (enabled) => {
      setState(await api('/api/computer/screen-requests', { method: 'PUT', body: JSON.stringify({ enabled }) }));
    }} say={say} />}
    {isMac() && state?.enabled && !state.accessibility && <Action title="Универсальный доступ" detail="Без него агент не видит и не нажимает элементы чужих приложений. Включите Докки в списке и перезапустите приложение." label="Открыть настройки" onClick={() => { openPrivacySettings('accessibility'); }} />}
    {isMac() && state?.enabled && !state.screen_capture && <Action title="Запись экрана" detail="Нужна для снимков окон. Включите Докки в списке и перезапустите приложение." label="Открыть настройки" onClick={() => { openPrivacySettings('screen_recording'); }} />}
    {state?.enabled && state.can_restart_elevated && <Action title="Окна с правами администратора" detail="Обычное приложение не может управлять окнами, запущенными от администратора (установщики, диспетчер задач, службы). Докки перезапустится с правами администратора, система спросит подтверждение. После этого агент управляет и такими окнами; закройте Докки и откройте снова, чтобы вернуться к обычным правам." label="Перезапустить от администратора" onClick={async () => {
      if (!(await confirmDialog('Перезапустить Докки от администратора?', 'Окно закроется и откроется снова с правами администратора. Всё, что делает агент, будет выполняться с этими правами, поэтому подтверждайте его действия внимательно.', 'Перезапустить'))) return;
      try { await api('/api/computer/restart-elevated', { method: 'POST' }); } catch { setError('Не удалось запросить права администратора'); }
    }} />}
    {state?.elevated && <p role="status">Докки запущен с правами администратора: агент управляет и такими окнами.</p>}
  </Section>;
}

