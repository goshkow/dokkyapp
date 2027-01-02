type Access = (url: string, init: RequestInit) => Promise<Response>;
export type Preview = (() => void) & { finish(signal: AbortSignal): Promise<string> | undefined };
export function start(options: {
  api: Access; context: AudioContext; source: MediaStreamAudioSourceNode; paint(text: string): void;
}): Preview | undefined;
export function configure(api: Access, user: string | number | null): void;
export function warm(intent: boolean): Promise<void>;
