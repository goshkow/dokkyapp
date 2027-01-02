import { useLayoutEffect, useRef } from 'react';

export function DictationLine({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const dx = Math.max(0, line.current!.getBoundingClientRect().width - box.current!.getBoundingClientRect().width);
      line.current!.style.transform = 'translate3d(' + -dx + 'px,0,0)';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box.current!);
    observer.observe(line.current!);
    return () => observer.disconnect();
  }, []);
  return <div ref={box} className="dictation-window" role="status" aria-label="Предварительный текст диктовки">
    <div className="dictation-line" ref={line}>
      {text.trim().split(/\s+/).filter(Boolean).map((word, index) => <span key={index}>{index ? ' ' : ''}{word}</span>)}
    </div>
  </div>;
}
