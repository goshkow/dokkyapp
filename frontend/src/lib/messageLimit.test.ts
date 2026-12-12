import { describe, expect, it } from 'vitest';
import { CHAT_LIMIT, lengthState, tooLongText } from './messageLimit';

describe('предел длины сообщения', () => {
  it('счётчик виден с 80% предела, отказ - только сверх него', () => {
    expect(lengthState(CHAT_LIMIT * 0.8 - 1, CHAT_LIMIT)).toBeNull();
    expect(lengthState(CHAT_LIMIT, CHAT_LIMIT)?.over).toBe(false);
    expect(lengthState(CHAT_LIMIT + 1, CHAT_LIMIT)?.over).toBe(true);
    expect(tooLongText(CHAT_LIMIT, CHAT_LIMIT)).toBeNull();
    expect(tooLongText(CHAT_LIMIT + 1, CHAT_LIMIT)).toContain('прикрепите его файлом');
  });
});
