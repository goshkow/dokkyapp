// The menu uses the existing popup WebView. No third browser or polling while closed.
(() => {
  if (!window.koddiDesktop || self !== top || location.pathname !== '/ui/') return;
  let card, root, expanded = false, current;
  const command = data => window.__TAURI_INTERNALS__.invoke('desktop', {action:'trayPanel', data});
  const create = (tag, cls, text) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function button(action, label) {
    const b = create('button', action.split(':')[0], label);
    b.type = 'button';
    b.dataset.action = action;
    return b;
  }
  function ensure() {
    if (root) return;
    card = create('div', 'dokky-tray');
    card.style.cssText = 'position:fixed;inset:0;z-index:2147483647;overflow:hidden;';
    root = card.attachShadow({mode:'open'});
    const style = create('style', '', __TRAY_STYLE__);
    root.append(style);
    document.body.append(card);
    card.addEventListener('click', event => {
      if (!event.isTrusted) return;
      const action = event.composedPath().find(node => node.dataset?.action)?.dataset.action;
      if (action === 'more') { expanded = true; draw(); }
      else if (action) void command({action});
      else if (event.composedPath()[0] === card) void command({action:'dismiss'});
    });
    addEventListener('keydown', event => {
      if (card.hidden || !['Escape','ArrowUp','ArrowDown','Tab'].includes(event.key)) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.key === 'Escape') { void command({action:'dismiss'}); return; }
      const buttons = Array.from(root.querySelectorAll('button'));
      const index = buttons.indexOf(root.activeElement);
      const step = event.key === 'ArrowUp' || event.shiftKey ? -1 : 1;
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    }, true);
  }
  const plural = new Intl.PluralRules('ru');
  const count = (n, one, few, many) => n + ' ' + ({one,few}[plural.select(n)] ?? many);
  function until(ts) {
    const left = Number(ts) - Date.now()/1000;
    if (!(left > 0)) return '';
    if (left < 3600) return Math.ceil(left/60) + ' мин';
    if (left < 86400) return Math.round(left/3600) + ' ч';
    return Math.round(left/86400) + ' д.';
  }
  function tile(item, total) {
    const limit = create('div', 'tile');
    const pct = Math.max(0, Math.min(100, Math.round(item.remaining)));
    const duration = until(item.resets_at);
    const title = total ? 'Подписка' : count(item.hours ?? 5, 'час','часа','часов');
    const detail = total ? (duration ? 'ещё ' + duration : 'все модели') :
      (duration ? 'сброс через ' + duration : 'окно открыто');
    const bar = create('div','bar');
    const fill = create('div','fill');
    fill.style.width = pct + '%';
    bar.append(fill);
    const number = create('strong','', pct);
    number.append(create('small','','%'));
    limit.append(create('span','',title), number, create('span','',detail), bar);
    return limit;
  }
  function draw() {
    const {info, version} = current;
    const previous = root.activeElement?.dataset.action;
    root.querySelector('section')?.remove();
    const box = create('section', info.theme === 'light' ? 'light' : '');
    box.setAttribute('aria-label','Докки');
    const head = create('header','');
    const mark = create('img','');
    mark.src = '/ui/assets/mark.png';
    mark.alt = '';
    const close = button('dismiss','×');
    close.setAttribute('aria-label','Закрыть');
    head.append(mark, create('b','','Докки'), create('span','',info.plan ? '• ' + info.plan : ''),
      create('small','',version), close);
    const list = create('div','list');
    const chats = info.chats?.slice(0,12) ?? [];
    const shown = !expanded && chats.length > 4 ? chats.slice(0,3) : chats;
    if (!shown.length) list.append(create('div','row empty','Сейчас задач нет'));
    for (const chat of shown) {
      const row = button('open-chat:'+chat.id);
      row.className = 'row ' + chat.mark;
      const status = {working:'Работает',question:'Ждёт ответа',done:'Готово'}[chat.mark];
      row.append(create('span','status',status + ': '),create('span','title',chat.title || 'Чат'));
      list.append(row);
    }
    const extra = chats.length - shown.length;
    if (extra) list.append(button('more','Ещё ' + count(extra,'чат','чата','чатов')));
    box.append(head,list);
    if (info.window || info.total) {
      const tiles = create('div','tiles');
      if (info.window) tiles.append(tile(info.window,false));
      if (info.total) tiles.append(tile(info.total,true));
      box.append(tiles);
    }
    const footer = create('footer','');
    footer.append(button('usage','Использование'),button('exit','Завершить'));
    box.append(button('open','Открыть Докки'),footer);
    root.append(box);
    void command({action:'size', height:box.scrollHeight+32}).then(() => {
      const items = Array.from(root.querySelectorAll('button'));
      const focus = previous === 'more' ? list.children[3] : items.find(b => b.dataset.action === previous);
      (focus || root.querySelector('.open'))?.focus({preventScroll:true});
    });
  }
  window.koddiTray = (data) => {
    if (!data) {
      if (card) {
        card.hidden = true;
        root.querySelector('section')?.remove();
      }
      current = null;
      expanded = false;
      return;
    }
    ensure();
    current = data;
    card.hidden = false;
    draw();
  };
})();
