/**
 * Настройка правой панели: каждый блок показан всегда, появляется сам, когда им пользуются, или скрыт.
 */
import { Check, Eye, EyeOff, Sparkles, type LucideIcon } from 'lucide-react';
import type { AppSettings } from '../../lib/types';
import { useData } from '../../state/data';
import { guarded } from '../../state/overlay';
import { saveInspectorCards } from '../../state/remote';
import { CARD_ORDER, type CardName } from './cardOrder';

export type CardShow = 'on' | 'auto' | 'off';

/** Когда блок появляется в динамическом режиме: та же мысль, что в cardVisible. */
const WHEN: Record<CardName, string> = {
  environment: 'когда чат открыт для телефона',
  context: 'когда занято больше половины',
  diff: 'когда агент изменил файлы',
  files: 'когда открыт файл или папка',
  map: 'когда агент работает с картой',
  quality: 'когда есть замечания',
  browser: 'когда агент открыл страницу',
  plan: 'когда у задачи есть план',
  executors: 'когда у чата есть исполнители',
};
const MODES: { value: CardShow; label: string; icon: LucideIcon }[] = [
  { value: 'on', label: 'Показывать всегда', icon: Eye },
  { value: 'auto', label: 'Показывать, когда используется', icon: Sparkles },
  { value: 'off', label: 'Скрыть', icon: EyeOff },
];

export const cardShow = (saved: AppSettings['inspector_cards'] | undefined, name: CardName): CardShow => saved?.[name] ?? (name === 'executors' ? 'auto' : 'on');

/** Открытый блок виден всегда: его могли открыть из чата или команды, даже если он скрыт. */
export function cardVisible(show: CardShow, used: boolean, opened: boolean): boolean {
  return opened || show === 'on' || (show === 'auto' && used);
}

export function PanelSetup({ order, titles, onDone }: { order: readonly CardName[]; titles: Record<CardName, { title: string; icon: LucideIcon }>; onDone: () => void }) {
  const saved = useData((s) => s.settings.inspector_cards);
  const change = (name: CardName, value: CardShow) => guarded(async () => {
    const next = { ...saved, [name]: value };
    // «всегда» - значение по умолчанию, хранить его незачем
    if (value === 'on') delete next[name];
    await saveInspectorCards(next);
  });
  return (
    <section className="inspector-card panel-setup" data-glass="card-setup" aria-label="Настройка панели">
      <div className="panel-setup-head">
        <strong>Что показывать</strong>
        <button type="button" className="panel-setup-done" onClick={onDone}><Check aria-hidden="true" />Готово</button>
      </div>
      <ul className="panel-setup-list">
        {order.filter((name) => CARD_ORDER.includes(name)).map((name) => {
          const { title, icon: Icon } = titles[name];
          const show = cardShow(saved, name);
          return (
            <li key={name} data-show={show}>
              <Icon aria-hidden="true" />
              <span className="panel-setup-name">
                <span>{title}</span>
                <small>{show === 'on' ? 'всегда' : show === 'off' ? 'скрыт' : WHEN[name]}</small>
              </span>
              <span className="panel-setup-modes" role="radiogroup" aria-label={title}>
                {MODES.map(({ value, label, icon: Mark }) => (
                  <button key={value} type="button" role="radio" aria-checked={show === value} aria-label={label} title={label} onClick={() => void change(name, value)()}>
                    <Mark aria-hidden="true" />
                  </button>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
