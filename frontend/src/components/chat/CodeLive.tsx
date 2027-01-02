import { AudioLines, Captions, Mic, MicOff, PhoneOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { confirmDialog, notify } from '../../state/overlay';
import { readText, writeText } from '../../lib/storage';
import { data } from '../../state/data';
import { view } from '../../state/view';
import { chat, isDevelopment } from '../../state/chatCore';
import { composer } from '../../state/composer';
import { sendLocal, stopRun } from '../../state/chat';
import { enqueueDraft } from '../../state/queue';
import { onVoiceStage } from '../../state/liveProgress';
import { requireDeveloper } from '../../state/access';
import type { CodeCommand } from '../../live/channel';

function anchor() {
  const version = view.get().version;
  const owner = data.get().account?.user?.id;
  return () => Boolean(owner && owner === data.get().account?.user?.id && view.get().version === version
    && view.get().page === 'chat' && isDevelopment());
}

export function LiveButton({ start }: { start: (current: () => boolean) => void }) {
  const [busy, setBusy] = useState(false);
  async function connect() {
    if (busy || !requireDeveloper()) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode || !window.AudioContext) {
      notify('На этом устройстве недоступен голосовой разговор', true);
      return;
    }
    const current = anchor();
    setBusy(true);
    try {
      if (readText('dokky-code-live-consent') !== '1') {
        if (!await confirmDialog('Докки Live', 'Голос передаётся в Докки. Ваши просьбы запускают задачи в этом чате с выбранными разрешениями. Завершение разговора отключит микрофон, работа продолжится.', 'Начать разговор')) return;
        writeText('dokky-code-live-consent', '1');
      }
      if (current() && !composer.get().recording && !composer.get().transcribing) start(current);
    } finally { setBusy(false); }
  }
  return <button type="button" id="code-live-start" className="composer-icon code-live-start" disabled={busy}
    title="Докки Live" aria-label="Начать голосовой разговор" onClick={() => void connect()}>
    <AudioLines aria-hidden="true" />
  </button>;
}

export function CodeLive({ current, close }: { current: () => boolean; close: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const dialog = panel.current!;
    const controller = new AbortController();
    const { signal } = controller;
    const valid = () => !signal.aborted && current();
    const stop = () => { controller.abort(); closeRef.current(); };
    const seen = new Set<string>();
    let owned = false;
    let progress: ((stage: string) => void) | undefined;
    let previous = '';
    const off = onVoiceStage((stage) => {
      if (!valid() || !owned || stage === previous) return;
      previous = stage;
      progress?.(stage);
      if (['finished', 'failed', 'stopped'].includes(stage)) owned = false;
    });
    async function task(event: CodeCommand, report: (stage: string) => void) {
      if (!valid() || !event.id || seen.has(event.id)) return;
      seen.add(event.id);
      if (event.action === 'cancel') {
        if (!owned || !chat.get().running) return report('blocked');
        progress = report;
        await stopRun();
        return;
      }
      const input = composer.get();
      const text = event.question?.trim();
      if (event.action !== 'task' || !text || text.length > 4000 || input.text || input.attachments.length
        || input.skills.length || input.uploads.length || input.recording || input.transcribing
        || chat.get().requests.length || chat.get().stopping || chat.get().reasoningBusy || !requireDeveloper()) {
        report('blocked');
        return;
      }
      previous = '';
      progress = report;
      composer.set({ text });
      if (chat.get().running) {
        owned = true;
        const queued = await enqueueDraft({ immediate: true });
        if (valid()) report(queued ? 'queued' : 'blocked');
      } else {
        owned = true;
        await sendLocal();
        if (valid() && progress === report && owned && !chat.get().running) {
          owned = false;
          report('blocked');
        }
      }
    }
    const check = () => { if (!valid()) stop(); };
    const unsubscribe = [view.subscribe(check), data.subscribe(check)];
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        stop();
      }
    };
    window.addEventListener('keydown', escape, { capture: true, signal });
    void import('../../live/channel.js').then(({ open }) => {
      if (!valid()) return;
      return open({ dialog, signal, current: valid, closed: stop, notify: (message) => notify(message, true),
        onCode: (event, report) => void task(event, report).catch(() => { if (valid()) report('blocked'); }) });
    }).catch(() => { if (valid()) { notify('Не удалось запустить Докки Live', true); stop(); } });
    return () => { off(); unsubscribe.forEach((fn) => fn()); controller.abort(); };
  }, [current]);
  return <div ref={panel} className="code-live" role="group" aria-label="Докки Live">
    <canvas aria-hidden="true" />
    <div className="code-live-copy">
      <div className="code-live-heading">Докки Live <time>00:00</time></div>
      <span role="status"><span data-phase="">Подключаюсь</span></span>
    </div>
    <button type="button" data-cc="" className="composer-icon" aria-label="Субтитры" aria-pressed="false"><Captions /></button>
    <button type="button" data-mic="" className="composer-icon" aria-label="Выключить микрофон"><Mic /><MicOff /></button>
    <button type="button" data-finish="" className="composer-icon" aria-label="Завершить разговор" onClick={close}><PhoneOff /></button>
    <div className="live-caption" hidden />
    <button type="button" data-stop-search="" hidden disabled>Остановить поиск</button>
  </div>;
}
