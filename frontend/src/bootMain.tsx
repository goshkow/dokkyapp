import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { markShellReady } from './state/panels';
import { initOverlayScroll } from './lib/overlayScroll';
import './state/hooks';
import './state/access';
import './state/subscriptionSync';
import './state/menu';
import { startTray } from './state/tray';
import { initEdgeFade } from './lib/edgeFade';
import { appColor, initGlass } from './lib/glass';
import { announceAppearance, announceOverlay, announceProduct } from './lib/bridge';
import { applySettings, data } from './state/data';
import { jumpToChatMessage } from './state/chatSearch';
import { exposeStore, exposeActions, call } from './lib/mirror';
import { limitsStore } from './state/limits';
import { plansStore } from './state/plans';
import './state/remote';
import { nav, view } from './state/view';
import { updates } from './state/updates';
import { chat } from './state/chatCore';
import { git } from './state/git';
import { startFieldMirror } from './state/field';
import { startSiteField } from './state/siteField';
import { applyAppearance, ui } from './state/ui';
import { initKeyNav } from './state/keyNav';

// плитки Liquid Glass (виды sidebar) показывают зеркало этого состояния
for (const [name, store] of [['data', data], ['view', view], ['ui', ui], ['limits', limitsStore], ['plans', plansStore], ['nav', nav], ['updates', updates]] as const) exposeStore(name, store as never);
// правой панели из состояния чата нужны план, изменения, выбранное изменение, сессия и расход
exposeStore('git', git);
exposeActions({ jumpToChatMessage });
window.addEventListener('dokky-subagents', (event) => {
  if (document.documentElement.classList.contains('native-tiles')) {
    void call('inspector', 'refreshSubagents', [(event as CustomEvent).detail]).catch(() => undefined);
  }
});
exposeStore('chat', chat, ['plan', 'changes', 'changeSelection', 'coding', 'usage', 'running', 'stopping']);
startFieldMirror();
startSiteField();
startTray();

applyAppearance();
initGlass();
initEdgeFade();
ui.subscribe(() => applyAppearance());
// заголовок окна: «Докки Code» только в режиме разработки
let lastScope = '';
ui.subscribe(() => {
  const { scope } = ui.get();
  if (scope !== lastScope) {
    lastScope = scope;
    announceProduct(scope);
  }
});
// системная настройка «уменьшить движение» меняется на лету
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => applySettings(data.get().settings));
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (data.get().settings.theme === 'system') applySettings(data.get().settings); });

// навигация с клавиатуры и кольцо фокуса только при работе с клавиатуры
initKeyNav();

createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary fatal title="Не удалось показать окно Докки"><App /></ErrorBoundary></StrictMode>);
document.body.classList.remove('booting');
initOverlayScroll();
setTimeout(markShellReady, 700);

// меню поля располагаются выше нативной плитки; её порядок меняем только для модальных окон
let overlayOpen = false;
const syncOverlay = () => {
  // затемнение вокруг фрейма сайта (новость), заставка и экран входа закрывают всё окно - тоже поверх плиток
  const open = Boolean(document.querySelector('dialog[open], .surface-scrim, #auth-screen'));
  if (open === overlayOpen) return;
  overlayOpen = open;
  announceOverlay(open);
};
new MutationObserver(syncOverlay).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-state'] });
// заставка открыта ещё до моста окна: без повтора хост так и не узнал бы о ней
if (!window.koddiWindowBridge) addEventListener('koddi-bridge', () => announceOverlay(overlayOpen), { once: true });

// тема и цвет фона запоминаются хостом для заставки следующего запуска
const rememberLook = () => announceAppearance(document.documentElement.dataset.theme ?? 'dark', appColor());
const startLook = () => {
  rememberLook();
  new MutationObserver(rememberLook).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-surface'] });
};
if (window.koddiWindowBridge) startLook();
else addEventListener('koddi-bridge', startLook, { once: true });
