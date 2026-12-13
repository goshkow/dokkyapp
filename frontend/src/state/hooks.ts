/* Связь разметки ответов с приложением: открытие файлов проекта, копирование кода, режим Докки (картинки, видео, файлы сайта). */
import { cloudFileUrl } from '../lib/cloud';
import { openInBrowserPanel } from './browser';
import { copyText } from '../lib/clipboard';
import { dokkyUiHooks } from '../lib/dokkyUi';
import { markdownHooks } from '../lib/markdown';
import { richHooks } from '../lib/rich';
import { streamHooks } from '../lib/streamMarkdown';
import { send } from './chat';
import { chat, followFeed } from './chatCore';
import { composer, focusComposer } from './composer';
import { confirmDialog, guarded, notify } from './overlay';
import { ui } from './ui';
import { view } from './view';
import { openImage } from './viewers';
import { post } from '../lib/api';

const development = (): boolean => ui.get().scope === 'development';

markdownHooks.richEnabled = () => !development();
markdownHooks.viewsEnabled = () => development();
markdownHooks.hasProject = development;
markdownHooks.openProjectFile = (path, action = 'open') => {
  const { chat: current, project } = view.get();
  if (!development() || !current) return;
  const request = (confirmed: boolean) => post<{ ok: boolean; confirm?: string; name?: string; folder?: string }>(`/api/chats/${current.id}/open-target`, { path, action, project_id: project?.id ?? null, confirmed });
  void guarded(async () => {
    const result = await request(false);
    // программу по ссылке из ответа запускаем только с согласия: имя ссылки может не совпадать с тем, что за ней
    if (!result.confirm) return;
    const ok = result.name
      ? await confirmDialog(`Запустить «${result.name}»?`, '', 'Запустить', result.folder)
      : await confirmDialog('Запустить программу?', result.confirm, 'Запустить');
    if (ok) await request(true);
  })();
};
markdownHooks.copy = (text, event, success) => copyText(text, event, success);
markdownHooks.openLink = (href) => {
  if (!development()) return false;
  void openInBrowserPanel(href, view.get().project?.id ?? null);
  return true;
};

richHooks.fileUrl = (file) => cloudFileUrl(file);
richHooks.openImage = (file, image) => openImage(file, cloudFileUrl(file) ?? image.currentSrc ?? image.src, image);

// после каждой порции текста лента следует за ответом, если читатель внизу
streamHooks.follow = () => followFeed();

// кнопка или продолжение в блоке ответа пишет в этот чат; набранное человеком не затирается
dokkyUiHooks.send = (text) => {
  const draft = composer.get();
  if (draft.text.trim() || draft.attachments.length) return notify('Отправьте или очистите набранное сообщение, потом нажмите ещё раз', true);
  composer.set({ text });
  if (chat.get().running) {
    focusComposer();
    return notify('Докки ещё отвечает: сообщение ждёт в поле ввода');
  }
  void guarded(send)();
};
dokkyUiHooks.notify = (text, error) => notify(text, error);
dokkyUiHooks.openLink = (href) => markdownHooks.openLink?.(href) ?? false;
