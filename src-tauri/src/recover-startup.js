// Only injected into the local macOS main page if the first screen is late.
(() => {
  const has = selector => Boolean(document.querySelector(selector));
  const workspace = has('#shell');
  const login = has('#auth-login');
  const pending = has('#auth-screen[data-pending]');
  const retry = has('#auth-retry');
  const blank = !has('#root > *');
  const startupFlags = [workspace, login, pending, retry, blank, document.hidden,
    !!window.koddiWindowBridge, document.readyState === 'complete']
    .reduce((mask, value, bit) => mask | (Number(value) << bit), 0);
  window.__TAURI_INTERNALS__?.invoke('desktop', {action: 'frame', data: {startupFlags}}).catch(() => {});
  if (login || workspace || retry || (!blank && !pending)) return;
  // Avoid losing any input even if a different UI has appeared since the check.
  if (has('input, textarea, [contenteditable="true"]')) return;
  location.reload();
})();
