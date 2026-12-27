(() => {
  if (!window.qt?.webChannelTransport || typeof QWebChannel !== 'function') return;
  new QWebChannel(qt.webChannelTransport, channel => {
    const bridge = channel.objects.koddiWindow;
    if (!bridge) return;
    window.koddiWindowBridge = bridge;
    // macOS и Linux используют системные кнопки, в Linux вся рамка принадлежит GTK.
    const mac = document.documentElement.classList.contains('platform-mac');
    const linux = document.documentElement.classList.contains('platform-linux');
    // окно выпадающего меню - не окно приложения: ни кнопок, ни перетаскивания, мост нужен только для связи
    const popup = new URLSearchParams(location.search).get('role') === 'popup';
    const controls = mac || linux || popup ? null : document.createElement('nav');
    if (controls) {
      controls.className = 'desktop-window-controls';
      document.documentElement.dataset.captionMode = 'windows-caption-glyph';
      controls.setAttribute('aria-label', 'Управление окном');
      for (const [action, label, symbol] of [
        ['minimize', 'Свернуть', '\uE921'], ['maximize', 'Развернуть', '\uE922'], ['close', 'Закрыть', '\uE8BB'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button'; button.dataset.windowAction = action;
        button.setAttribute('aria-label', label); button.title = label;
        button.textContent = symbol;
        button.onclick = () => bridge.command(action);
        controls.append(button);
      }
      document.body.append(controls);
    }
    // окно тянется за всю верхнюю полосу, кроме кнопок, полей, диалогов и меню
    const skip = 'button,a,input,select,textarea,label,summary,dialog,[role="button"],[role="combobox"],[role="tab"],[role="menu"],[role="dialog"],[contenteditable="true"],.popover,.ai-product-switch,.desktop-window-controls';
    const isDrag = event => !linux && !popup && event.clientY < 46 && !event.target.closest?.(skip);
    // системное перетаскивание съедает отпускание кнопки, и страница считает мышь зажатой: пока не пришло
    // отпускание или новое нажатие, выделение текста под курсором запрещено
    let dragging = false;
    document.addEventListener('selectstart', event => { if (dragging) event.preventDefault(); }, true);
    document.addEventListener('mouseup', () => { dragging = false; }, true);
    // без preventDefault страница начинает выделять текст под курсором, пока окно тянется
    document.addEventListener('mousedown', event => {
      dragging = event.button === 0 && isDrag(event);
      if (!dragging) return;
      event.preventDefault();
      getSelection()?.removeAllRanges();
    });
    document.addEventListener('pointerdown', event => {
      if (event.button === 0 && isDrag(event)) { dragging = true; getSelection()?.removeAllRanges(); bridge.command('move'); }
    });
    document.addEventListener('dblclick', event => {
      if (event.button === 0 && isDrag(event)) bridge.command('maximize');
    });
    window.koddiWindowState = maximized => {
      if (!controls) return;
      const button = controls.querySelector('[data-window-action="maximize"]');
      button.setAttribute('aria-label', maximized ? 'Восстановить' : 'Развернуть');
      button.title = maximized ? 'Восстановить' : 'Развернуть';
      button.textContent = maximized ? '\uE923' : '\uE922';
    };
    const updateFrame = frame => {
      const root = document.documentElement;
      root.dataset.captionMode = frame.mode;
      for (const button of controls?.querySelectorAll('button') ?? []) {
        button.classList.toggle('native-hover', button.dataset.windowAction === frame.hover);
      }
      window.koddiWindowState(frame.maximized);
    };
    bridge.frameChanged.connect(updateFrame);
    bridge.requestState();
    document.documentElement.dataset.windowControls = 'ready';
    window.dispatchEvent(new Event('koddi-bridge'));
  });
})();
