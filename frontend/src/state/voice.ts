import * as dictation from '../live/dictation.js';
import { view } from './view';
import { ui } from './ui';
import { osName } from '../lib/platform';
import { api, post } from '../lib/api';
import { readText, writeText } from '../lib/storage';
import { send } from './chat';
import { setStatus } from './chatCore';
import { composer } from './composer';
import { data, login } from './data';
import { confirmDialog, notify } from './overlay';

const MAX_RECORDING_MS = 295_000;

const access = async (path: string, init: RequestInit) => {
  const response = await fetch(path.replace('/api/dictation/', '/api/dokky/dictation/'), init);
  if (!response.ok) throw new Error('Модель диктовки недоступна');
  return response;
};

export function warmVoice() {
  const account = data.get().account;
  if (!account?.authenticated || account.internal_test || !account.user?.id) return;
  dictation.configure(access, account.user.id);
  void dictation.warm(true);
}

let session: { analyser: AnalyserNode | null; cancel(): void; stop(submit: boolean): void } | null = null;
let pending: AbortController | null = null;

const samples = new Uint8Array(1024);
export function voiceLevel(): number {
  const analyser = session?.analyser;
  if (!analyser) return 0;
  analyser.getByteTimeDomainData(samples);
  let energy = 0;
  for (const sample of samples) energy += (sample - 128) ** 2;
  const rms = Math.sqrt(energy / samples.length);
  return Math.min(1, Math.sqrt(Math.max(0, rms - 1) / 20));
}

const mimeFor = (): string => ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((type) => MediaRecorder.isTypeSupported?.(type)) ?? '';
const extensionFor = (mime: string): string => (mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm');

export function cancelVoice() {
  pending?.abort();
  pending = null;
  session?.cancel();
}
export const abortVoice = cancelVoice;
export function stopVoice(submit = false) { session?.stop(submit); }

export async function toggleVoice(): Promise<void> {
  if (session) return stopVoice();
  if (pending) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return notify('Голосовой ввод недоступен в этой среде', true);
  const account = data.get().account;
  const remote = !account?.internal_test;
  if (remote && !account?.authenticated) return login();
  const controller = pending = new AbortController();
  const { signal } = controller;
  const owner = account?.user?.id;
  const version = view.get().version;
  const scope = ui.get().scope;
  let currentSession: { cancel(): void } | undefined;
  const check = () => {
    if (owner !== data.get().account?.user?.id || version !== view.get().version || scope !== ui.get().scope) {
      if (pending === controller || session === currentSession) cancelVoice();
      dictation.configure(access, null);
    }
  };
  const unsubscribe = [data.subscribe(check), view.subscribe(check), ui.subscribe(check)];
  const cleanup = () => {
    unsubscribe.forEach((off) => off());
    if (pending === controller) pending = null;
  };
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let preview: dictation.Preview | undefined;
  let timer = 0;
  const release = () => {
    window.clearTimeout(timer);
    preview?.();
    stream?.getTracks().forEach((track) => track.stop());
    void context?.close().catch(() => undefined);
    cleanup();
  };
  try {
    const consent = remote
      ? { consented: readText('dokky-microphone-consent') === '1', model_status: 'installed' }
      : await api<{ consented: boolean; model_status: string }>('/api/speech/status');
    if (!consent.consented) {
      if (!await confirmDialog('Голосовой ввод', remote
        ? 'Сначала Докки попробует распознать речь на устройстве. Если это не получится, после остановки запись отправится в Докки для распознавания.'
        : 'Разрешите использовать микрофон для записи сообщения.', 'Разрешить') || signal.aborted) return;
      if (remote) writeText('dokky-microphone-consent', '1');
      else await post('/api/speech/consent', { consented: true });
    }
    if (signal.aborted) return;
    if (consent.model_status !== 'installed') return notify('Модуль распознавания речи не установлен', true);
    if (remote) warmVoice();
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (signal.aborted) { release(); return; }
    const draft = composer.get().text;
    const mime = mimeFor();
    const recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 48000 });
    const chunks: Blob[] = [];
    let stopping = false;
    let submit = false;
    let final: Promise<string> | undefined;
    let analyser: AnalyserNode | null = null;
    const reset = () => {
      release();
      if (session !== current) return;
      session = null;
      composer.set({ recording: false, transcribing: false, voicePreview: '' });
    };
    const current = {
      analyser,
      cancel() {
        controller.abort();
        if (recorder.state === 'recording') recorder.stop();
        reset();
        setStatus('Запись отменена');
      },
      stop(sendNow: boolean) {
        if (stopping || signal.aborted) return;
        stopping = true;
        submit = sendNow;
        final = preview?.finish(signal);
        if (recorder.state === 'recording') recorder.stop();
        stream?.getTracks().forEach((track) => track.stop());
        composer.set({ recording: false, transcribing: true });
        setStatus('Распознаю речь…');
      },
    };
    try {
      context = new AudioContext();
      void context.resume().catch(() => undefined);
      analyser = context.createAnalyser();
      analyser.fftSize = samples.length;
      const source = context.createMediaStreamSource(stream);
      source.connect(analyser);
      if (remote) preview = dictation.start({ api: access, source, context, paint(text) {
        if (!signal.aborted && session === current) composer.set({ voicePreview: text });
      } });
    } catch { /* при недоступном Web Audio остаётся полная запись */ }
    const started = Date.now();
    recorder.ondataavailable = ({ data }) => { if (!signal.aborted && data.size) chunks.push(data); };
    recorder.onerror = () => {
      if (session !== current) return;
      current.cancel();
      notify('Не удалось записать звук', true);
    };
    recorder.onstop = async () => {
      if (session !== current || signal.aborted) return;
      if (!stopping) current.stop(false);
      const seconds = Math.min(300, Math.max(1, Math.ceil((Date.now() - started) / 1000)));
      try {
        let text = (await final)?.trim();
        if (!text && !signal.aborted) {
          const type = recorder.mimeType || mime || 'audio/webm';
          const audio = new Blob(chunks, { type });
          if (!audio.size) throw new Error('Запись пуста');
          const body = new FormData();
          body.append(remote ? 'audio' : 'file', audio, 'voice.' + extensionFor(type));
          body.append('seconds', String(seconds));
          const result = await api<{text?: string; error?: string}>(remote ? '/api/dokky/cloud/speech/transcriptions' : '/api/speech/recording', { method: 'POST', body, signal });
          text = result.text?.trim();
          if (!text) throw new Error(result.error || 'Речь не распознана');
        }
        if (signal.aborted || session !== current) return;
        const before = composer.get().text;
        composer.set({ text: [before.trim(), text].filter(Boolean).join(' ') });
        reset();
        setStatus('Запись распознана');
        if (submit && before === draft) await send();
      } catch (error) {
        if (!signal.aborted) notify((error as Error).message || 'Не удалось распознать речь', true);
      } finally { if (session === current) reset(); }
    };
    recorder.start();
    currentSession = session = Object.assign(current, { analyser });
    pending = null;
    timer = window.setTimeout(() => current.stop(false), MAX_RECORDING_MS);
    composer.set({ recording: true, voicePreview: '' });
    setStatus('Идёт запись…');
  } catch {
    release();
    if (!signal.aborted) notify('Проверьте доступ к микрофону в настройках ' + osName(), true);
  } finally { if (pending === controller || signal.aborted) cleanup(); }
}
