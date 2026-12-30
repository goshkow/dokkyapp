// Document-start script, injected only into the local, top-level application page.
(() => {
  const { origin, platform, role, render, glass, off, theme, color, timings } = __DOKKY_CONFIG__;
  const splash = location.href.startsWith('http://tauri.localhost/') || location.href.startsWith('tauri://localhost/');
  if (self !== top || (!splash && (location.origin !== origin || location.pathname !== '/ui/'))) return;
  window.koddiDesktop = true;
  const invoke = (action, data = null) =>
    window.__TAURI_INTERNALS__.invoke('desktop', { action, data });
  const send = (action, data) => void invoke(action, data).catch(() => {
    console.warn('Докки: команда окна не выполнена', action);
  });
  const payload = (action) => (text) => send(action, JSON.parse(text));

  const trusted = e => e instanceof MouseEvent && e.isTrusted && e.type === 'click';
  window.koddiClipboardWrite = async (text, event) =>
    trusted(event) && invoke('copyText', text).catch(() => false);
  window.koddiCopyImage = async (base64, event) => {
    if (!trusted(event) || base64.length > 48 * 1024 * 1024) return false;
    try {
      const png = new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], {type:'image/png'});
      await navigator.clipboard.write([new ClipboardItem({'image/png': png})]);
      return true;
    } catch { return false; }
  };

  window.koddiDesktopLink = async url => {
    const link = new URL(url);
    if (link.protocol !== 'koddi:') return;
    const params = link.searchParams;
    switch (link.hostname) {
      case 'product': send('product', params.get('mode')); break;
      case 'open-url': send('external', params.get('url')); break;
      case 'open-privacy-settings': send('privacy', params.get('pane')); break;
      case 'open-folder': {
        const select = params.get('select');
        const relocate = params.get('relocate');
        if (relocate && !/^[0-9]+$/.test(relocate)) return;
        let result = null, error = null;
        try {
          const path = await invoke('folder', !!relocate);
          if (!path) return;
          const response = await fetch('/api/projects' + (relocate ? '/' + relocate + '/relocate' : ''), {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({path})
          });
          if (!response.ok) throw new Error('HTTP ' + response.status);
          result = await response.json();
        } catch (e) { error = String(e); }
        finally {
          if (select) window.koddiProjectSelected?.(select, result, error);
          else if (error) window.koddiProjectOpenFailed?.(error);
          else if (result) window.koddiProjectOpened?.(result);
        }
      }
    }
  };

  let frameChanged;
  const bridge = {
    command: command => send('command', command),
    frameChanged: { connect: callback => { frameChanged = callback; } },
    requestState: () => invoke('frame').then(state => frameChanged?.(state)),
    adjustWidth: (side, delta, ms, cb) => invoke('adjustWidth', {side, delta, ms})
      .then(result => cb(JSON.stringify(result))).catch(() => cb('{}')),
    appearance: payload('appearance'), tray: payload('tray'), agentNotice: payload('notice'),
    focusView: role => send('focus', role),
  };
  // Wayland compositors own window positioning. Use the existing inline menus.
  if (platform !== 'linux') Object.assign(bridge, {
    relay: text => send('relay', text),
    popupOpen: payload('popupOpen'), popupResize: payload('popupResize'), popupClose: payload('popupClose'),
  });
  if (glass) {
    if (typeof off === 'boolean') window.koddiGlassPreferred = !off;
    let surface;
    bridge.setGlass = text => { surface=JSON.parse(text); send('glass',surface); };
    window.koddiRefreshGlass = () => { if(surface) send('glass',surface); };
  }
  // Reuse the exact caption buttons and hit regions used by the existing desktop UI.
  window.qt = { webChannelTransport: {} };
  window.QWebChannel = class {
    constructor(_transport, ready) { ready({ objects: {koddiWindow: bridge} }); }
  };
  function install() {
    const root = document.documentElement;
    if (!root || !document.head) return false;
    root.classList.add('desktop-window', 'platform-' + platform, 'role-' + role);
    if (splash) {
      root.dataset.theme = theme === 'light' ? 'light' : 'dark';
      if (Array.isArray(color) && color.length === 3 && color.every(Number.isFinite)) {
        root.style.setProperty('--bg', 'rgb(' + color.map(c => Math.round(c * 255)).join(',') + ')');
      }
    }
    if (glass) root.classList.add('glass-capable');
    root.dataset.renderer = render;
    if (platform === 'win') {
      // Tools that keep a debugging connection open may force the DOM to stay
      // visible even after WebView2 has stopped presenting the window.
      window.koddiPageVisible = visible => root.toggleAttribute('data-native-hidden', !visible);
      const idle = document.createElement('style');
      idle.textContent = 'html[data-native-hidden] *, html[data-native-hidden] *::before, html[data-native-hidden] *::after { animation-play-state: paused !important }';
      document.head.append(idle);
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = splash ? '/desktop-window.css' : '/ui/desktop-window.css';
    document.head.append(link);
    return true;
  }
  if (!install()) {
    const observer = new MutationObserver(() => { if (install()) observer.disconnect(); });
    observer.observe(document, { childList: true, subtree: true });
  }
  const firstScreen = !splash && role === 'main'
    ? new Promise(resolve => addEventListener('koddi:app-ready', resolve, {once:true}))
    : null;
  document.addEventListener('DOMContentLoaded', () => {
    // On the transition from the splash to loopback, WebKit can load
    // the guard's text-only denial before it sends the Strict cookie.
    // Retry once from the same origin. Never treat that reply as ready.
    if (!splash && (platform === 'linux' || platform === 'mac') && document.contentType === 'text/plain' &&
        !document.querySelector('#root')) {
      try {
        const key = 'dokky-loopback-retry';
        const now = Date.now();
        if (now - Number(sessionStorage.getItem(key)) > 10000) {
          sessionStorage.setItem(key, String(now));
          location.reload();
          return;
        }
      } catch { /* The native watchdog still handles an empty document. */ }
    }
    const script = document.createElement('script');
    script.src = splash ? '/desktop-window.js' : '/ui/desktop-window.js';
    if (!splash) script.onload = () => {
      if (!window.koddiWindowBridge) return;
      // Focusing the native window may be delayed by the OS. The updater
      // needs the bridge and a mounted screen, independently of focus.
      let metrics = null;
      if (timings) {
        try {
          // Only fixed numeric milestones, never URLs, in the isolated CI profile.
          const nav = performance.getEntriesByType('navigation')[0];
          const end = file => performance.getEntriesByName(origin + '/ui/' + file)[0]?.responseEnd ?? 0;
          metrics = [nav.responseStart, nav.responseEnd, nav.domInteractive, nav.domContentLoadedEventEnd,
            end('app.css'), end('app.js'), end('desktop-window.js'), performance.now()].map(Math.round);
        } catch { /* Older WebKit versions can omit navigation timings. */ }
      }
      send('ready', metrics);
      if (firstScreen) firstScreen.then(() => send('interactive'));
    };
    document.head.append(script);
  }, { once: true });
  document.addEventListener('click', event => {
    const anchor = event.target.closest?.('a[href]');
    if (!event.isTrusted || !anchor || event.defaultPrevented || anchor.hasAttribute('download')) return;
    const target = new URL(anchor.href, location.href);
    if (target.origin === origin || !['https:', 'http:'].includes(target.protocol)) return;
    event.preventDefault();
    send('external', target.href);
  });
})();
