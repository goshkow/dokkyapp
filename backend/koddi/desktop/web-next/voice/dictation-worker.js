'use strict';

// TinyASR c2e03f2 и Silero VAD - лицензии в dictation-licenses.txt
const decoder = new TextDecoder('utf-8', {fatal: true});
const frameSamples = 16000;
let wasm = null;
let model = 0;
let lid = 0;
const probeSamples = frameSamples * 8;
let active = null;

function copyIn(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw Error();
  const ptr = wasm.tinyasr_alloc(bytes.length);
  if (!ptr) throw Error();
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  return [ptr, bytes.length];
}

function releaseSession() {
  const session = active;
  active = null;
  if (!session) return;
  try {
    wasm.tinyasr_session_free(session.ptr);
  } finally {
    session.probe?.fill(0);
    if (session.audio) {
      new Uint8Array(wasm.memory.buffer, session.audio, frameSamples * 4).fill(0);
      wasm.tinyasr_dealloc(session.audio, frameSamples * 4);
    }
  }
}

async function unpack(input, digest, compressed) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== digest) throw Error();
  if (!compressed) return input;
  const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function init(input) {
  releaseSession();
  if (lid) wasm.tinylid_free(lid);
  lid = 0;
  if (model) wasm.tinyasr_free(model);
  model = 0;
  wasm = null;
  const module = new WebAssembly.Module(await unpack(input.wasm, input.hashes[0], false));
  const imports = WebAssembly.Module.imports(module);
  if (imports.length !== 1 || imports[0].module !== 'env' || imports[0].name !== 'now' ||
      imports[0].kind !== 'function') throw Error();
  wasm = new WebAssembly.Instance(module, {env: {now: () => performance.now() / 1000}}).exports;
  if (wasm.tinyasr_version() !== 10) throw Error();
  let asr, vad, languages, paragraph;
  try {
    asr = copyIn(await unpack(input.asr, input.hashes[1], true));
    vad = copyIn(await unpack(input.vad, input.hashes[2], true));
    model = wasm.tinyasr_load(...asr, ...vad, 0, 0);
    if (!model) throw Error();
    if (input.languages && input.paragraph) {
      languages = copyIn(await unpack(input.languages, input.hashes[3], true));
      paragraph = copyIn(await unpack(input.paragraph, input.hashes[4], true));
      lid = wasm.tinylid_load(...languages);
      if (!lid || wasm.tinylid_set_vad(lid, ...vad) !== 0 ||
          !wasm.tinyasr_set_para(model, ...paragraph, 0, 0)) throw Error();
    }
  } finally {
    if (languages) wasm.tinyasr_dealloc(...languages);
    if (paragraph) wasm.tinyasr_dealloc(...paragraph);
    if (asr) wasm.tinyasr_dealloc(...asr);
    if (vad) wasm.tinyasr_dealloc(...vad);
  }
  self.postMessage({type: 'ready'});
}

function start(id, lang) {
  if (!model || !Number.isSafeInteger(id) || !['ru', 'en', 'uk'].includes(lang)) throw Error();
  if (active?.id === id) return;
  releaseSession();
  const language = copyIn(new TextEncoder().encode(lang + '\0'));
  try {
    // часы в секундах позволяют TinyASR пропускать лишние проходы на слабом устройстве
    const ptr = wasm.tinyasr_session_new(model, language[0], wasm.tinyasr_clock(), 4, 0, 0, 0);
    if (!ptr) throw Error();
    active = {id, ptr, lang, audio: 0, committed: [], hypothesis: [], shown: '',
      probe: lid ? new Float32Array(probeSamples) : null, heard: 0, confirmed: false};
    if (lang === 'ru') {
      // тот же словарь, что у серверного обработчика
      const names = copyIn(new TextEncoder().encode('Докки GitHub Telegram OpenRouter\0'));
      try { wasm.tinyasr_session_set_context(ptr, names[0], 0, 0, 1.5); }
      finally { wasm.tinyasr_dealloc(...names); }
    }
    active.audio = wasm.tinyasr_alloc(frameSamples * 4);
    if (!active.audio) throw Error();
  } finally {
    wasm.tinyasr_dealloc(...language);
  }
}

