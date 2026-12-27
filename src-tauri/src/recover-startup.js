// Injected once per WebKit process, only into the local main document.
(() => {
  const root = document.querySelector('#root');
  const blank = !root?.childElementCount;
  const complete = document.readyState === 'complete';
  const protectedUI = !!document.querySelector('#shell, #auth-screen, input, textarea, [contenteditable="true"]');
  const startupFlags = [!!root, blank, complete, protectedUI, document.contentType === 'text/plain']
    .reduce((mask, value, bit) => mask | (Number(value) << bit), 0);
  window.__TAURI_INTERNALS__?.invoke('desktop', {action: 'frame', data: {startupFlags}}).catch(() => {});
  if (complete && blank && !protectedUI) location.reload();
})();
