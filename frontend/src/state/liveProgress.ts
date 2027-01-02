// через голосовой канал не передаём аргументы команд, пути или содержимое файлов
export function voiceStage(event: string, tool = '') {
  switch (event) {
    case 'turn.completed': return 'finished';
    case 'turn.cancelled': return 'stopped';
    case 'turn.failed': return 'failed';
    case 'agent.input_required': return 'waiting';
    case 'tool.call':
      if (/^(qa|quality|test)\./.test(tool)) return 'testing';
      if (/\.(read|list|search|glob|grep|stat|inspect|find|diff)/.test(tool)) return 'reading';
      if (/\.(write|edit|apply|create|replace|patch|move|delete)/.test(tool)) return 'editing';
      return 'running';
    default: return '';
  }
}
let listener: ((stage: string) => void) | null = null;
export function onVoiceStage(fn: (stage: string) => void) {
  listener = fn;
  return () => { if (listener === fn) listener = null; };
}
export function reportVoiceStage(event: string, tool?: string) {
  const stage = voiceStage(event, tool);
  if (stage) listener?.(stage);
}
