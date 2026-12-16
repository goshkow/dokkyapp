import { MessageBlocks, type Block } from './MessageBlocks';
import { ChevronLeft, ChevronRight, Smartphone } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { copyText } from '../../lib/clipboard';
import { attachCitations } from '../../lib/citations';
import type { CloudFile } from '../../lib/cloud';
import type { Message } from '../../lib/journal';
import { chat, releaseFeed } from '../../state/chatCore';
import { editMessage } from '../../state/chat';
import { useSourcesMode } from '../../state/cloudPrefs';
import { guarded, notify } from '../../state/overlay';
import { PLACEHOLDER_TEXTS } from '../../state/composer';
import { forkChat, togglePin } from '../../state/actions';
import { useUi } from '../../state/ui';
import { useView } from '../../state/view';
import { hasReplay } from '../../state/stream';
import { openSources } from '../../state/viewers';
import type { Attachment } from '../../state/chatTypes';
import { ExpertLabel } from '../ui/ExpertLabel';
import { useChat } from '../../state/chatCore';
import { ActionGlyph } from '../ui/ActionGlyph';
import { CloudSources, MessageAttachments, MessageProgress } from './CloudExtras';
import { AssistantBody, UserBody } from './MessageBody';

interface Variant {
  root: string;
  key: string;
  index: number;
  ids: string[];
}

/** Форк и закрепление чата прямо из ответа. Форк есть только у чатов этого компьютера. */
function ChatActions({ message }: { message: Message }) {
  const development = useUi((state) => state.scope === 'development');
  const current = useView((state) => state.chat);
  const [busy, setBusy] = useState(false);
  if (!current) return null;
  const pinned = Boolean(current.pinned);
  const label = pinned ? 'Открепить чат' : 'Закрепить чат';
  const fork = async () => {
    setBusy(true);
    try {
      await forkChat(current, message.id);
    } catch (error) {
      notify((error as Error).message || 'Не удалось сделать форк', true);
    }
    setBusy(false);
  };
  return (
    <>
      {development && (
        <button type="button" className="action-button" title="Форк: продолжить отсюда в новом чате" aria-label="Форк чата с этого ответа" disabled={busy} onClick={() => void fork()}>
          <ActionGlyph name="fork" />
        </button>
      )}
      <button type="button" className={`action-button${pinned ? ' is-on' : ''}`} title={label} aria-label={label} aria-pressed={pinned} onClick={guarded(() => togglePin(current))}>
        <ActionGlyph name="pin" />
      </button>
    </>
  );
}

function Actions({ message, editable, variant }: { message: Message; editable: boolean; variant?: Variant }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const user = message.role === 'user';
  const select = (index: number) => {
    if (!variant) return;
    releaseFeed();
    chat.set({ variants: { ...chat.get().variants, [variant.key]: variant.ids[index] as string } });
  };
  return (
    <div className="message-actions">
      {variant && (
        <span className="cloud-variants" role="group" aria-label="Варианты ответа">
          <button type="button" className="icon-button" title="Предыдущий вариант" aria-label="Предыдущий вариант" disabled={variant.index === 0} onClick={() => select(variant.index - 1)}><ChevronLeft aria-hidden="true" /></button>
          <span>{variant.index + 1} / {variant.ids.length}</span>
          <button type="button" className="icon-button" title="Следующий вариант" aria-label="Следующий вариант" disabled={variant.index === variant.ids.length - 1} onClick={() => select(variant.index + 1)}><ChevronRight aria-hidden="true" /></button>
        </span>
      )}
      <button type="button" className={`action-button${copied ? ' is-done' : ''}`} title={user ? 'Скопировать сообщение' : 'Скопировать ответ'} aria-label={copied ? 'Скопировано' : user ? 'Скопировать сообщение' : 'Скопировать ответ'} onClick={(event) => void copyText(message.content, event, 'Сообщение скопировано').then(setCopied)}>
        <ActionGlyph name={copied ? 'done' : 'copy'} />
      </button>
      {user && editable && (
        <button type="button" className="action-button" title="Изменить сообщение" aria-label="Изменить сообщение" onClick={guarded(() => editMessage(message))}>
          <ActionGlyph name="edit" />
        </button>
      )}
      {!user && <ChatActions message={message} />}
    </div>
  );
}

