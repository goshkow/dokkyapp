import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useOfflineNotice } from '../../state/offlineNotice';
import { dialogs, useDialogRequest, useToasts } from '../../state/overlay';
import { Dialog } from './Dialog';
import { Select } from './Select';

/** Окно ввода и подтверждения, которое открывают inputDialog() и confirmDialog(). */
export function DialogHost() {
  const request = useDialogRequest();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const last = useRef(request);
  if (request) last.current = request;
  const shown = request ?? last.current;

  useEffect(() => {
    if (!request) {
      setOpen(false);
      return;
    }
    setValues(Object.fromEntries(request.fields.map((field) => [field.name, String(field.value ?? '')])));
    setError('');
    setOpen(true);
    const timer = window.setTimeout(() => form.current?.querySelector<HTMLElement>('input, textarea, button.select-trigger, [data-first]')?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [request]);

  const finish = (result: Record<string, string> | null) => {
    request?.resolve(result);
    dialogs.set({ current: null });
  };

  const submit = () => {
    if (!request) return;
    // в окне выбора Enter выбирает рекомендованный, а не опасный вариант
    if (request.alternative && request.recommended === 'alternative') {
      finish({ __choice: 'alternative' });
      return;
    }
    const missing = request.fields.find((field) => field.required && !values[field.name]?.trim());
    if (missing) {
      setError(`Проверьте поле «${missing.label}».`);
      return;
    }
    finish(values);
  };

  return (
    <Dialog open={open} onClose={() => finish(null)} labelledBy="dialog-title">
      {shown && (
        <form ref={form} className="dialog-form" noValidate onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <h2 id="dialog-title">{shown.title}</h2>
          {shown.text?.split('\n\n').filter(Boolean).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          {shown.path && <p className="dialog-path" title={shown.path}><bdi>{shown.path}</bdi></p>}
          {shown.fields.map((field) => (
            <label key={field.name}>
              {field.label}
              {field.type === 'select' ? (
                <Select
                  value={values[field.name] ?? ''}
                  label={field.label}
                  options={(field.options ?? []).map((option) => ({ value: String(option.value), label: option.label }))}
                  onChange={(value) => {
                    const next = { ...values, [field.name]: value };
                    if (field.instantValues?.includes(value)) finish(next);
                    else setValues(next);
                  }}
                />
              ) : field.type === 'textarea' ? (
                <textarea className="field" name={field.name} value={values[field.name] ?? ''} placeholder={field.placeholder}
                  onChange={(event) => setValues((state) => ({ ...state, [field.name]: event.target.value }))} />
              ) : (
                <input className="field" name={field.name} value={values[field.name] ?? ''} placeholder={field.placeholder}
                  onChange={(event) => setValues((state) => ({ ...state, [field.name]: event.target.value }))} />
              )}
            </label>
          ))}
          {error && <p className="form-error" role="alert">{error}</p>}
          {shown.alternative ? (
            <div className="actions choice">
              {(shown.recommended === 'alternative' ? ['alternative', 'accept'] : ['accept', 'alternative']).map((choice, index) => (
                <button key={choice} type="button" className={`btn${index === 0 ? ' btn-primary' : ''}`}
                  onClick={() => finish(choice === 'alternative' ? { __choice: 'alternative' } : values)}>
                  {choice === 'alternative' ? shown.alternative : shown.accept}
                </button>
              ))}
              <button type="button" className="btn dialog-cancel" onClick={() => finish(null)}>Отмена</button>
            </div>
          ) : (
            <div className="actions">
              <button type="button" className="btn" data-first={shown.danger || undefined} onClick={() => finish(null)}>Отмена</button>
              <button type="submit" className={`btn ${shown.danger ? 'btn-danger' : 'btn-primary'}`} data-first={!shown.danger || undefined}>{shown.accept}</button>
            </div>
          )}
        </form>
      )}
    </Dialog>
  );
}

/** Отступ от верха рабочей области: под строкой с названием и кнопками окна. */
const TOAST_TOP = 50;

/** Уведомления всегда стоят сверху по центру рабочей области: поле ввода бывает и внизу, и посередине экрана, и они его не задевают. */
export function ToastHost({ ready = true }: { ready?: boolean }) {
  const items = useToasts();
  const offline = useOfflineNotice() && ready;
  const stack = useRef<HTMLDivElement>(null);
  const shown = items.length > 0 || offline;
  useLayoutEffect(() => {
    const node = stack.current;
    if (!node || !shown) return;
    const main = document.getElementById('main');
    const place = () => {
      const area = main?.getBoundingClientRect();
      // окно поверх всего (настройки) стоит по центру окна программы, уведомление - над ним
      const inside = area && area.width > 0 && !document.querySelector('dialog[open]');
      const [left, width, top] = inside ? [area.left, area.width, area.top] : [0, innerWidth, 0];
      node.style.left = `${left + width / 2}px`;
      node.style.top = `${Math.max(0, top) + TOAST_TOP}px`;
      node.style.maxWidth = `${Math.min(460, width - 32)}px`;
      node.style.maxHeight = `${innerHeight - TOAST_TOP - 16}px`;
    };
    place();
    try { if (!node.matches(':popover-open')) node.showPopover(); } catch { /* обычный fixed в старом движке */ }
    const resize = new ResizeObserver(place);
    if (main) resize.observe(main);
    window.addEventListener('resize', place);
    return () => { resize.disconnect(); window.removeEventListener('resize', place); };
  }, [items, shown]);
  if (!shown) return null;
  return (
    <div ref={stack} className="toast-stack" popover="manual" aria-label="Уведомления">
      {offline && <div className="toast connection-notice" role="status" data-state="open"><span>Нет подключения к интернету</span></div>}
      {items.map((item) => (
        <div key={item.id} className={`toast${item.error ? ' error' : ''}`} role={item.error ? 'alert' : 'status'} data-state={item.closing ? 'closed' : 'open'}><span>{item.text}</span></div>
      ))}
    </div>
  );
}
