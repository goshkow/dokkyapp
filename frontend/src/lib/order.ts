import { useState } from 'react';
import { readJson, writeJson } from './storage';

const KEY = 'koddi-chat-order';

type Orders = Record<string, string[]>;

const read = (group: string): string[] | undefined => readJson<Orders>(KEY, {})[group];

export function saveOrder(group: string, ids: readonly string[]): void {
  writeJson(KEY, { ...readJson<Orders>(KEY, {}), [group]: [...ids] });
}

/** Порядок, заданный перетаскиванием, помнится между запусками. Новое встаёт над ним, в том порядке, в каком пришло. */
export function applyOrder<T extends { id: number | string }>(items: T[], group: string): T[] {
  const order = read(group);
  if (!order?.length) return items;
  const rank = new Map(order.map((id, index) => [id, index]));
  const place = (item: T) => rank.get(String(item.id));
  const known = items.filter((item) => place(item) !== undefined).sort((a, b) => (place(a) as number) - (place(b) as number));
  return [...items.filter((item) => place(item) === undefined), ...known];
}

/** Постоянный набор (разделы, блоки): сохранённый порядок без лишнего и повторов, новое встаёт рядом со своими соседями. */
export function mergeOrder<T extends string>(saved: readonly unknown[] | null | undefined, all: readonly T[]): T[] {
  const known = new Set<string>(all);
  const order: T[] = [];
  for (const item of saved ?? []) {
    if (typeof item === 'string' && known.has(item) && !order.includes(item as T)) order.push(item as T);
  }
  for (const [index, name] of all.entries()) {
    if (order.includes(name)) continue;
    const before = all.slice(0, index).reverse().find((item) => order.includes(item));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, name);
  }
  return order;
}

/** Порядок группы вместе с перерисовкой после сохранения. */
export function useOrder(group: string): [string[] | undefined, (ids: readonly string[]) => void] {
  const [, setVersion] = useState(0);
  return [read(group), (ids) => { saveOrder(group, ids); setVersion((value) => value + 1); }];
}
