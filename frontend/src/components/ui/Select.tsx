import { Check, ChevronDown } from 'lucide-react';
import { useRef, useState, type CSSProperties } from 'react';
import { ExpertLabel } from './ExpertLabel';
import { Popover } from './Popover';

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
  disabled?: boolean;
  /** вид пункта, например образец шрифта */
  style?: CSSProperties;
}

interface SelectProps<T extends string | number> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  label: string;
  className?: string;
  disabled?: boolean;
  hidden?: boolean;
  /** Меню раскрывается над кнопкой (поле ввода внизу окна). */
  side?: 'below' | 'above';
  /** Роль нативной плитки, которая рисует кнопку под Liquid Glass. */
  glass?: string;
}

/** Список выбора в стиле приложения вместо системного <select>. */
export function Select<T extends string | number>({ value, options, onChange, label, className = '', disabled, hidden, side = 'below', glass }: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (hidden) return null;
  const current = options.find((option) => option.value === value);
  const toggle = () => setOpen((state) => !state);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        className={`select-trigger ${className}`}
        data-glass={glass}
        disabled={disabled}
        onClick={toggle}
        onKeyDown={(event) => {
          // удержанный Enter из поля ввода долетает сюда, когда открывается диалог, и щёлкал бы список туда-сюда
          if (event.key === 'Enter' && event.repeat) {
            event.preventDefault();
            return;
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) toggle();
          }
        }}
      >
        {current?.value === 'expert' ? <ExpertLabel /> : <span style={current?.style}>{current?.label ?? '—'}</span>}
        <ChevronDown aria-hidden="true" />
      </button>
      <Popover open={open} anchor={trigger} onClose={() => setOpen(false)} role="listbox" label={label} side={side} className="select-menu" minWidth="anchor">
        {options.map((option) => (
          <button
            key={String(option.value)}
            type="button"
            role="option"
            aria-selected={option.value === value}
            disabled={option.disabled}
            className="menu-item"
            onClick={() => {
              setOpen(false);
              if (option.value !== value) onChange(option.value);
            }}
          >
            {option.value === 'expert' ? <ExpertLabel /> : <span style={option.style}>{option.label}</span>}
            <Check className="select-check" aria-hidden="true" />
          </button>
        ))}
      </Popover>
    </>
  );
}
