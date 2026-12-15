import { memo, useLayoutEffect, useRef, useState } from 'react';
import { reducedMotion } from '../../lib/motion';

const EMPTY = 'Новый чат';
const LETTER_MS = 900;

/** Название чата. Пришедшее вместо «Новый чат» на глазах у человека проявляется волной по буквам, как на сайте;
    при перезагрузке, входе в другой чат и ручном переименовании рисуется сразу. */
export const ChatTitle = memo(function ChatTitle({ id, title }: { id: string; title: string }) {
  const last = useRef({ id, title });
  const animated = useRef<Set<string>>(new Set());
  const [reveal, setReveal] = useState('');
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { id, title };
    const born = before.id === id && !animated.current.has(id) && (!before.title || before.title === EMPTY) && title && title !== EMPTY;
    if (born) animated.current.add(id);
    setReveal((now) => (born && !reducedMotion() ? title : now === title && before.id === id ? now : ''));
  }, [id, title]);
  useLayoutEffect(() => {
    if (!reveal) return undefined;
    const timer = window.setTimeout(() => setReveal(''), step(reveal) * [...reveal].length + LETTER_MS);
    return () => window.clearTimeout(timer);
  }, [reveal]);
  if (!reveal || reveal !== title) return <span className="chat-title-text">{title}</span>;
  return (
    <span className="chat-title-text" aria-label={title}>
      {[...title].map((letter, index) => (
        <span key={index} aria-hidden="true" className="title-letter" style={{ animationDelay: `${Math.round(index * step(title))}ms` }}>{letter}</span>
      ))}
    </span>
  );
});

// волна идёт одинаково долго на любое название: у длинного буквы чаще
const step = (title: string): number => Math.max(18, Math.min(42, 620 / Math.max(1, [...title].length)));
