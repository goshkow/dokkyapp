import { useConnection } from './connection';
import { surfaceShown, useSurface } from './surface';
import { useUi } from './ui';

/** Нет сети: строка стоит среди уведомлений всё время, пока нет связи, а не гаснет через несколько секунд. */
export function useOfflineNotice(): boolean {
  const online = useConnection();
  // в чате об этом уже говорит экран страницы сайта
  const scope = useUi((state) => state.scope);
  const covered = useSurface((state) => state.status === 'failed' && surfaceShown(state, scope));
  return !online && !covered;
}
