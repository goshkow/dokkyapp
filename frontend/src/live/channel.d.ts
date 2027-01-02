export type CodeCommand = { id: string; action: 'task' | 'cancel'; question: string };
export function open(options: {
  dialog: HTMLElement; signal: AbortSignal; current(): boolean; closed(): void;
  notify(message: string): void; onCode(command: CodeCommand, report: (stage: string) => void): void;
}): Promise<void>;
