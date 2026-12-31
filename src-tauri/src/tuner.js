// Optional macOS glass calibration. Keep the main window active for live previews.
(() => {
  if (!window.koddiDesktop || self !== top || location.pathname !== '/ui/') return;
  const invoke = (data = null) => window.__TAURI_INTERNALS__.invoke('desktop', {action:'glassLook',data});
  const defaults = () => ({
    radius:30, dark:{style:0,tint:[.1961,.1961,.1961,.64],base:.8},
    light:{style:0,tint:[.8,.8,.82,.32],base:1}
  });
  const fields = [
    ['Оттенок: красный',0,255,''], ['Оттенок: зелёный',0,255,''], ['Оттенок: синий',0,255,''],
    ['Сила оттенка',0,100,'%'], ['Подложка под стеклом',30,150,'%'], ['Скругление окна',8,64,' pt']
  ];
  let dialog;
  window.koddiTuneGlass = async () => {
    if (dialog?.open) { dialog.focus(); return; }
    const saved = await invoke();
    let look = defaults();
    if (Number.isFinite(saved?.radius)) look.radius = saved.radius;
    for (const key of ['dark','light']) {
      const item = saved?.[key];
      if (item?.tint?.length === 4 && item.tint.every(Number.isFinite) && Number.isFinite(item.base)) {
        look[key] = {style:item.style === 1 ? 1 : 0, tint:item.tint, base:item.base};
      }
    }
    const modal = document.createElement('dialog');
    modal.setAttribute('aria-label','Настройка стекла');
    modal.style.cssText = 'background:transparent;border:none;padding:0;max-height:90vh;margin:auto';
    const root = document.createElement('div');
    modal.append(root);
    const ui = root.attachShadow({mode:'open'});
    ui.innerHTML = '<style>article{background:var(--side,#222);color:var(--text);padding:18px;border-radius:14px;width:440px;font:13px -apple-system,sans-serif}header,footer,label{display:flex;align-items:center;gap:8px;margin-bottom:10px}header{font-weight:600;justify-content:space-between}label span{min-width:166px}select,input{flex:1}output{min-width:50px;text-align:right}button{cursor:pointer}footer{justify-content:center}p,aside{line-height:1.45;opacity:.8}</style>' +
      '<article><header>Настройка стекла<button aria-label="Закрыть">×</button></header>' +
      '<label><span>Что настраиваем</span><select><option value="dark">Тёмная тема</option><option value="light">Светлая тема</option></select></label>' +
      '<label><span>Стиль</span><select><option>Обычное стекло</option><option>Прозрачное стекло</option></select></label>' +
      fields.map(([name,min,max]) => '<label><span>'+name+'</span><input type="range" min="'+min+'" max="'+max+'"><output></output></label>').join('') +
      '<p>Изменения видны сразу. Сила оттенка меняет цвет стекла. Подложка задаёт яркость фона под плитками.</p>' +
      '<footer><button>Сохранить</button><button>Сбросить</button><button>Копировать значения</button></footer><aside role="status"></aside></article>';
    const [theme, style] = ui.querySelectorAll('select');
    const inputs = Array.from(ui.querySelectorAll('input'));
    const [close, save, reset, copy] = ui.querySelectorAll('button');
    const status = ui.querySelector('aside');
    let queue = Promise.resolve();
    const update = (operation = {}) => {
      const data = {look:structuredClone(look), ...operation};
      queue = queue.then(() => invoke(data)).then(() => {
        window.koddiRefreshGlass?.();
        status.textContent = data.save ? 'Сохранено' : data.reset ? 'Возвращены стандартные значения' : '';
      }).catch(() => {status.textContent = 'Не удалось изменить настройки';});
    };
    const numbers = () => inputs.forEach((v,i) => { v.nextElementSibling.textContent = v.value + fields[i][3]; });
    const load = () => {
      const item = look[theme.value];
      style.selectedIndex = item.style;
      const values = [...item.tint.map((n,i) => n*(i===3 ? 100 : 255)),item.base*100,look.radius];
      inputs.forEach((input,i) => {input.value = Math.round(values[i]);});
      numbers();
    };
    theme.onchange = load;
    const change = () => {
      const [r,g,b,a,base,radius] = inputs.map(input => Number(input.value));
      look[theme.value] = {style:style.selectedIndex,tint:[r/255,g/255,b/255,a/100],base:base/100};
      look.radius = radius;
      numbers();
      update();
    };
    inputs.forEach(input => {input.oninput = change;});
    style.onchange = change;
    save.onclick = () => update({save:true});
    reset.onclick = () => {look=defaults();load();update({reset:true});};
    copy.onclick = async event => {
      if (await window.koddiClipboardWrite(JSON.stringify(look,null,2),event)) {
        status.textContent='Значения скопированы в буфер обмена';
      }
    };
    close.onclick = () => modal.close();
    modal.onclose = () => modal.remove();
    document.body.append(modal);
    load();
    dialog = modal;
    modal.showModal();
  };
})();
