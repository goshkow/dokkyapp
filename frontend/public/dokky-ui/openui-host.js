// острова OpenUI в ответе (OPENUI-DOKKY-1): модель пишет обычный текст и вставляет блоки фрагментами ```openui-lang.
// Устроено как DokiUI: фрагменты заменяются метками, метки - местами под блок, а сам блок живёт в постоянном
// узле и переносится в новое место при каждой пересборке текста, поэтому React-дерево не создаётся заново.
(() => {
  'use strict';
  const FENCE = /```openui(?:-lang)?[^\n]*\n([\s\S]*?)(```|$)/gi;
  const TOKEN = /^@@OU(\d+)@@$/;
  const SAFE_URL = /^https:\/\/[^\s"'<>]+$/i;
  const IMAGE_ARG = /(ImageBlock\(\s*|src:\s*)"((?:[^"\\]|\\.)*)"/g;

  // эмодзи в начале любой подписи блока (кнопка, продолжение, заголовок, вкладка, метка, ячейка) хост убирает из текста
  // и рисует иконкой пака: эмодзи шрифта не встаёт по центру и выглядит чужим рядом с линейными иконками. Таблица
  // эмодзи -> иконка одна, в DokiUI. Строка из одного эмодзи - аргумент звена цепочки, её рисует сам DokiUI
  const LEAD_EMOJI = /^\s*(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*)\s*/u;
  const STRING_ARG = /"((?:[^"\\]|\\.)*)"/g;
  const ICONED = '.openui-follow-up-item, .openui-button-base';
  function withIcons(code, icons) {
    return code.replace(STRING_ARG, (whole, value) => {
      const lead = value.match(LEAD_EMOJI);
      const label = lead ? value.slice(lead[0].length) : '';
      if (!label.trim()) return whole;
      let text = label;
      try { text = JSON.parse(`"${label}"`); } catch {}
      icons.set(text.trim(), window.DokiUI?.emojiIcon?.(lead[1]) || '');
      return '"' + label + '"';
    });
  }
  function paintIcons(root, icons) {
    for (const item of root.querySelectorAll(ICONED)) {
      const name = icons.get(item.textContent.trim());
      if (name) item.style.setProperty('--ou-icon', `var(--ic-${name})`); else item.style.removeProperty('--ou-icon');
    }
    if (!icons.size) return;
    // остальные подписи: иконка псевдоэлементом у самого глубокого узла с этим текстом, в разметку React не вставляем
    for (const node of root.querySelectorAll('*')) {
      if (node.closest(ICONED)) continue;
      const text = node.textContent.trim(), name = text ? icons.get(text) : '';
      const own = name && ![...node.children].some(child => child.textContent.trim() === text);
      node.classList.toggle('ou-lead-ic', Boolean(own));
      if (own) node.style.setProperty('--ou-icon', `var(--ic-${name})`);
      else if (node.style.getPropertyValue('--ou-icon')) node.style.removeProperty('--ou-icon');
    }
  }
  // inline Markdown (**, *, `, ~~, [текст](https://...)) во всех компонентах OpenUI и DokiUI.
  // исходный Text-узел оставляем в DOM пустым, а разметку кладём рядом в <span class="ou-md">: React не теряет ссылку на узел при перерисовке
  const MD_SKIP = 'script,style,code,pre,svg,textarea,input,.ou-md,.openui-mark-down-renderer,.openui-code-block';
  const MD_HINT = /_[^_\s]|\*\*|__|`|~~|\*[^\s*]|\]\(https?:\/\//;
  const MD_TOKEN = /`([^`\n]+)`|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|~~([^~\n]+?)~~|\[([^\[\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(?<![\w*])\*([^*\n]+?)\*(?![\w*])|(?<![\w_])_([^_\n]+?)_(?![\w_])/g;
  function buildInlineMd(text, depth = 0, links = true) {
    const frag = document.createDocumentFragment();
    if (depth > 4) { frag.append(document.createTextNode(text)); return frag; }
    // локальный RegExp на каждый уровень рекурсии: общий /g сбрасывал бы lastIndex в 0
    const rx = new RegExp(MD_TOKEN.source, 'g');
    let last = 0, match;
    while ((match = rx.exec(text))) {
      if (match.index > last) frag.append(document.createTextNode(text.slice(last, match.index)));
      if (match[1] !== undefined) {
        const el = document.createElement('code'); el.className = 'ou-md-code'; el.textContent = match[1]; frag.append(el);
      } else if (match[2] !== undefined || match[3] !== undefined) {
        const el = document.createElement('strong'); el.append(buildInlineMd(match[2] ?? match[3], depth + 1, links)); frag.append(el);
      } else if (match[4] !== undefined) {
        const el = document.createElement('del'); el.append(buildInlineMd(match[4], depth + 1, links)); frag.append(el);
      } else if (match[5] !== undefined && match[6] !== undefined) {
        const href = safeLink(match[6]);
        if (href && links) {
          const el = document.createElement('a'); el.href = href; el.target = '_blank'; el.rel = 'noopener noreferrer';
          el.append(buildInlineMd(match[5], depth + 1, false)); frag.append(el);
        } else if (href) frag.append(buildInlineMd(match[5], depth + 1, false));
        else frag.append(document.createTextNode(match[0]));
      } else if (match[7] !== undefined || match[8] !== undefined) {
        const el = document.createElement('em'); el.append(buildInlineMd(match[7] ?? match[8], depth + 1, links)); frag.append(el);
      }
      last = match.index + match[0].length;
    }
    if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
    return frag;
  }
  // из разбора сайта и клиента берём только текст и семантику Markdown, без HTML-атрибутов модели
  const MD_TAGS = new Set(['STRONG', 'EM', 'DEL', 'S', 'CODE', 'BR', 'A', 'P', 'UL', 'OL', 'LI', 'BLOCKQUOTE',
    'PRE', 'HR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'THEAD', 'TBODY', 'TH', 'TR', 'TD']);
  function markdownFragment(raw, parent) {
    const links = !parent.closest('a,button,[role="button"],[role="link"]');
    const render = window.DokiUIHost?.markdown;
    if (!render || (!raw.includes('\n') && !/^ *(?:#{1,6} |[-+*>] |\d+\. )/.test(raw) && !raw.includes('\\'))) return buildInlineMd(raw, 0, links);
    const template = document.createElement('template');
    try { template.innerHTML = render(raw.replace(/</g, '&lt;')); }
    catch { return buildInlineMd(raw, 0, links); }
    const frag = document.createDocumentFragment();
    function copy(from, to, depth) {
      if (depth > 32) { to.append(from.textContent); return; }
      for (const child of from.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) { to.append(child.data); continue; }
        if (!MD_TAGS.has(child.nodeName)) { to.append(child.textContent); continue; }
        const el = document.createElement(child.localName);
        if (child.nodeName === 'A') {
          const href = safeLink(child.getAttribute('href'));
          if (!links || !href) { to.append(child.textContent); continue; }
          el.href = href; el.target = '_blank'; el.rel = 'noopener noreferrer';
        }
        copy(child, el, depth + 1);
        to.append(el);
      }
    }
    copy(template.content, frag, 0);
    return frag;
  }
  function paintMarkdown(root) {
    if (!root) return;
    for (const span of root.querySelectorAll('.ou-md')) {
      if (span._ouSource && span._ouSource.parentNode !== span.parentNode) span.remove();
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let cur;
    while ((cur = walker.nextNode())) nodes.push(cur);
    for (const node of nodes) {
      const parent = node.parentElement;
      if (!parent || parent.closest(MD_SKIP)) continue;
      const raw = node.nodeValue || '';
      if (!raw) {
        if (node._ouSpan && !node._ouSpan.isConnected) node._ouSpan = null;
        continue;
      }
      if (!MD_HINT.test(raw) && !/(?:^|\n) *(?:#{1,6} |[-+*>] |\d+\. |\|.*\|)/.test(raw)) {
        if (node._ouSpan) { node._ouSpan.remove(); node._ouSpan = null; }
        continue;
      }
      const frag = markdownFragment(raw, parent);
      if (!frag.querySelector('*') && frag.textContent === raw) {
        node._ouSpan?.remove(); node._ouSpan = null;
        continue;
      }
      let span = node._ouSpan;
      if (!span || span.parentNode !== parent) {
        span = document.createElement('span');
        span.className = 'ou-md';
        span._ouSource = node;
        node._ouSpan = span;
        node.after(span);
      }
      span.replaceChildren(frag);
      node.nodeValue = '';
    }
  }
  // чтобы и прелоудер карты, и сама карта стояли ровно на месте элемента в root (не выше и не ниже остальных частей)
  // карты в OpenUI нет: строку `имя = Map([MapPin("Название", широта, долгота), ...])` заменяем на встроенный слот OuMap("имя"),
  const MAP_HEAD = /^\s*([A-Za-z_]\w*)\s*=\s*Map\(/;
  const MAP_LINE = /^\s*([A-Za-z_]\w*)\s*=\s*Map\(\s*\[([\s\S]*)\]\s*\)\s*$/;
  const PIN = /MapPin\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/g;
  function withMap(code) {
    const maps = new Map();
    const kept = code.split('\n').map(line => {
      const head = line.match(MAP_HEAD);
      if (!head) return line;
      const whole = line.match(MAP_LINE);
      if (whole) {
        const pins = [...whole[2].matchAll(PIN)].map(([, name, lat, lon]) => {
          let text = name; try { text = JSON.parse(`"${name}"`); } catch {}
          return {name: text, geo: [Number(lat), Number(lon)]};
        }).filter(pin => Math.abs(pin.geo[0]) <= 90 && Math.abs(pin.geo[1]) <= 180);
        if (pins.length) {
          maps.set(whole[1], pins);
          return `${whole[1]} = OuMap(${JSON.stringify(whole[1])})`;
        }
        return '';
      }
      return line;
    });
    return {code: kept.join('\n'), maps};
  }
  // корень обязан быть Card; если модель начала сразу с шагов или таблицы, оборачиваем, а не теряем блок
  function withCardRoot(code) {
    const head = code.match(/^\s*root\s*=\s*([A-Za-z]+)\(/);
    return head && head[1] !== 'Card' ? code.replace(/^\s*root\s*=\s*/, 'root = Card([ouRoot])\nouRoot = ') : code;
  }
  // вместо адреса модель пишет, что должно быть на фото: такой запрос ищет наш сервер, а чужой https-адрес он же
  // скачивает и чистит - браузер не ходит на сайты из ответа. Оба ответа приходят не сразу: пока картинки нет,
  // в коде пустой адрес, а блок пересобирается, когда она нашлась. Найденное общее на страницу, повторный ответ не ищет заново
  const IMAGES = new Map();
  // размер картинки узнаём до показа: миниатюру в десятки пикселей (42×80 из карточки магазина) растянутой не показываем,
  // а по размеру фото раскладка решает, встать ли ему сбоку от текста
  const MIN_SIDE = 240, SIZES = new Map();
  function measured(url) {
    if (!url) return Promise.resolve('');
    return new Promise(resolve => {
      let settled = false;
      const done = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      const timer = setTimeout(() => done(''), 6000);
      const probe = new Image();
      probe.referrerPolicy = 'no-referrer';
      probe.onload = () => {
        SIZES.set(url, [probe.naturalWidth, probe.naturalHeight]);
        done(Math.max(probe.naturalWidth, probe.naturalHeight) >= MIN_SIDE ? url : '');
      };
      // битая или заблокированная картинка не должна попадать в галерею пустым чёрным прямоугольником
      probe.onerror = () => done('');
      probe.src = url;
    });
  }
  async function loadImage(images, kind, value) {
    // даже замер размера не должен отправлять запрос на адрес из ответа
    try {
      const url = await images?.[kind]?.(value);
      return typeof url === 'string' && /^(blob:|data:image\/)/i.test(url) ? await measured(url) : '';
    } catch { return ''; }
  }
  function imageUrl(kind, value, island) {
    const key = kind + '\n' + value;
    let entry = IMAGES.get(key);
    if (!entry) {
      entry = {url: null, islands: new Set()};
      IMAGES.set(key, entry);
      loadImage(island.options.images, kind, value).then(url => {
        entry.url = url;
        for (const one of entry.islands) one.refresh();
        entry.islands.clear();
      });
    }
    if (entry.url === null) entry.islands.add(island);
    return entry.url || '';
  }
  // недописанную строку с картинкой не отдаём, иначе поиск получит обрывок запроса
  function withImages(code, streaming, island) {
    if (streaming) {
      const cut = code.lastIndexOf('\n');
      if (/ImageBlock|ImageGallery|ListItem|src:/.test(code.slice(cut + 1))) code = code.slice(0, cut + 1);
    }
    return code.replace(IMAGE_ARG, (whole, head, value) => {
      let text = value; try { text = JSON.parse(`"${value}"`); } catch {}
      text = text.trim();
      if (!text) return head + '""';
      return head + JSON.stringify(imageUrl(/^https:\/\//i.test(text) ? 'proxy' : 'find', text, island));
    });
  }
  // заготовки Докки внутри OpenUI (OPENUI-NATIVE): цепочка, лента событий, полка карточек со шторкой, сравнение
  // вариантов, рецепт с порциями и показатели - компоненты той же библиотеки, а рисует их DokiUI внутри карточки.
  // Модель знает один язык блоков вместо двух. zod бандл наружу не отдаёт, поэтому схемы собраны из полей встроенных компонентов
  let OPTIONS = null, DOKI_SEQ = 0, STREAMING = null, ACTIVE_ISLAND = null;
  const NATIVE_IMAGE_FIELDS = {Image: 'src', ImageBlock: 'src', ImageText: 'src', ImageTextLarge: 'src',
    ContextCardItem: 'bgImageSrc', VisualCardItem: 'bgImageSrc'};
  // встроенные карточки обходят withImages: подменяем адрес до того, как React создаст img или фон
  function protectNativeImages(value, island, depth = 0) {
    if (!island || depth > 30 || !value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => protectNativeImages(item, island, depth + 1));
    const out = {...value};
    for (const [key, item] of Object.entries(value)) out[key] = protectNativeImages(item, island, depth + 1);
    const protectedImage = raw => {
      const source = typeof raw === 'string' ? raw.trim() : '';
      if (source && [...IMAGES.values()].some(entry => entry.url === source)) return source;
      const url = /^https:\/\//i.test(source), scheme = /^[a-z][a-z0-9+.-]*:/i.test(source);
      const find = source && !scheme && window.DokiUIHost?.isPrivate?.() === false;
      return source && (!island.streaming || !value.partial) && (url || find)
        ? imageUrl(url ? 'proxy' : 'find', source, island) : '';
    };
    const field = NATIVE_IMAGE_FIELDS[value.typeName];
    if (field && out.props && Object.prototype.hasOwnProperty.call(out.props, field))
      out.props[field] = protectedImage(out.props[field]);
    if (value.typeName === 'ImageGallery' && Array.isArray(out.props?.images)) {
      const next = [];
      for (const image of out.props.images) {
        const raw = typeof image?.src === 'string' ? image.src.trim() : '';
        const resolved = protectedImage(raw);
        if (resolved) {
          next.push({...image, src: resolved});
          continue;
        }
        // пока картинка грузится (entry.url === null) оставляем слот; если не загрузилась (entry.url === ''), убираем пустой блок
        const kind = /^https:\/\//i.test(raw) ? 'proxy' : 'find';
        const entry = raw ? IMAGES.get(kind + '\n' + raw) : null;
        if (entry && entry.url === null) next.push({...image, src: ''});
      }
      out.props.images = next;
    }
    // встроенный список источников запрашивает favicon напрямую у Google; ссылки уже есть в тексте ответа
    if (value.typeName === 'Card' && out.props?.sources) out.props.sources = [];
    const markdownField = {MarkDownRenderer: 'textMarkdown', TextContent: 'text', ContextCardItem: 'body'}[value.typeName];
    if (markdownField && typeof out.props?.[markdownField] === 'string')
      out.props[markdownField] = out.props[markdownField].replace(/!\s*\[/g, '[');
    return out;
  }
  const DOKI_IMAGES = new Map();
  function dokiImage(value) {
    const kind = /^https:\/\//i.test(value) ? 'proxy' : 'find';
    const key = kind + '\n' + value;
    if (!DOKI_IMAGES.has(key)) DOKI_IMAGES.set(key, loadImage(OPTIONS?.images, kind, value));
    return DOKI_IMAGES.get(key);
  }
  const itemsOf = list => (Array.isArray(list) ? list : []).map(item => item?.props || item).filter(item => item && typeof item === 'object');
  // название карточки DokiUI выводит простым текстом: ссылку markdown в нём ([Модель](https://...)) делим на название и адрес карточки
  function titled(value, url) {
    const match = /^\s*\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)\s*$/.exec(String(value ?? ''));
    return match ? [match[1], url || match[2]] : [value, url];
  }
  function safeLink(value) {
    if (typeof value !== 'string' || !/^https?:\/\/[^\s]+$/i.test(value.trim())) return '';
    try { const url = new URL(value.trim()); return !url.username && !url.password ? url.href : ''; } catch { return ''; }
  }
  function dokiBlock(React, build) {
    return function DokiBlock({props}) {
      const ref = React.useRef(null), streaming = React.useContext(STREAMING);
      let key = '';
      try { key = JSON.stringify(props); } catch {}
      React.useEffect(() => {
        const box = ref.current;
        if (!box || !window.DokiUI) return undefined;
        const mountNow = () => {
          let seq = 0;
          const pending = [];
          const walk = list => (list || []).filter(Boolean).map(node => {
            const id = ++seq, p = {};
            for (const [name, value] of Object.entries(node.p || {})) if (value !== undefined && value !== null && value !== '') p[name] = value;
            if (typeof p.image === 'string') { pending.push([id, p.image]); p.image = {}; }
            return {id, c: node.c, p, ...(node.k ? {k: walk(node.k)} : {})};
          });
          let ctl;
          try {
            const nodes = walk(build(props || {}, streaming));
            if (!nodes.length) return;
            ctl = window.DokiUI.mount({type: 'ui', v: 1, key: 'ou-doki-' + (++DOKI_SEQ), state: {}, lets: [], nodes});
          } catch { return; }
          box.replaceChildren(ctl.root);
          paintMarkdown(ctl.root);
          // пустой адрес тоже передаём: место ненайденного фото убирается, а не мерцает вечно
          for (const [id, value] of pending) dokiImage(value).then(url => { if (ctl.root.isConnected) ctl.images.get(id)?.(url); });
        };
        // первый показ сразу (0 мс), чтобы не было пустой вспышки после снятия скелетона; последующие кадры сглаживаем
        if (!box.firstChild) { mountNow(); return undefined; }
        const timer = setTimeout(mountNow, 120);
        return () => clearTimeout(timer);
      }, [key, streaming]);
      return React.createElement('div', {ref, className: 'ou-doki'});
    };
  }
  function dokkyLibrary(lib) {
    if (lib.dokkyLibrary) return lib.dokkyLibrary;
    const C = lib.openuiChatLibrary.components;
    STREAMING ??= lib.React.createContext(true);
    ACTIVE_ISLAND ??= lib.React.createContext(null);
    const text = C.StepsItem.props.shape.title, number = C.Slice.props.shape.value, flag = C.Separator.props.shape.decorative;
    const words = C.TagBlock.props.shape.tags;
    const shape = fields => C.StepsItem.props.omit({title: true, details: true}).extend(fields);
    const part = (name, fields, description) => ({name, props: shape(fields), description, component: () => null});
    const Stage = part('Stage', {title: text, detail: text.optional(), icon: text.optional()}, 'Звено цепочки');
    const Moment = part('Moment', {time: text, title: text, detail: text.optional(), image: text.optional()}, 'Событие ленты');
    const Pick = part('Pick', {name: text, detail: text.optional(), image: text.optional(), price: text.optional(),
      rating: number.or(text).optional(), why: text.optional(), url: text.optional()}, 'Карточка полки');
    const Variant = part('Variant', {title: text, detail: text.optional(), pros: words.optional(), cons: words.optional(),
      image: text.optional(), badge: text.optional(), best: flag, url: text.optional()}, 'Вариант сравнения');
    const Ingredient = part('Ingredient', {name: text, qty: text.optional(), unit: text.optional()}, 'Продукт рецепта');
    const Cook = part('Cook', {text, seconds: number.optional()}, 'Шаг рецепта');
    const Stat = part('Stat', {value: text, label: text, delta: text.optional()}, 'Показатель');
    const block = (name, fields, description, build) => ({name, props: shape(fields), description, component: dokiBlock(lib.React, build)});
    const kids = (list, c, fields) => itemsOf(list).map((item, index) => ({c, p: fields(item, index)}));
    // место незаконченной части: React держит порядок частей, а скелетон в место вставляет сам остров
    const wait = {name: 'OuWait', props: shape({slot: text}), description: 'Место части, которая ещё пишется',
      component: function OuWait({props}) {
        const island = lib.React.useContext(ACTIVE_ISLAND)?.island, slot = props?.slot || '';
        const ref = lib.React.useCallback(box => { if (box && island) island.placeSkeleton(slot, box); }, [island, slot]);
        return lib.React.createElement('div', {ref, className: 'ou-wait', 'data-slot': slot});
      }};
    // встроенный слот карты: рендерится ровно в позиции элемента Map в root, сохраняя DOM-узел с тайлами между перерисовками
    const mapSlot = {name: 'OuMap', props: shape({slot: text}), description: 'Карта точек на своём месте в карточке',
      component: function OuMap({props}) {
        const island = lib.React.useContext(ACTIVE_ISLAND)?.island, slot = props?.slot || '';
        const ref = lib.React.useCallback(box => { if (box && island) island.placeMap(slot, box); }, [island, slot]);
        return lib.React.createElement('div', {ref, className: 'ou-map-slot', 'data-map-slot': slot});
      }};
    const components = [Stage, Moment, Pick, Variant, Ingredient, Cook, Stat, wait, mapSlot,
      block('Flow', {title: text, items: Stage.props.array()}, 'Цепочка: как устроено, причины, этапы', p =>
        [{c: 'flow', p: {title: p.title}, k: kids(p.items, 'stage', i => ({title: i.title, detail: i.detail, icon: i.icon}))}]),
      block('Timeline', {title: text, items: Moment.props.array()}, 'События по датам или часам', p =>
        [{c: 'timeline', p: {title: p.title}, k: kids(p.items, 'at', i => ({time: i.time, title: i.title, detail: i.detail, image: i.image}))}]),
      block('Shelf', {title: text, items: Pick.props.array()}, 'Полка карточек с фото, нажатие открывает подробности', (p, streaming) =>
        [{c: 'shelf', p: {title: p.title}, k: kids(p.items, 'pick', (i, index) => {
          const misplacedUrl = safeLink(i.why) || safeLink(i.rating);
          const [name, namedUrl] = titled(i.name, safeLink(i.url) || misplacedUrl);
          const url = safeLink(namedUrl);
          const why = (!safeLink(i.why) && i.why) || (typeof i.rating === 'string' && !safeLink(i.rating) ? i.rating : '');
          // без уточнения название может означать другое: например, блюдо вместо заведения
          const hint = typeof i.detail === 'string' ? i.detail.split(/[.;\n]/, 1)[0].replace(/https?:\/\/\S+/gi, '').replace(/\d+/g, '').trim() : '';
          const canSearch = !streaming && index < 6 && window.DokiUIHost?.isPrivate?.() === false;
          const fallback = canSearch && hint.length >= 3 ? `${String(name || '').trim()} ${hint}`.trim().slice(0, 160) : '';
          const image = typeof i.image === 'string' && i.image.trim() ? i.image.trim() : (fallback.length >= 2 ? fallback : '');
          return {name, detail: i.detail, image, price: i.price, rating: typeof i.rating === 'number' ? i.rating : undefined, why, url};
        })}]),
      block('Compare', {title: text, items: Variant.props.array()}, 'Варианты рядом, лучший выделен', p =>
        [{c: 'compare', p: {title: p.title}, k: itemsOf(p.items).map(i => { const [title, url] = titled(i.title, i.url);
          return {c: 'variant', p: {title, detail: i.detail, image: i.image, badge: i.badge, best: i.best || undefined, url},
            k: [...(i.pros || []).map(item => ({c: 'plus', p: {text: item}})), ...(i.cons || []).map(item => ({c: 'minus', p: {text: item}}))]}; })}]),
      block('Recipe', {title: text, servings: number.optional(), minutes: number.optional(), image: text.optional(),
        ingredients: Ingredient.props.array(), steps: Cook.props.array()}, 'Рецепт с пересчётом порций и таймерами', p =>
        [{c: 'recipe', p: {title: p.title, servings: p.servings, time: p.minutes, image: p.image},
          k: [...kids(p.ingredients, 'ing', i => ({name: i.name, qty: i.qty, unit: i.unit})), ...kids(p.steps, 'cook', i => ({text: i.text, timer: i.seconds}))]}]),
      block('Stats', {items: Stat.props.array()}, 'Крупные числа сеткой', p =>
        [{c: 'stats', p: {}, k: kids(p.items, 'stat', i => ({value: i.value, label: i.label, delta: i.delta}))}]),
    ];
    // slots - куда блок можно класть: в карточку, во вкладку и в раскрывающуюся секцию, как встроенные блоки
    const add = components.map(item => {
      const component = {...item, ref: item.props};
      return ['DokiBlock', 'OuWait', 'OuMap'].includes(item.component.name) ? {component, slots: ['Card', 'TabItem', 'AccordionItem', 'SectionItem']} : component;
    });
    const card = {...C.Card, component: function SafeCard(args) {
      const island = lib.React.useContext(ACTIVE_ISLAND)?.island;
      const props = protectNativeImages({type: 'element', typeName: 'Card', props: args.props}, island).props;
      return lib.React.createElement(C.Card.component, {...args, props});
    }};
    lib.dokkyLibrary = lib.openuiChatLibrary.extend({components: {add, override: [card]}});
    return lib.dokkyLibrary;
  }

  // SKELETON-TYPES-1: пока фрагмент пишется, в рендер уходят только законченные части, а на месте остальных стоит скелетон
  // их типа и размера: картинка - скруглённый блок, подборка - карточки одна за другой, таблица - строки по мере данных.
  // Разбор - по самому коду фрагмента: строка `имя = Компонент(...)`, её массив и ссылки на другие имена
  const KEYWORDS = new Set(['true', 'false', 'null', 'undefined']);
  function scanStatements(code) {
    const list = []; let start = 0, depth = 0, quote = false, escape = false;
    const push = (end, closed) => {
      const text = code.slice(start, end);
      const head = text.match(/^\s*([A-Za-z_]\w*)\s*=\s*/);
      if (head) list.push({name: head[1], expr: text.slice(head[0].length), closed});
    };
    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (quote) { if (escape) escape = false; else if (ch === '\\') escape = true; else if (ch === '"') quote = false; continue; }
      if (ch === '"') quote = true;
      else if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
      else if (ch === '\n' && depth === 0) { push(i, true); start = i + 1; }
    }
    // последняя строка закончена, только если фрагмент закрыт: в потоке она может ещё расти
    push(code.length, depth === 0 && !quote);
    return list;
  }
  // аргументы верхнего уровня внутри скобок, начиная с позиции открывающей скобки; open - скобка ещё не закрыта
  function splitTop(text, from) {
    const items = []; let depth = 0, quote = false, escape = false, part = '', i = from + 1;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (quote) { part += ch; if (escape) escape = false; else if (ch === '\\') escape = true; else if (ch === '"') quote = false; continue; }
      if (ch === '"') { quote = true; part += ch; continue; }
      if ('([{'.includes(ch)) depth++;
      if (')]}'.includes(ch)) { if (!depth) return {items: part.trim() ? [...items, part.trim()] : items, open: false}; depth--; }
      if (ch === ',' && !depth) { items.push(part.trim()); part = ''; continue; }
      part += ch;
    }
    return {items: part.trim() ? [...items, part.trim()] : items, open: true};
  }
  function firstString(text) {
    const match = String(text || '').match(/"((?:[^"\\]|\\.)*)"?/);
    if (!match) return '';
    try { return JSON.parse(`"${match[1].replace(/\\$/, '')}"`); } catch { return match[1]; }
  }
  function refsOf(expr) {
    const refs = new Set(); let quote = false, escape = false;
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (quote) { if (escape) escape = false; else if (ch === '\\') escape = true; else if (ch === '"') quote = false; continue; }
      if (ch === '"') { quote = true; continue; }
      if (!/[A-Za-z_]/.test(ch) || /[\w@.$]/.test(expr[i - 1] || '')) continue;
      let end = i; while (end < expr.length && /\w/.test(expr[end])) end++;
      const word = expr.slice(i, end), next = expr.slice(end).match(/^\s*(.)/)?.[1];
      if (next !== '(' && next !== ':' && !KEYWORDS.has(word)) refs.add(word);
      i = end - 1;
    }
    return refs;
  }
  // что пишется в части: тип, сколько в ней элементов и что о них уже известно
  function partInfo(statement, byName) {
    const expr = statement?.expr || '';
    const type = expr.match(/^\s*([A-Za-z]\w*)\s*\(/)?.[1] || '';
    const info = {type, items: [], open: !statement?.closed, cols: [], rows: 0};
    if (!type) return info;
    const call = splitTop(expr, expr.indexOf('('));
    const array = call.items.find(item => item.startsWith('['));
    if (array !== undefined) {
      const list = splitTop(array, 0);
      info.open = info.open && list.open;
      info.items = list.items.map(item => {
        const ref = item.match(/^([A-Za-z_]\w*)$/)?.[1];
        const target = ref && byName.get(ref);
        const source = target ? (target.closed ? target.expr : '') : (ref ? '' : item);
        return {title: firstString(source), known: Boolean(target ? target.closed : !ref && /\)\s*$/.test(item))};
      });
    }
    if (type === 'Table' && array !== undefined) {
      info.cols = info.items.map(item => item.title);
      const sizes = splitTop(array, 0).items.map(col => {
        const inner = col.indexOf('[');
        return inner < 0 ? 0 : splitTop(col, inner).items.length;
      });
      info.rows = Math.max(0, ...sizes);
    }
    if (type === 'ImageBlock' || type === 'Image') info.title = firstString(call.items[1] || '');
    return info;
  }
  function analyze(code) {
    const statements = scanStatements(code);
    const byName = new Map(statements.map(item => [item.name, item]));
    const root = byName.get('root');
    let parts = [];
    if (root) {
      const head = root.expr.match(/^\s*([A-Za-z]\w*)\s*\(/)?.[1];
      if (head && head !== 'Card') parts = ['root'];
      else if (head === 'Card') {
        const call = splitTop(root.expr, root.expr.indexOf('('));
        const array = call.items.find(item => item.startsWith('['));
        if (array !== undefined) {
          const list = splitTop(array, 0);
          // последнее имя в недописанном списке может ещё расти: «pi» станет «picks»
          parts = (list.open ? list.items.slice(0, -1) : list.items).filter(item => /^[A-Za-z_]\w*$/.test(item));
        }
      }
    }
    return {statements, byName, root, parts};
  }
  const IMAGE_PART = /^(ImageBlock|ImageGallery|Image)$/;
  // готова ли часть: строка дописана, всё, на что она ссылается, тоже готово, а у отдельной картинки уже есть ответ поиска
  function readyParts(plan, streaming, island) {
    const ready = new Set(), seen = new Map();
    const check = name => {
      if (seen.has(name)) return seen.get(name);
      seen.set(name, false);
      const statement = plan.byName.get(name);
      let ok = Boolean(statement) && (statement.closed || !streaming);
      if (!statement && !streaming) ok = true;
      if (ok && statement) {
        for (const ref of refsOf(statement.expr)) {
          if (ref === name) continue;
          if (!plan.byName.has(ref)) { if (streaming) { ok = false; break; } continue; }
          if (!check(ref)) { ok = false; break; }
        }
      }
      if (ok && statement && IMAGE_PART.test(partInfo(statement, plan.byName).type)) {
        for (const [, , value] of statement.expr.matchAll(IMAGE_ARG)) if (imagePending(value, island)) { ok = false; break; }
      }
      seen.set(name, ok);
      if (ok) ready.add(name);
      return ok;
    };
    for (const statement of plan.statements) check(statement.name);
    return ready;
  }
  function imagePending(value, island) {
    let text = value; try { text = JSON.parse(`"${value}"`); } catch {}
    text = text.trim();
    if (!text) return false;
    const kind = /^https:\/\//i.test(text) ? 'proxy' : 'find';
    imageUrl(kind, text, island);
    return IMAGES.get(kind + '\n' + text)?.url === null;
  }
  // в рендер - корень и законченные части, а на месте остальных частей root - компонент-место OuWait: в нём стоит скелетон
  // этой части, поэтому порядок частей не сбивается, даже если фото ещё ищется, а следующие части уже готовы
  function renderCode(code, ready, plan, island, streaming) {
    const statements = scanStatements(code);
    const root = statements.find(item => item.name === 'root');
    if (root && !/^\s*Card\s*\(/.test(root.expr) && !ready.has('root')) return 'root = Card([ouWaitRoot])\nouWaitRoot = OuWait("root")';
    // корень Card нужен сразу - в нём места частей; корень другого типа сам и есть часть и ждёт, как остальные
    const kept = statements.filter(item => ready.has(item.name) || item === root).map(item => `${item.name} = ${item.expr.trim()}`);
    for (const name of plan.parts) {
      if (ready.has(name) || name === 'root' || (!streaming && !plan.byName.has(name))) continue;
      kept.push(`${name} = OuWait(${JSON.stringify(name)})`);
    }
    return kept.join('\n');
  }
  const SK_KIND = {
    ImageBlock: 'image', Image: 'image', ImageGallery: 'gallery', Shelf: 'shelf', ListBlock: 'list', Compare: 'compare',
    Table: 'table', EditableTable: 'table', Stats: 'stats', BarChart: 'bars', HorizontalBarChart: 'hbars', LineChart: 'linechart',
    AreaChart: 'linechart', RadarChart: 'donut', PieChart: 'donut', RadialChart: 'donut', SingleStackedBarChart: 'hbars',
    ScatterChart: 'linechart', Steps: 'steps', Timeline: 'steps', Flow: 'flow', Recipe: 'recipe', Map: 'map', TextCallout: 'callout',
    Callout: 'callout', FollowUpBlock: 'pills', Buttons: 'pills', TagBlock: 'tags', Tabs: 'tabs', CodeBlock: 'code',
  };
  // сколько элементов показать, пока число ещё растёт: уже начатые и одно место под следующий
  const SK_DEFAULT = {gallery: 3, shelf: 3, list: 3, compare: 2, stats: 3, bars: 6, hbars: 4, steps: 3, flow: 3, pills: 2, tags: 4};
  function skNode(tag, cls, text) {
    const node = document.createElement(tag); node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function skLine(width) { const line = skNode('span', 'ou-sk-line'); if (width) line.style.width = width; return line; }
  class SkeletonPart {
    constructor(kind) {
      this.kind = kind; this.el = skNode('div', `ou-sk ou-sk-${kind}`); this.el.setAttribute('aria-hidden', 'true');
      this.list = null; this.build();
    }
    build() {
      const el = this.el, kind = this.kind;
      if (kind === 'image') { el.append(skNode('span', 'ou-sk-media')); this.caption = skNode('span', 'ou-sk-caption'); el.append(this.caption); return; }
      if (kind === 'map') { el.append(skNode('span', 'ou-sk-media ou-sk-map-area')); return; }
      if (['shelf', 'compare', 'list', 'stats', 'steps', 'flow', 'gallery', 'pills', 'tags', 'bars', 'hbars'].includes(kind)) {
        if (['shelf', 'compare', 'list', 'flow'].includes(kind)) el.append(skLine('34%'));
        this.list = skNode('div', 'ou-sk-items'); el.append(this.list); return;
      }
      if (kind === 'table') { this.head = skNode('div', 'ou-sk-row ou-sk-head'); this.list = skNode('div', 'ou-sk-rows'); el.append(this.head, this.list); return; }
      if (kind === 'linechart') { el.innerHTML = '<svg class="ou-sk-chart" viewBox="0 0 300 120" preserveAspectRatio="none"><path d="M0 96 C40 90 60 60 100 66 S160 30 200 42 S260 18 300 24"/></svg>'; return; }
      if (kind === 'donut') { el.append(skNode('span', 'ou-sk-ring'), skNode('div', 'ou-sk-legend')); el.lastChild.append(skLine('70%'), skLine('54%'), skLine('62%')); return; }
      if (kind === 'recipe') { el.append(skNode('span', 'ou-sk-media'), skLine('46%')); const cols = skNode('div', 'ou-sk-cols'); for (let i = 0; i < 2; i++) { const col = skNode('div', 'ou-sk-col'); col.append(skLine('80%'), skLine('64%'), skLine('72%')); cols.append(col); } el.append(cols); return; }
      if (kind === 'tabs') { const bar = skNode('div', 'ou-sk-tabbar'); for (let i = 0; i < 3; i++) bar.append(skNode('span', 'ou-sk-pill')); el.append(bar, skLine('90%'), skLine('70%')); return; }
      if (kind === 'code') { el.append(skLine('40%'), skLine('76%'), skLine('58%'), skLine('66%')); return; }
      if (kind === 'callout') { el.append(skLine('38%'), skLine('86%')); return; }
      el.append(skLine('42%'), skLine('88%'), skLine('64%'));
    }
    item(index) {
      const kind = this.kind;
      const node = skNode('div', `ou-sk-item ou-sk-${kind}-item`);
      node.style.setProperty('--ou-sk-i', String(index));
      if (kind === 'shelf' || kind === 'gallery') node.append(skNode('span', 'ou-sk-media'));
      if (kind === 'stats') node.append(skNode('span', 'ou-sk-big'));
      if (kind === 'steps' || kind === 'flow') node.append(skNode('span', 'ou-sk-dot'));
      if (kind === 'list') node.append(skNode('span', 'ou-sk-thumb'));
      if (kind === 'bars' || kind === 'hbars') { node.style.setProperty('--ou-sk-h', `${38 + ((index * 37) % 55)}%`); return node; }
      if (kind === 'pills' || kind === 'tags') return node;
      if (kind !== 'gallery') { const text = skNode('div', 'ou-sk-copy'); text.append(skNode('span', 'ou-sk-title'), skLine('82%')); if (kind === 'compare') text.append(skLine('70%'), skLine('76%')); node.append(text); }
      return node;
    }
    fill(info) {
      if (this.kind === 'image') { this.caption.textContent = info.title || ''; return; }
      if (this.kind === 'table') { this.fillTable(info); return; }
      if (!this.list) return;
      const known = info.items.length, base = SK_DEFAULT[this.kind] || 3;
      // пока массив пишется - начатые элементы и одно место под следующий, без данных - типичное число
      const count = !known ? base : known + (info.open ? 1 : 0);
      while (this.list.children.length < count) this.list.append(this.item(this.list.children.length));
      while (this.list.children.length > count) this.list.lastChild.remove();
      [...this.list.children].forEach((node, index) => {
        const item = info.items[index];
        node.classList.toggle('is-known', Boolean(item?.known));
        const title = node.querySelector('.ou-sk-title');
        if (title) title.textContent = item?.known ? item.title : '';
      });
    }
    fillTable(info) {
      const cols = Math.max(2, info.cols.length || 3);
      while (this.head.children.length < cols) this.head.append(skNode('span', 'ou-sk-cell'));
      while (this.head.children.length > cols) this.head.lastChild.remove();
      [...this.head.children].forEach((cell, index) => { cell.textContent = info.cols[index] || ''; });
      const rows = Math.max(info.rows + (info.open ? 1 : 0), 2);
      while (this.list.children.length < rows) {
        const row = skNode('div', 'ou-sk-row ou-sk-item');
        row.style.setProperty('--ou-sk-i', String(this.list.children.length));
        this.list.append(row);
      }
      while (this.list.children.length > rows) this.list.lastChild.remove();
      for (const row of this.list.children) {
        while (row.children.length < cols) row.append(skLine());
        while (row.children.length > cols) row.lastChild.remove();
      }
      this.el.style.setProperty('--ou-sk-cols', String(cols));
    }
  }

  let bundle = null;

  // 3 МБ бандла грузятся, только когда в ответе впервые встретился блок
  function loadBundle(base, version = '') {
    if (window.__OpenUI) return Promise.resolve(window.__OpenUI);
    bundle ??= new Promise((resolve, reject) => {
      const tail = version ? '?v=' + encodeURIComponent(version) : '';
      const css = document.createElement('link');
      css.rel = 'stylesheet'; css.href = base + 'openui-styles.css' + tail;
      document.head.prepend(css);
      const script = document.createElement('script');
      script.src = base + 'openui-bundle.min.js' + tail;
      script.onload = () => window.__OpenUI ? resolve(window.__OpenUI) : reject(new Error('OpenUI не загрузился'));
      script.onerror = () => { bundle = null; css.remove(); reject(new Error('OpenUI не загрузился')); };
      document.head.append(script);
    });
    return bundle;
  }

  class Island {
    constructor(options) {
      this.options = options;
      this.live = false;
      OPTIONS ??= options;
      this.el = document.createElement('div'); this.el.className = 'ou-island';
      // скелетоны частей стоят под уже нарисованными частями, каждая - своей формы (SKELETON-TYPES-1)
      this.skeletons = document.createElement('div'); this.skeletons.className = 'ou-skeletons';
      this.parts = new Map();
      this.mount = document.createElement('div');
      this.el.append(this.mount, this.skeletons);
      if (options.streaming) this.paintSkeletons({parts: [], byName: new Map(), root: null}, new Set());
      // React рисует асинхронно: части проявляем, когда они правда появились в узле, а не в кадре после render
      new MutationObserver(records => {
        for (const record of records) {
          for (const removed of record.removedNodes) {
            if (removed._ouSpan && removed._ouSpan.parentNode !== removed.parentNode) removed._ouSpan.remove();
          }
        }
        this.reveal();
      }).observe(this.mount, {childList: true, subtree: true, characterData: true});
      this.icons = new Map();
      this.mapPins = new Map();
      this.mapNodes = new Map();
      this.code = ''; this.streaming = true; this.root = null; this.seen = new WeakSet(); this.wave = 0;
      loadBundle(options.bundle, options.version).then(lib => { this.lib = lib; this.root = lib.createRoot(this.mount); this.render(); })
        .catch(() => this.fail());
    }
    update(code, streaming, live = false) {
      this.live = live;
      this.el.classList.toggle('ou-live', live);
      this.raw = code;
      const plan = analyze(code);
      const mapped = withMap(code);
      for (const [slot, pins] of mapped.maps) this.mapPins.set(slot, pins);
      const ready = readyParts(plan, streaming, this);
      this.paintSkeletons(plan, ready, streaming);
      code = withIcons(withImages(withCardRoot(renderCode(mapped.code, ready, plan, this, streaming)), streaming, this), this.icons);
      if (code === this.code && streaming === this.streaming) return;
      this.code = code; this.streaming = streaming; this.render();
    }
    // картинка нашлась или не нашлась: тот же код с её адресом; без адреса код не меняется, но скелетон пора убрать
    refresh() { if (this.raw !== undefined) this.update(this.raw, this.streaming, this.live); this.render(); this.reveal(); }
    // скелетон у каждой части, которой ещё нет на экране; тип и число элементов - из её строки кода
    paintSkeletons(plan, ready, streaming = true) {
      const names = plan.parts.length ? plan.parts : (streaming ? ['…'] : []);
      const wanted = new Set();
      for (const name of names) {
        const statement = plan.byName.get(name);
        const info = statement ? partInfo(statement, plan.byName) : {type: '', items: [], open: true, cols: [], rows: 0};
        if (ready.has(name) || (!streaming && !statement)) continue;
        // у каждой части свой прелоудер ровно в её слоте внутри карточки
        const kind = SK_KIND[info.type] || 'text';
        wanted.add(name);
        let part = this.parts.get(name);
        if (!part || part.kind !== kind) {
          const fresh = new SkeletonPart(kind);
          if (part?.el.parentNode) part.el.replaceWith(fresh.el);
          part = fresh; this.parts.set(name, part);
        }
        part.fill(info);
        // общий скелетон, пока частей ещё не видно, - в своём контейнере; скелетон части - ровно в её слоте .ou-wait
        if (name === '…') this.skeletons.append(part.el);
        else this.placeSkeleton(name);
      }
      for (const [name, part] of this.parts) {
        if (wanted.has(name)) continue;
        // место части уберёт сам React, когда нарисует её: до этого кадра скелетон стоит, без пустой вспышки
        if (!part.el.parentNode?.classList?.contains('ou-wait')) part.el.remove();
        this.parts.delete(name);
      }
    }
    placeSkeleton(name, box = null) {
      const part = this.parts.get(name);
      const slot = box || [...this.mount.querySelectorAll('.ou-wait')].find(node => node.dataset.slot === name);
      if (!part) return;
      if (slot) {
        if (part.el.parentNode !== slot) slot.replaceChildren(part.el);
        return;
      }
      // если карточка ещё не смонтирована (грузится бандл), держим скелетон в порядке parts до появления .ou-wait;
      // когда карточка уже на экране, не кидаем скелетон под неё - React сразу вызовет ref у .ou-wait на нужном месте
      if (!this.mount.querySelector('.openui-card')) this.skeletons.append(part.el);
    }
    placeMap(slot, box) {
      const pins = this.mapPins.get(slot);
      if (!pins?.length || !this.options.map) return;
      const key = JSON.stringify(pins);
      let entry = this.mapNodes.get(slot);
      if (!entry || entry.key !== key) {
        const node = document.createElement('div'); node.className = 'ou-map';
        try { node.append(this.options.map(pins)); } catch { return; }
        entry = {key, node, entered: false};
        this.mapNodes.set(slot, entry);
      }
      if (entry.node.parentNode !== box) box.replaceChildren(entry.node);
      if (!entry.entered) { entry.entered = true; this.enterPart(entry.node); }
    }
    enterPart(node, delay = 0) {
      if (!this.live || this.options.motion === false || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      node.animate?.([
        {opacity: 0, filter: 'blur(8px)', transform: 'translateY(8px)'},
        {opacity: 1, filter: 'none', transform: 'none'},
      ], {duration: 620, delay, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards'});
    }
    clearSkeletons() { for (const part of this.parts.values()) part.el.remove(); this.parts.clear(); }
    waitsImages() { for (const entry of IMAGES.values()) if (entry.url === null && entry.islands.has(this)) return true; return false; }
    render() {
      if (!this.root) return;
      const {React, Renderer} = this.lib;
      let library;
      // встроенная библиотека без обёртки может загрузить внешнюю картинку напрямую
      try { library = dokkyLibrary(this.lib); } catch { this.fail(); return; }
      const renderer = React.createElement(Renderer, {
        response: this.code, library, isStreaming: this.streaming,
        onAction: event => this.action(event),
      });
      const streaming = STREAMING ? React.createElement(STREAMING.Provider, {value: this.streaming}, renderer) : renderer;
      this.root.render(ACTIVE_ISLAND ? React.createElement(ACTIVE_ISLAND.Provider, {value: {island: this}}, streaming) : streaming);
      requestAnimationFrame(() => this.reveal());
    }
    // каждая новая часть корневой карточки проявляется из блюра; пришедшие за один кадр - лесенкой
    reveal() {
      const card = this.mount.querySelector('.openui-card');
      // карточка из одной картинки, которую не удалось загрузить, пуста: без этого скелетон висел после конца ответа
      if (card && !card.children.length && !this.streaming && !this.waitsImages() && !this.mapNodes.size) { this.fail(); return; }
      if (!card) {
        // закрытый фрагмент, который так и не собрался, прячем не сразу: первый render может ещё не дойти до узла
        if (!this.streaming && !this.failTimer) this.failTimer = setTimeout(() => { if (!this.mount.querySelector('.openui-card')) this.fail(); }, 1500);
        return;
      }
      this.el.hidden = false;
      paintIcons(card, this.icons);
      paintMarkdown(card);
      this.placeImages(card);
      let step = 0;
      for (const part of card.children) {
        // место скелетона не проявляем: у скелетона своё появление, а настоящая часть придёт новым узлом
        if (this.seen.has(part) || part.classList.contains('ou-wait')) continue;
        this.seen.add(part);
        this.enterPart(part, step++ * 90);
      }
    }
    // вертикальное или небольшое фото на всю ширину ответа обрезается или мылится: на широком экране оно встаёт слева,
    // а текст ответа или остальные части блока - справа; на телефоне всё идёт подряд (ANSWER-DEPTH-1)
    placeImages(card) {
      // классы ставим только на свой остров: узлы карточки принадлежат React, и он стирает чужие классы при перерисовке
      let compact = 0;
      const parts = [...card.children];
      for (const image of card.querySelectorAll('.openui-image-block-image')) {
        const size = image.complete && image.naturalWidth ? [image.naturalWidth, image.naturalHeight] : SIZES.get(image.getAttribute('src'));
        if (!size) { image.addEventListener('load', () => this.placeImages(card), {once: true}); continue; }
        const [width, height] = size;
        if (height > width * 1.1 || width < 560) { compact = parts.findIndex(part => part.contains(image)) + 1; break; }
      }
      const alone = compact > 0 && parts.length === 1;
      if (compact) this.el.dataset.compact = String(compact); else delete this.el.dataset.compact;
      // фото слева на высоту всех остальных частей: лишние пустые строки сетки добавили бы отступы
      this.el.style.setProperty('--ou-rows', String(Math.max(1, parts.length - 1)));
      this.el.classList.toggle('ou-solo-compact', alone);
      this.el.classList.toggle('ou-side-compact', compact > 0 && !alone);
      // обтекание держит внутри ответа: следующая реплика и кнопки под ответом не встают рядом с фото
      if (alone) this.el.closest('.ou-host')?.parentElement?.classList.add('ou-flow');
    }
    // блок, который так и не собрался, не оставляет вечный скелетон и не ломает ответ
    fail() { this.clearSkeletons(); if (!this.mount.querySelector('.openui-card')?.children.length && !this.mapNodes.size) this.el.hidden = true; }
    action(event) {
      const url = event?.params?.url;
      if (url !== undefined) {
        // ссылку из ответа модели открываем только https и только во внешнем окне без доступа к нашему
        if (typeof url === 'string' && SAFE_URL.test(url)) this.options.openUrl?.(url);
        return;
      }
      const text = String(event?.humanFriendlyMessage || '').trim();
      if (text) this.options.ask?.(text, event.params?.context);
    }
  }

  function islands(target) { return target._ou ??= new Map(); }

  // своя тема OpenUI нужна только для тех цветов, которые openui-theme.css не переопределяет: держим её равной теме чата
  function syncTheme() {
    const root = document.documentElement;
    const theme = root.dataset.theme === 'light' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
    if (root.dataset.openuiTheme !== theme) root.dataset.openuiTheme = theme;
  }
  syncTheme();
  new MutationObserver(syncTheme).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});

  // текст ответа без фрагментов OpenUI: на их месте метки, недописанное начало фрагмента скрыто
  function prepareMarkdown(target, source, options = {}) {
    const map = islands(target);
    let index = 0;
    const text = String(source || '').replace(FENCE, (_, code, close) => {
      const id = String(index++);
      let island = map.get(id);
      if (!island) { island = new Island(options); map.set(id, island); }
      const live = Boolean(options.streaming);
      island.update(code, live && !close, live);
      return `\n\n@@OU${id}@@\n\n`;
    });
    // начало фрагмента, которое ещё дописывается, не должно мелькнуть текстом
    return text.replace(/(^|\n)`{1,3}[a-z-]{0,12}$/i, '$1');
  }
  function placeHosts(draft) {
    for (const paragraph of draft.querySelectorAll('p')) {
      const match = paragraph.textContent.trim().match(TOKEN);
      if (!match) continue;
      const host = document.createElement('div');
      host.className = 'ou-host'; host.dataset.ou = match[1];
      paragraph.replaceWith(host);
    }
  }
  function attach(target) {
    const map = islands(target);
    for (const host of target.querySelectorAll('.ou-host')) {
      const island = map.get(host.dataset.ou);
      if (island && island.el.parentNode !== host) host.append(island.el);
    }
  }
  window.DokkyOpenUI = {prepareMarkdown, placeHosts, attach, loadBundle, FENCE};
})();