function readEvents(session, ptr) {
  if (!ptr) throw Error();
  // строка результата принадлежит сессии и живёт только до следующего вызова
  const memory = new Uint8Array(wasm.memory.buffer);
  const end = memory.indexOf(0, ptr);
  if (end < ptr) throw Error();
  const events = JSON.parse(decoder.decode(memory.subarray(ptr, end)));
  for (const event of events) {
    if (event.type === 'commit' || event.type === 'replace') {
      if (event.type === 'replace') session.committed.length = 0;
      session.committed.push(...event.words);
      session.hypothesis = [];
    } else if (event.type === 'partial') {
      // хвост продолжает уточнённую часть фразы, не ждём следующего слова
      const words = event.open.concat(event.tail);
      const last = words[words.length - 1];
      // на одном 40-мс кадре в конце фразы часто угадывается ещё не произнесённое слово
      if (words.length > 1 && last.end - last.start <= 0.041) words.pop();
      session.hypothesis = words;
    }
  }
  return events.length > 0;
}

function render(words) {
  let text = '';
  for (const word of words) {
    if (text && !word.join && !text.endsWith('\n')) text += ' ';
    text += word.text;
  }
  return text.trim();
}

// проверяем язык среди всех языков TinyLID. ограничение тремя дало бы ложную уверенность
function checkLanguage(session) {
  const size = session.heard * 4;
  const ptr = wasm.tinyasr_alloc(size + 36);
  if (!ptr) throw Error();
  try {
    new Float32Array(wasm.memory.buffer, ptr, session.heard).set(session.probe.subarray(0, session.heard));
    const out = ptr + size;
    const ok = wasm.tinylid_detect(lid, ptr, session.heard, 0, out, 32, out + 32);
    if (ok !== 1) return;
    const bytes = new Uint8Array(wasm.memory.buffer, out, 32);
    const score = new DataView(wasm.memory.buffer).getFloat32(out + 32, true);
    session.confirmed = score >= 0.6 && decoder.decode(bytes.subarray(0, bytes.indexOf(0))) === session.lang;
  } finally {
    new Uint8Array(wasm.memory.buffer, ptr, size + 36).fill(0);
    wasm.tinyasr_dealloc(ptr, size + 36);
  }
}

function collectLanguage(session, pcm) {
  if (!session.probe || session.confirmed || session.heard >= probeSamples) return;
  const before = session.heard;
  const count = Math.min(pcm.length, probeSamples - before);
  session.probe.set(pcm.subarray(0, count), before);
  session.heard += count;
  // короткая проба во время речи. при сомнении проверим на большем фрагменте
  const threshold = 3200 * 16;
  if ((before < threshold && session.heard >= threshold) || session.heard === probeSamples) {
    checkLanguage(session);
    session.checked = session.heard;
    if (session.confirmed || session.heard === probeSamples) session.probe.fill(0);
  }
}

function finish(session) {
  if (!session.confirmed && session.heard > (session.checked || 0)) checkLanguage(session);
  let text = '';
  if (session.confirmed) {
    readEvents(session, wasm.tinyasr_session_finish(session.ptr));
    // только зафиксированный текст, промежуточные слова могли измениться
    text = render(session.committed);
  }
  releaseSession();
  self.postMessage({type: 'final', id: session.id, text});
}

function pushAudio(session, pcm) {
  if (!(pcm instanceof Float32Array)) throw Error();
  let changed = false;
  for (let offset = 0; offset < pcm.length; offset += frameSamples) {
    const size = Math.min(frameSamples, pcm.length - offset);
    const block = new Float32Array(wasm.memory.buffer, session.audio, size);
    for (let i = 0; i < size; i++) {
      const sample = pcm[offset + i];
      if (!Number.isFinite(sample)) throw Error();
      block[i] = Math.max(-1, Math.min(1, sample));
    }
    const result = wasm.tinyasr_session_push(session.ptr, session.audio, size);
    if (readEvents(session, result)) changed = true;
  }
  collectLanguage(session, pcm);
  if (!changed) return;
  const text = render(session.committed.concat(session.hypothesis));
  if (text && text !== session.shown) {
    session.shown = text;
    self.postMessage({type: 'partial', id: session.id, text});
  }
}

self.onmessage = async ({data}) => {
  const {type, id} = data || {};
  try {
    if (type === 'init') { await init(data); return; }
    if (type === 'start') return start(id, data.lang);
    if (!active || active.id !== id) return;
    if (type === 'cancel') return releaseSession();
    if (type === 'finish') return finish(active);
    if (type === 'audio') return pushAudio(active, data.pcm);
  } catch {
    if (active?.id === id || type === 'init') releaseSession();
    self.postMessage({type: 'error', id});
  } finally {
    if (type === 'audio') self.postMessage({type: 'ack', id});
  }
};