/** Вложения локального режима приводятся к виду плиток: картинка по ссылке содержимого, остальное - подпись. */
function localFiles(items: unknown[]): CloudFile[] {
  return (items as Attachment[]).map((item) => ({
    id: String(item.id),
    name: item.original_name ?? item.name ?? 'Вложение',
    media_type: item.media_type ?? item.mime_type ?? (item.preview ? 'image/*' : ''),
    viewer_url: item.preview ?? `/api/attachments/${item.id}/content`,
    local: true,
  }));
}

export const MessageItem = memo(function MessageItem({ message, isNew }: { message: Message; isNew: boolean }) {
  const development = useUi((state) => state.scope === 'development');
  const sources = useSourcesMode();
  const metadata = message.metadata ?? {};
  const user = message.role === 'user';
  const running = !user && metadata.status === 'running';
  const liveExpert = useChat((s) => running && s.coding?.reasoning_mode === 'expert');
  // ответ, который сейчас допечатается (`hasReplay`), не показывает кнопки до конца печати
  const [settled, setSettled] = useState(!running && !hasReplay(String(message.id)));
  const id = String(message.id);
  const pending = id.startsWith('pending');
  const citations = (message.citations ?? []) as unknown[];
  const inline = !development && !user && (sources === 'both' || sources === 'inline') && citations.length > 0;
  const decorate = useCallback((node: HTMLElement) => {
    if (inline) attachCitations(node, message, { open: openSources });
  }, [inline, message]);
  const files = useMemo(() => (development && user && message.attachments?.length ? localFiles(message.attachments) : undefined), [development, user, message.attachments]);
  // подпись, которую поле ставит за пустой текст с вложениями: плитки говорят то же самое
  const caption = user && Boolean(files) && PLACEHOLDER_TEXTS.includes(message.content);
  const failed = metadata.status === 'failed' && !message.content && !metadata.events?.length;
  const variant = metadata.cloud_variant as Variant | undefined;
  const cloudAssistant = !development && !user;
  return (
    <section className={`turn-message ${message.role}${isNew ? ' is-new' : ''}`} data-message-id={id}>
      {cloudAssistant && !running && !pending && <MessageProgress message={message} />}
      {development && user && metadata.origin === 'remote' && <span className="message-origin"><Smartphone aria-hidden="true" />С телефона</span>}
      {user && (files || message.attachments?.length) ? <MessageAttachments message={message} files={files} /> : null}
      {failed ? (
        <p className="error-detail">Ответ прерван. Повторите запрос.</p>
      ) : caption ? null : message.content || (cloudAssistant && message.attachments?.length) ? (
        <article className={`message ${message.role}${running || !settled ? ' streaming' : ''}`}>
          {development && !user && (metadata.agent_role === 'expert' || liveExpert) && <div className="expert-byline"><ExpertLabel /></div>}
          {user ? (
            <UserBody content={message.content} />
          ) : (
            <AssistantBody
              id={id}
              content={message.content}
              running={running}
              message={message}
              onSettled={setSettled}
              decorate={decorate}
              decorateKey={inline ? `i${citations.length}` : ''}
            />
          )}
          {cloudAssistant && settled && !running && <MessageBlocks blocks={metadata.cloud_blocks as Block[] | undefined} />}
          {cloudAssistant && settled && !running && <MessageAttachments message={message} />}
          {!running && settled && !pending && <Actions message={message} editable variant={variant} />}
          {!running && settled && pending && user && <Actions message={message} editable={false} />}
        </article>
      ) : null}
      {cloudAssistant && settled && !running && !pending && (sources === 'both' || sources === 'end') && <CloudSources citations={citations} />}
    </section>
  );
});
