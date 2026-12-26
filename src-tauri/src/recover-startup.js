// Injected once per macOS process, only into the local main document.
(() => {
  const check = () => {
    const root = document.querySelector('#root');
    if (!root || root.childElementCount || document.readyState !== 'complete') return;
    if (document.querySelector('#shell, #auth-screen, input, textarea, [contenteditable="true"]')) return;
    window.__TAURI_INTERNALS__?.invoke('desktop', {action: 'frame', data: {emptyRoot: true}}).catch(() => {});
    location.reload();
  };
  // WebKit can finish loading the window controls without mounting React.
  // Wait for resources first, then allow time for the initial React commit.
  const loaded = () => setTimeout(check, 1500);
  if (document.readyState === 'complete') loaded();
  else window.addEventListener('load', loaded, {once: true});
})();
