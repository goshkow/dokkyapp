import { useEffect, useRef } from 'react';
import { voiceLevel } from '../../state/voice';

const STEP = 5;
const PERIOD = 60;

/** Как на сайте, каждый столбик хранит пик за 60 мс. */
export function VoiceWave({ level = voiceLevel }: { level?: () => number }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const wave = box.current!;
    const track = document.createElement('span');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    wave.replaceChildren(track);
    const resize = () => {
      const count = Math.ceil(wave.clientWidth / STEP) + 2;
      while (track.childElementCount < count) track.prepend(document.createElement('i'));
      while (track.childElementCount > count) track.firstElementChild!.remove();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(wave);
    const start = performance.now();
    let frame = 0;
    let index = 0;
    let peak = 0;
    const tick = (now: number) => {
      const position = Math.max(0, now - start) / PERIOD;
      const next = Math.floor(position);
      if (next > index) {
        for (let i = 0; i < Math.min(track.childElementCount, next - index); i++) {
          const bar = track.firstElementChild as HTMLElement;
          bar.style.height = '';
          track.append(bar);
        }
        index = next;
        peak = 0;
      }
      const height = 2 + Math.round(22 * level());
      if (height > peak) {
        peak = height;
        (track.lastElementChild as HTMLElement).style.height = height + 'px';
      }
      track.style.transform = reduced.matches ? 'none' : `translateX(${(index - position) * STEP}px)`;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [level]);
  return <div className="voice-wave" ref={box} role="img" aria-label="Идёт запись" />;
}
