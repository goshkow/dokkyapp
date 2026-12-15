import type { Message } from './journal';
import type { Chat } from './types';

// только превью в памяти окна, без записи содержимого проекта в IndexedDB
export class RecentHistory {
  private pages = new Map<string, { messages: Message[]; expires: number }>();

  clear(): void { this.pages.clear(); }

  private key(owner: string, chat: Chat): string {
    return JSON.stringify([owner, chat.project_id, chat.id, chat.created_at, chat.updated_at]);
  }

  get(owner: string, chat: Chat): Message[] {
    const key = this.key(owner, chat);
    const page = this.pages.get(key);
    if (!page || page.expires < Date.now()) {
      this.pages.delete(key);
      return [];
    }
    return page.messages;
  }

  put(owner: string, chat: Chat, messages: Message[]): void {
    const key = this.key(owner, chat);
    this.pages.delete(key);
    if (!owner || !messages.length || messages.length > 100 || JSON.stringify(messages).length > 512_000) return;
    if (this.pages.size >= 6) this.pages.delete(this.pages.keys().next().value!);
    this.pages.set(key, { messages, expires: Date.now() + 120_000 });
  }
}
