/* длина одного сообщения. Решает сервер (api/app.py и сайт), здесь те же числа для счётчика в поле */
export const CODE_LIMIT = 40_000;
export const CHAT_LIMIT = 10_000;
const WARN_SHARE = 0.8;

export interface LengthState { over: boolean; label: string }

const format = (value: number): string => value.toLocaleString('ru-RU');

/** Счётчик появляется ближе к пределу, а не висит всегда. */
export function lengthState(length: number, limit: number): LengthState | null {
  return length < limit * WARN_SHARE ? null : { over: length > limit, label: `${format(length)} / ${format(limit)}` };
}

export function tooLongText(length: number, limit: number): string | null {
  return length > limit ? `Сообщение длиннее ${format(limit)} символов (сейчас ${format(length)}). Сократите текст или прикрепите его файлом.` : null;
}
