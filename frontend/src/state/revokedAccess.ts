import { choiceDialog, dialogs, notify } from './overlay';
import { loadRemote, reconnectRemote, remote, saveRemote } from './remoteControl';

const prompted = new Set<string>();

export function watchRevokedAccess(owner: string): () => void {
  let active = true;
  let loaded = false;
  const revoked = () => {
    const status = remote.get().status;
    return active && status?.enabled && status.state === 'revoked';
  };
  async function check() {
    if (!loaded || !revoked() || prompted.has(owner) || dialogs.get().current) return;
    prompted.add(owner);
    const answer = await choiceDialog(
      'Доступ к компьютеру отозван',
      'Снова разрешить управление с сайта и телефона? Выбранные чаты и накопившиеся сообщения синхронизируются. Если выбрать «Нет», доступ останется выключенным до включения в настройках.',
      'Да, включить', 'Нет', 'alternative',
    );
    if (!answer || !revoked()) return;
    try {
      if (answer === 'accept') await reconnectRemote();
      else await saveRemote({ enabled: false });
    } catch (error) {
      notify((error as Error).message || 'Не удалось изменить доступ. Попробуйте в настройках.', true);
    }
  }
  // отзыв может прийти уже после запуска, пока приложение подключается к сайту
  const onStatus = () => { loaded = true; void check(); };
  const unsubscribe = remote.subscribe(onStatus);
  const close = dialogs.subscribe(() => { void check(); });
  void loadRemote().then(onStatus).catch(() => undefined);
  return () => { active = false; unsubscribe(); close(); };
}
