import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { dialogs, inputDialog } from '../../state/overlay';
import { DialogHost } from './DialogHost';

vi.mock('./Dialog', () => ({ Dialog: ({ children, open }: { children: React.ReactNode; open: boolean }) => open ? <div>{children}</div> : null }));
vi.mock('./Select', () => ({ Select: ({ value, options, onChange }: { value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) => (
  <select aria-label="Проект" value={value} onChange={(event) => onChange(event.target.value)}>
    {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>
) }));

afterEach(() => { cleanup(); dialogs.set({ current: null }); });

it('первый пункт немедленно завершает выбор и открывает следующее действие', async () => {
  render(<DialogHost />);
  let result!: Promise<Record<string, string> | null>;
  act(() => { result = inputDialog('Папка', [{ name: 'project_id', label: 'Проект', type: 'select', value: '7',
    options: [{ value: '__open_folder__', label: 'Новый проект…' }, { value: 7, label: 'Существующий' }],
    instantValues: ['__open_folder__'] }]); });
  const select = screen.getByLabelText('Проект') as HTMLSelectElement;
  expect(select.options[0]?.textContent).toBe('Новый проект…');
  fireEvent.change(select, { target: { value: '__open_folder__' } });
  await expect(result).resolves.toEqual({ project_id: '__open_folder__' });
  expect(dialogs.get().current).toBeNull();
});

it('обычный пункт остаётся выбранным до подтверждения', async () => {
  render(<DialogHost />);
  let result!: Promise<Record<string, string> | null>;
  act(() => { result = inputDialog('Папка', [{ name: 'project_id', label: 'Проект', type: 'select', value: '',
    options: [{ value: '', label: 'Без проекта' }, { value: 7, label: 'Существующий' }], instantValues: ['__open_folder__'] }]); });
  fireEvent.change(screen.getByLabelText('Проект'), { target: { value: '7' } });
  expect(dialogs.get().current).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  await expect(result).resolves.toEqual({ project_id: '7' });
});
