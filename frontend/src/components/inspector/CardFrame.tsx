import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export interface CardFrameProps {
  id: string;
  name?: string;
  icon: LucideIcon;
  title: string;
  meta?: ReactNode;
  focus?: boolean;
  open: boolean;
  dragging?: boolean;
  children: ReactNode;
}

export function CardFrame({ id, name, icon: Icon, title, meta, focus, open, dragging, children, onToggle }: CardFrameProps & { onToggle: () => void }) {
  return (
    <section className={`inspector-card ${focus ? 'focus-card' : 'overview-card'}${open ? ' open' : ''}${dragging ? ' dragging' : ''}`}
      id={id} data-card={name} data-glass={name ? `card-${name}` : id} aria-labelledby={`${id}-title`}>
      <button className="card-head" type="button" aria-expanded={open} aria-controls={`${id}-body`}
        aria-keyshortcuts={name ? 'Alt+ArrowUp Alt+ArrowDown' : undefined} title={name ? 'Перетащите, чтобы переставить блок' : undefined} onClick={onToggle}>
        <Icon aria-hidden="true" />
        <span id={`${id}-title`}>{title}</span>
        {meta !== undefined && <small className="card-meta">{meta}</small>}
        <ChevronDown className="card-chevron" aria-hidden="true" />
      </button>
      <div className="card-body" id={`${id}-body`} inert={!open}>
        <div className="card-inner" data-overlay-scroll={focus ? '' : undefined}>{children}</div>
      </div>
    </section>
  );
}
