// Native CI smoke test. Included only in debug builds with an isolated profile.
(() => {
  if (self !== top || !window.koddiDesktop || location.pathname !== '/ui/') return;
  const popup = new URLSearchParams(location.search).get('role') === 'popup';
  const invoke = (action, data = null) => window.__TAURI_INTERNALS__.invoke('desktop', {action, data});
  const pause = () => new Promise(resolve => setTimeout(resolve, 100));
  void (async () => {
    if (document.readyState === 'loading') {
      await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, {once:true}));
    }
    const root = document.documentElement;
    const platform = ['mac', 'linux', 'win'].find(os => root.classList.contains('platform-' + os));
    for (let i = 0; i < 250; i++) {
      if (root.dataset.windowControls === 'ready' && window.koddiWindowBridge &&
          (popup ? window.koddiRelayIn : document.querySelector('#composer'))) break;
      await pause();
    }
    const frame = await invoke('frame');
    const api = await fetch('/api/health');
    const ready = !!window.koddiWindowBridge && root.dataset.windowControls === 'ready' &&
      !!(popup ? window.koddiRelayIn : document.querySelector('#composer'));
    const controls = document.querySelectorAll('.desktop-window-controls button').length;
    const restored = sessionStorage.getItem('probe-recover') === '1';
    if (!restored && ready && api.ok) {
      sessionStorage.setItem('probe-recover', '1');
      await invoke('probeLoss');
      return;
    }
    const visibility = platform === 'mac' && !popup ? document.visibilityState : undefined;
    let layout;
    if (platform === 'mac' && !popup && root.classList.contains('glass-capable')) {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const bottom = rect('.mode-switch').bottom;
      layout = {
        glass: root.classList.contains('glass'),
        gap: rect('.side-tiles').top - bottom,
        scrollGap: rect('.sidebar-scroll').top - bottom,
        controls: [...document.querySelectorAll('.composer-toolbar [data-glass]')].map(node => node.dataset.glass),
        live: !!document.querySelector('#composer [data-field="live"] #prompt'),
        fade: getComputedStyle(document.querySelector('.chat-edge-fade-bottom')).display,
      };
    }
    await invoke('probe', {platform, ready, visibility, layout, restored, controls, api: api.ok, frame: frame.mode,
      secretVisible: document.cookie.includes('koddi_desktop_session')});
  })().catch(e => invoke('probe', {error: String(e).slice(0,200)}));
})();
