import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DOKKY_UI_FENCE, dokkyUiAttach, onDokkyUiReady } from '../../lib/dokkyUi';
import type { Message } from '../../lib/journal';
import { renderMarkdown } from '../../lib/markdown';
import {
  cancelSettle, reconcileStreamNodes, renderStream, setShownLength, settleStream, waitStreamAnimations,
} from '../../lib/streamMarkdown';
import { acquireBody, bufferContent, dropBody, onStream, takeReplay } from '../../state/stream';

interface BodyNode extends HTMLDivElement {
  _mode?: 'stream' | 'static';
  _content?: string;
  _decorated?: string;
  _ui?: number;
}

interface Props {
  /** Номер сообщения или ключ строки журнала: по нему узел переезжает между лентой и журналом. */
  id: string;
  content: string;
  running: boolean;
  message?: Message;
  /** Подсветка кода только в готовых ответах; комментарии журнала идут без неё. */
  highlight?: boolean;
  variant?: 'message' | 'commentary';
  /** Готовый текст показан (поток дописан): можно показывать кнопки и вложения. */
  onSettled?: (settled: boolean) => void;
  /** Доработка готового текста (чипы источников); `decorateKey` перезапускает её при смене условий. */
  decorate?: (node: HTMLElement) => void;
  decorateKey?: string;
}

/** Тело ответа. Узел с текстом живёт в реестре и переезжает между лентой и журналом: напечатанное не пересоздаётся. */
export function AssistantBody({ id, content, running, message, highlight = true, variant = 'message', onSettled, decorate, decorateKey = '' }: Props) {
  const slot = useRef<HTMLDivElement>(null);
  const runningRef = useRef(running);
  const token = useRef(0);
  const report = useRef(onSettled);
  const source = useRef(message);
  const finish = useRef(decorate);
  report.current = onSettled;
  // блок OpenUI в готовом ответе, открытом до загрузки хоста блоков: после загрузки собираем текст заново
  const [ui, setUi] = useState(0);
  const waitsUi = DOKKY_UI_FENCE.test(content);
  useEffect(() => (waitsUi ? onDokkyUiReady(() => setUi((value) => value + 1)) : undefined), [waitsUi]);
  source.current = message;
  finish.current = decorate;
  runningRef.current = running;

  // узел из реестра встаёт на место; уходит со страницы, но остаётся жить, пока идёт ответ
  useLayoutEffect(() => {
    const node = acquireBody(id) as BodyNode;
    slot.current?.appendChild(node);
    return () => {
      node.remove();
      if (!runningRef.current) dropBody(id);
    };
  }, [id]);

  useLayoutEffect(() => {
    const node = acquireBody(id) as BodyNode;
    node.classList.toggle('journal-commentary', variant === 'commentary');
    const mine = ++token.current;
    // готовый ответ, пришедший в это окно вживую, печатается так же, как поток, и сразу завершается
    const replay = !running && !node._mode && takeReplay(id);
    if (running || replay) {
      cancelSettle(node);
      report.current?.(false);
      const buffered = bufferContent(id);
      if (node._mode !== 'stream') {
        node._mode = 'stream';
        // уже полученный сервером текст показывается сразу, дальше идёт плавная печать
        if (!replay && !takeReplay(id) && content && node.childNodes.length === 0) {
          renderMarkdown(node, content, false, { message: source.current, streaming: true });
          setShownLength(node, content.length);
        }
      }
      renderStream(node, buffered !== undefined && buffered.length >= content.length ? buffered : content);
      if (!replay) return onStream(id, (text) => renderStream(node, text));
    }
    if (node._mode === 'stream') {
      // ответ завершён: дописать то, что печатается, и заменить итоговой разметкой в том же узле
      settleStream(node, async () => {
        await waitStreamAnimations(node);
        if (token.current !== mine || !node.isConnected) return;
        const draft = document.createElement('div');
        renderMarkdown(draft, content, highlight, { message: source.current, owner: node });
        reconcileStreamNodes(node, draft);
        dokkyUiAttach(node);
        node._mode = 'static';
        node._content = content;
        node._decorated = decorateKey;
        node._ui = ui;
        finish.current?.(node);
        report.current?.(true);
      });
      return () => cancelSettle(node);
    }
    if (node._content !== content || node._mode !== 'static' || node._decorated !== decorateKey || node._ui !== ui) {
      renderMarkdown(node, content, highlight, { message: source.current });
      node._ui = ui;
      node._mode = 'static';
      node._content = content;
      node._decorated = decorateKey;
      setShownLength(node, content.length);
      finish.current?.(node);
    }
    report.current?.(true);
    return undefined;
  }, [id, content, running, highlight, variant, decorateKey, ui]);

  return <div className="message-body-slot" ref={slot} />;
}

export const UserMeasurements = createContext<Set<() => boolean> | null>(null);

/** Сообщение пользователя: обычный текст без разметки. Длинное показывает семь строк и раскрывается нажатием. */
export function UserBody({ content }: { content: string }) {
  const pending = useContext(UserMeasurements);
  const copy = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const node = copy.current!;
    const measure = () => {
      const line = parseFloat(getComputedStyle(node).lineHeight);
      // одну лишнюю строку прятать незачем: кнопка заняла бы столько же места
      const next = node.scrollHeight > line * 8 + 1;
      setLong(next);
      return next !== long;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    pending?.add(measure);
    return () => { observer.disconnect(); pending?.delete(measure); };
  }, [content, pending]);
  const folded = long && !expanded;
  return (
    <div
      className={`message-body selectable user-copy${folded ? ' folded' : ''}`}
      onClick={folded ? () => { if (!window.getSelection()?.toString()) setExpanded(true); } : undefined}
    >
      <div ref={copy} className="user-text">{content}</div>
      {long && (
        <button type="button" className="user-more" aria-expanded={expanded} onClick={(event) => { event.stopPropagation(); setExpanded(!expanded); }}>
          {expanded ? 'Свернуть' : 'Показать полностью'}
        </button>
      )}
    </div>
  );
}
