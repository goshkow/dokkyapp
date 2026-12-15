// адаптивный интерфейс в ответе: узлы приходят от сервера уже проверенными, текст модели здесь не разбирается
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  // на /share/<код> корень задаёт <base href="/">, поэтому берём адрес документа, а не строки браузера
  const appBasePath = new URL('.', document.baseURI).pathname;
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MAX_SHAPES = 2500;
  const CHART_TONES = ['blue', 'orange', 'teal', 'yellow', 'pink', 'green', 'violet', 'red'];
  const tag = (name, className = '', text = '') => {
    const element = document.createElement(name);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };
  const svgTag = (name, attrs = {}) => {
    const element = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    return element;
  };
  const toneVar = tone => `var(--iui-${tone || 'accent'})`;
  const haptic = () => { try { window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.(); } catch {} };

  const toNumber = value => {
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const parsed = parseFloat(String(value ?? '').replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const futureValue = (rate, periods, payment, present = 0) => {
    if (Math.abs(rate) < 1e-12) return present + payment * periods;
    const growth = Math.pow(1 + rate, periods);
    return present * growth + payment * (growth - 1) / rate;
  };
  const FUNCTIONS = {
    abs: Math.abs, min: Math.min, max: Math.max, floor: Math.floor, ceil: Math.ceil, exp: Math.exp,
    sin: Math.sin, cos: Math.cos, tan: Math.tan, atan: Math.atan, atan2: Math.atan2, pow: Math.pow,
    sum: (...items) => items.reduce((total, item) => total + item, 0),
    avg: (...items) => items.reduce((total, item) => total + item, 0) / items.length,
    round: (value, digits = 0) => { const scale = Math.pow(10, digits); return Math.floor(value * scale + .5) / scale; },
    sqrt: value => value >= 0 ? Math.sqrt(value) : 0,
    ln: value => value > 0 ? Math.log(value) : 0,
    log10: value => value > 0 ? Math.log10(value) : 0,
    asin: value => Math.asin(Math.max(-1, Math.min(1, value))),
    acos: value => Math.acos(Math.max(-1, Math.min(1, value))),
    clamp: (value, low, high) => Math.max(low, Math.min(high, value)),
    fv: futureValue,
    pmt: (rate, periods, present) => Math.abs(rate) < 1e-12 ? (periods ? present / periods : 0) : present * rate / (1 - Math.pow(1 + rate, -periods)),
    rad: value => value * Math.PI / 180,
    deg: value => value * 180 / Math.PI,
    lerp: (low, high, part) => low + (high - low) * part,
    fact: value => { let out = 1; for (let i = 2; i <= Math.min(170, Math.max(0, Math.trunc(value))); i++) out *= i; return out; },
    rand: () => Math.random(),
  };
  // только чтение AST от сервера: ни eval, ни обращения к объектам страницы
  function evaluate(ast, scope) {
    switch (ast[0]) {
      case 'n': case 's': case 'l': return ast[1];
      case 'v': { const value = scope[ast[1]]; return value === undefined ? 0 : value; }
      case '?': return evaluate(evaluate(ast[1], scope) ? ast[2] : ast[3], scope);
      case 'u': {
        const value = evaluate(ast[2], scope);
        return ast[1] === '!' ? !value : ast[1] === '-' ? -toNumber(value) : toNumber(value);
      }
      case 'b': {
        const op = ast[1];
        if (op === '&&') return evaluate(ast[2], scope) && evaluate(ast[3], scope);
        if (op === '||') return evaluate(ast[2], scope) || evaluate(ast[3], scope);
        const left = evaluate(ast[2], scope), right = evaluate(ast[3], scope);
        if (op === '==' || op === '!=') {
          const same = (typeof left === 'string' || typeof right === 'string') ? String(left) === String(right) : left === right;
          return op === '==' ? same : !same;
        }
        if (op === '+' && (typeof left === 'string' || typeof right === 'string')) return `${left}${right}`;
        const a = toNumber(left), b = toNumber(right);
        switch (op) {
          case '+': return a + b;
          case '-': return a - b;
          case '*': return a * b;
          case '/': return b ? a / b : 0;
          case '%': return b ? ((a % b) + b) % b : 0;
          case '^': { const power = Math.pow(a, b); return Number.isFinite(power) ? power : 0; }
          case '<': return a < b;
          case '<=': return a <= b;
          case '>': return a > b;
          case '>=': return a >= b;
        }
        return 0;
      }
      case 'c': {
        if (ast[1] === 'if') return evaluate(evaluate(ast[2][0], scope) ? ast[2][1] : ast[2][2], scope);
        if (ast[1] === 'len') { const value = evaluate(ast[2][0], scope); return typeof value === 'string' || Array.isArray(value) ? value.length : 0; }
        const fn = Object.prototype.hasOwnProperty.call(FUNCTIONS, ast[1]) ? FUNCTIONS[ast[1]] : null;
        if (!fn) return 0;
        const result = fn(...ast[2].map(item => toNumber(evaluate(item, scope))));
        return Number.isFinite(result) ? result : 0;
      }
    }
    return 0;
  }
  const grouped = (value, digits = 0) => value.toLocaleString('ru-RU', {minimumFractionDigits: digits, maximumFractionDigits: digits});
  function formatValue(value, format = '') {
    if (format.startsWith('plural:')) {
      const forms = format.slice(7).split(','), amount = Math.abs(Math.trunc(toNumber(value))), tail = amount % 10, tens = amount % 100;
      return tail === 1 && tens !== 11 ? forms[0] : tail >= 2 && tail <= 4 && !(tens >= 12 && tens <= 14) ? forms[1] : forms[2];
    }
    if (Array.isArray(value)) return value.join(', ');
    if (typeof value === 'string') return value;
    if (typeof value === 'boolean') return value ? 'да' : 'нет';
    const number = toNumber(value);
    if (format === 'int') return grouped(number);
    if (format === '%') return grouped(number, Number.isInteger(number) ? 0 : 1) + '%';
    if (format === 'sign') return (number > 0 ? '+' : '') + grouped(number, Number.isInteger(number) ? 0 : 1);
    if (format === 'k') return grouped(number / 1000, 1).replace(/,0$/, '') + ' тыс.';
    if (format === 'time') { const total = Math.round(number); return total >= 60 ? `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}` : `${total} мин`; }
    if (/^\.\d$/.test(format)) return grouped(number, Number(format[1]));
    if (/^[₽$€£₸₴¥]$/.test(format)) {
      const digits = Math.abs(number) >= 100 || Number.isInteger(number) ? 0 : 2;
      return /[₽₸₴]/.test(format) ? `${grouped(number, digits)} ${format}` : `${format}${grouped(number, digits)}`;
    }
    if (Number.isInteger(number) && Math.abs(number) < 1e15) return Math.abs(number) >= 10000 ? grouped(number) : String(number);
    return number.toLocaleString('ru-RU', {maximumFractionDigits: 2});
  }
  function valueOf(source, scope) {
    if (source && typeof source === 'object') {
      if (Array.isArray(source)) return source;
      if (source.e) return evaluate(source.e, scope);
      if (source.t) return source.t.map(part => typeof part === 'string' ? part : formatValue(evaluate(part.e, scope), part.f || '')).join('');
    }
    return source;
  }
  const textOf = (source, scope) => {
    const value = valueOf(source, scope);
    if (value === null || value === undefined) return '';
    return typeof value === 'number' || typeof value === 'boolean' ? formatValue(value) : String(value);
  };
  const isDynamic = source => Boolean(source && typeof source === 'object' && !Array.isArray(source) && (source.e || source.t));

  function inlineHtml(text) {
    const render = window.DokiUIHost?.markdown;
    if (!render) return null;
    const html = render(text);
    const single = html.match(/^\s*<p>([\s\S]*)<\/p>\s*$/);
    return single && !single[1].includes('<p>') ? single[1] : html;
  }
  function setRich(element, text) {
    if (element._iuiText === text) return;
    element._iuiText = text;
    // обычный текст без разметки ставим напрямую: слайдер пересчитывает его на каждом шаге
    if (!/[*_`\[\\$<~]/.test(text)) { element.textContent = text; return; }
    const html = inlineHtml(text);
    if (html === null) element.textContent = text;
    else element.innerHTML = html;
  }

  class Runtime {
    constructor(state = {}, lets = [], saved = null, onChange = null) {
      this.values = Object.create(null);
      this.watchers = [];
      this.lets = [];
      this.declared = new Set();
      this.frame = 0;
      this.onChange = onChange;
      this.saved = saved && typeof saved === 'object' ? saved : {};
      for (const [name, value] of Object.entries(state)) this.declare(name, value);
      for (const [name, expr] of lets) this.lets.push([name, expr]);
      this.recompute();
    }
    declare(name, value) {
      this.declared.add(name);
      this.values[name] = Object.prototype.hasOwnProperty.call(this.saved, name) ? this.saved[name] : value;
    }
    addLet(name, expr) { this.lets.push([name, expr]); this.recompute(); this.flush(); }
    recompute() {
      for (const [name, expr] of this.lets) {
        try { this.values[name] = evaluate(expr, this.values); } catch { this.values[name] = 0; }
      }
    }
    watch(fn, scope = this.values) {
      const run = () => { try { fn(scope); } catch (error) { console.warn('adaptive-ui', error); } };
      this.watchers.push(run);
      run();
      return run;
    }
    set(name, value, {silent = false} = {}) {
      if (this.values[name] === value) return;
      this.values[name] = value;
      this.declared.add(name);
      this.schedule();
      if (!silent) this.onChange?.();
    }
    apply(actions, scope = this.values) {
      for (const [name, expr] of actions) this.values[name] = evaluate(expr, scope);
      this.schedule();
      this.onChange?.();
    }
    schedule() {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => { this.frame = 0; this.flush(); });
    }
    flush() {
      this.recompute();
      for (const run of this.watchers) run();
    }
    snapshot() {
      const out = {};
      const computed = new Set(this.lets.map(item => item[0]));
      for (const name of this.declared) if (!computed.has(name)) out[name] = this.values[name];
      return out;
    }
  }

  function bindText(element, source, rt, {rich = true, scope} = {}) {
    if (source === undefined || source === null) return element;
    const put = value => rich ? setRich(element, value) : (element.textContent = value);
    if (isDynamic(source)) rt.watch(values => put(textOf(source, values)), scope || rt.values);
    else put(String(source));
    return element;
  }

  const COMPONENTS = {};
  const define = (names, factory) => { for (const name of names.split(' ')) COMPONENTS[name] = factory; };

  define('card', (node, ctl) => {
    const el = tag('section', 'iui-card');
    if (node.p.tone) el.dataset.tone = node.p.tone;
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    return {el, slot: el};
  });
  define('columns', () => { const el = tag('div', 'iui-columns'); return {el, slot: el}; });
  define('col', (node, ctl) => {
    const el = tag('div', 'iui-col');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-col-title'), node.p.title, ctl.rt));
    return {el, slot: el};
  });
  define('tabs', (node, ctl) => {
    const el = tag('div', 'iui-tabs'), bar = chipBar(ctl), panels = tag('div', 'iui-tab-panels');
    el.append(bar, panels);
    const internal = node.p.var || `_tab${node.id}`;
    if (!ctl.rt.declared.has(internal)) ctl.rt.declare(internal, 0);
    const buttons = [], list = [];
    bar.setAttribute('role', 'tablist');
    const show = () => {
      const active = Math.max(0, Math.min(list.length - 1, Math.trunc(toNumber(ctl.rt.values[internal]))));
      list.forEach((panel, index) => {
        const on = index === active;
        if (on && panel.hidden && !reducedMotion() && panel.animate) panel.animate([{opacity: 0, transform: 'translateY(4px)'}, {opacity: 1, transform: 'none'}], {duration: 220, easing: 'cubic-bezier(.22,1,.36,1)'});
        panel.hidden = !on;
        buttons[index].classList.toggle('is-on', on);
        buttons[index].setAttribute('aria-selected', String(on));
      });
    };
    ctl.rt.watch(show);
    return {el, add(child) {
      const index = list.length, button = bindText(tag('button', 'iui-chip'), child.node.p.label, ctl.rt);
      button.type = 'button'; button.setAttribute('role', 'tab');
      button.onclick = () => { ctl.rt.set(internal, index); haptic(); };
      buttons.push(button); list.push(child.el); bar.append(button); panels.append(child.el);
      child.el.hidden = true; show();
    }};
  });
  define('tab', () => { const el = tag('div', 'iui-tab'); el.setAttribute('role', 'tabpanel'); return {el, slot: el}; });
  define('details', (node, ctl) => {
    const el = tag('details', 'iui-details');
    if (node.p.open) el.open = true;
    const summary = tag('summary', 'iui-details-head');
    summary.append(bindText(tag('span'), node.p.title, ctl.rt));
    const body = tag('div', 'iui-details-body');
    el.append(summary, body);
    return {el, slot: body};
  });
  define('if', (node, ctl) => {
    const el = tag('div', 'iui-if iui-stack');
    let shown;
    ctl.rt.watch(values => {
      const on = Boolean(valueOf(node.p.when, values));
      if (on === shown) return;
      shown = on;
      el.hidden = !on;
      if (on && ctl.ready && !reducedMotion() && el.animate) el.animate([{opacity: 0, transform: 'translateY(4px)'}, {opacity: 1, transform: 'none'}], {duration: 220, easing: 'cubic-bezier(.22,1,.36,1)'});
    });
    return {el, slot: el};
  });
  define('divider', () => ({el: tag('hr', 'iui-divider')}));
  define('h', (node, ctl) => ({el: bindText(tag('h4', 'iui-h'), node.p.text, ctl.rt)}));
  define('eyebrow', (node, ctl) => ({el: bindText(tag('div', 'iui-eyebrow'), node.p.text, ctl.rt)}));
  define('text', (node, ctl) => {
    const el = bindText(tag('p', 'iui-text'), node.p.text, ctl.rt);
    if (node.p.tone) el.dataset.tone = node.p.tone;
    return {el};
  });
  define('note', (node, ctl) => {
    const el = bindText(tag('p', 'iui-note'), node.p.text, ctl.rt);
    if (node.p.tone) el.dataset.tone = node.p.tone;
    return {el};
  });
  define('formula', (node, ctl) => {
    const el = tag('div', 'iui-formula iui-scroll-x');
    const put = value => {
      if (el._iuiText === value) return;
      el._iuiText = value;
      if (window.katex) { try { window.katex.render(value, el, {displayMode: true, throwOnError: false, strict: 'ignore', trust: false}); return; } catch {} }
      el.textContent = value;
    };
    if (isDynamic(node.p.tex)) ctl.rt.watch(values => put(textOf(node.p.tex, values)));
    else put(String(node.p.tex));
    return {el};
  });
  define('chips', (node, ctl) => {
    const el = tag('div', 'iui-tags');
    for (const item of node.p.items || []) el.append(bindText(tag('span', 'iui-tag'), item, ctl.rt));
    return {el};
  });
  define('kv', (node, ctl) => {
    const el = tag('div', 'iui-kv');
    el.append(bindText(tag('b'), node.p.key, ctl.rt), bindText(tag('span'), node.p.value, ctl.rt));
    return {el};
  });
  define('stat', (node, ctl) => {
    const el = tag('div', 'iui-stat');
    if (node.p.tone) el.dataset.tone = node.p.tone;
    el.append(bindText(tag('strong'), node.p.value, ctl.rt, {rich: false}));
    if (node.p.label) el.append(bindText(tag('span'), node.p.label, ctl.rt));
    if (node.p.delta !== undefined) {
      const delta = bindText(tag('em', 'iui-stat-delta'), node.p.delta, ctl.rt, {rich: false});
      // рост не всегда хорошо: расходы модель красит сама через deltatone
      ctl.rt.watch(() => { delta.dataset.tone = node.p.deltatone || (/^\s*[-−–]/.test(delta.textContent) ? 'danger' : 'success'); });
      el.append(delta);
    }
    if (node.p.hint) el.append(bindText(tag('small'), node.p.hint, ctl.rt));
    if (node.p.trend?.length > 1) {
      const svg = svgTag('svg', {class: 'iui-spark', viewBox: '0 0 100 28', preserveAspectRatio: 'none', 'aria-hidden': 'true'});
      const line = svgTag('polyline', {fill: 'none', stroke: toneVar(node.p.tone), 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', 'stroke-linecap': 'round'});
      svg.append(line); el.append(svg);
      ctl.rt.watch(values => {
        const ys = node.p.trend.map(value => toNumber(valueOf(value, values))), low = Math.min(...ys), span = (Math.max(...ys) - low) || 1;
        line.setAttribute('points', ys.map((value, index) => `${index * 100 / (ys.length - 1)},${25 - (value - low) / span * 22}`).join(' '));
      });
    }
    return {el};
  });
  define('stats', () => { const el = tag('div', 'iui-stats'); return {el, slot: el}; });
  define('bars', (node, ctl) => {
    const el = tag('div', 'iui-bars'), list = tag('div', 'iui-bars-list');
    if (node.p.title) el.append(bindText(tag('div', 'iui-parts-title'), node.p.title, ctl.rt));
    el.append(list);
    const items = [];
    const draw = values => {
      const amounts = items.map(item => Math.max(0, toNumber(valueOf(item.node.p.value, values))));
      const ceiling = node.p.max !== undefined ? toNumber(valueOf(node.p.max, values)) : Math.max(...amounts, 0);
      items.forEach((item, index) => {
        item.fill.style.width = `${Math.min(100, ceiling ? amounts[index] / ceiling * 100 : 0)}%`;
        const text = formatValue(amounts[index], item.node.p.format || node.p.format || '');
        if (item.value.textContent !== text) item.value.textContent = text;
      });
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const row = tag('div', 'iui-bar'), head = tag('div', 'iui-bar-head'), name = tag('span', 'iui-bar-name');
      name.append(bindText(tag('span'), child.node.p.label, ctl.rt));
      if (child.node.p.hint) name.append(bindText(tag('small'), child.node.p.hint, ctl.rt));
      const value = tag('b'), track = tag('div', 'iui-bar-track'), fill = tag('i');
      if (child.node.p.tone) fill.style.background = toneVar(child.node.p.tone);
      if (child.node.p.best) { row.classList.add('is-best'); list.classList.add('has-best'); }
      head.append(name, value); track.append(fill); row.append(head, track); list.append(row);
      items.push({node: child.node, fill, value});
      child.el = row;
      draw(ctl.rt.values);
    }};
  });
  define('compare', (node, ctl) => {
    const el = tag('div', 'iui-compare-wrap'), grid = tag('div', 'iui-compare iui-scroll-x');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    el.append(grid);
    return {el, slot: grid};
  });
  define('variant', (node, ctl) => {
    const el = tag('section', 'iui-variant');
    if (node.p.best) el.classList.add('is-best');
    const body = tag('div', 'iui-variant-body');
    if (node.p.badge) body.append(bindText(tag('span', 'iui-badge'), node.p.badge, ctl.rt));
    const title = bindText(tag(node.p.url ? 'a' : 'h4', 'iui-variant-title'), node.p.title, ctl.rt);
    const tap = cardTap(el, ctl, node, 'title', title, aboutSubject(node.p));
    if (node.p.image) el.append(picture(ctl, node.id, node.p.image, node.p.title, 'iui-variant-image', {zoom: !tap, preview: Boolean(node.p.url)}));
    body.append(title);
    if (node.p.detail) body.append(bindText(tag('p', 'iui-variant-detail'), node.p.detail, ctl.rt));
    el.append(body);
    return {el, slot: body};
  });
  define('flow', (node, ctl) => {
    const el = tag('div', 'iui-flow-wrap'), list = tag('ol', 'iui-flow');
    if (node.p.title) el.append(bindText(tag('div', 'iui-parts-title'), node.p.title, ctl.rt));
    el.append(list);
    return {el, add(child) {
      // звено с эмодзи - иконка пака по центру кружка; незнакомый эмодзи или пусто - номер звена
      const row = tag('li', 'iui-stage'), mark = tag('span', 'iui-stage-mark'), given = String(child.node.p.icon || '');
      const emoji = given.match(ONLY_EMOJI), name = emoji ? emojiIcon(emoji[1]) : '';
      if (name) { mark.classList.add('has-icon'); mark.append(packIcon(name)); }
      else mark.textContent = !emoji && given.trim() ? given.trim().slice(0, 3) : String(list.children.length + 1);
      const body = tag('div', 'iui-stage-body');
      body.append(bindText(tag('b'), child.node.p.title, ctl.rt));
      if (child.node.p.detail) body.append(bindText(tag('span'), child.node.p.detail, ctl.rt));
      row.append(mark, body); list.append(row);
      list.style.setProperty('--iui-stages', String(list.children.length));
      child.el = row;
    }};
  });
  const LINE_MARKS = {plus: 'M4 10.5l4 4 8-9', minus: 'M5 10h10', point: ''};
  define('plus minus point', (node, ctl) => {
    const el = tag('div', `iui-line is-${node.c}`), mark = LINE_MARKS[node.c];
    if (mark) { const svg = svgTag('svg', {viewBox: '0 0 20 20', 'aria-hidden': 'true'}); svg.append(svgTag('path', {d: mark})); el.append(svg); }
    else el.append(tag('i'));
    el.append(bindText(tag('span'), node.p.text, ctl.rt));
    return {el};
  });
  define('ring', (node, ctl) => {
    const el = tag('div', 'iui-ring'), box = tag('div', 'iui-ring-box'), svg = svgTag('svg', {viewBox: '0 0 64 64', 'aria-hidden': 'true'});
    const length = 2 * Math.PI * 27;
    const arc = svgTag('circle', {cx: 32, cy: 32, r: 27, class: 'iui-ring-arc', 'stroke-dasharray': `0 ${length}`, transform: 'rotate(-90 32 32)'});
    arc.style.stroke = toneVar(node.p.tone);
    svg.append(svgTag('circle', {cx: 32, cy: 32, r: 27, class: 'iui-ring-track'}), arc);
    const value = tag('b');
    box.append(svg, value);
    const text = tag('div', 'iui-ring-text');
    text.append(bindText(tag('span'), node.p.label, ctl.rt));
    if (node.p.hint) text.append(bindText(tag('small'), node.p.hint, ctl.rt));
    el.append(box, text);
    ctl.rt.watch(values => {
      const amount = toNumber(valueOf(node.p.value, values)), ceiling = node.p.max !== undefined ? toNumber(valueOf(node.p.max, values)) : 100;
      arc.setAttribute('stroke-dasharray', `${Math.max(0, Math.min(1, ceiling ? amount / ceiling : 0)) * length} ${length}`);
      value.textContent = formatValue(amount, node.p.format || (node.p.max === undefined ? '%' : ''));
    });
    return {el};
  });
  define('rating', (node, ctl) => {
    const el = tag('div', 'iui-rating'), label = tag('div', 'iui-row-label');
    label.append(bindText(tag('span'), node.p.label, ctl.rt));
    if (node.p.hint) label.append(bindText(tag('small'), node.p.hint, ctl.rt));
    const score = tag('div', 'iui-rating-score'), stars = tag('i', 'iui-stars'), fill = tag('i', 'iui-stars-fill'), value = tag('b');
    stars.append(fill); score.append(stars, value); el.append(label, score);
    ctl.rt.watch(values => {
      const amount = toNumber(valueOf(node.p.value, values)), ceiling = node.p.max !== undefined ? toNumber(valueOf(node.p.max, values)) : 5;
      fill.style.width = `${Math.max(0, Math.min(1, ceiling ? amount / ceiling : 0)) * 100}%`;
      value.textContent = formatValue(amount);
      stars.setAttribute('aria-label', `${formatValue(amount)} из ${formatValue(ceiling)}`);
    });
    return {el};
  });
  define('quote', (node, ctl) => {
    const el = tag('blockquote', 'iui-quote');
    el.append(bindText(tag('p'), node.p.text, ctl.rt));
    if (node.p.by) el.append(bindText(tag('cite'), node.p.by, ctl.rt));
    return {el};
  });
  define('hero', (node, ctl) => {
    const el = tag('section', 'iui-hero');
    if (node.p.image) el.append(picture(ctl, node.id, node.p.image, node.p.title, 'iui-hero-image', {zoom: !node.p.url, preview: Boolean(node.p.url)}));
    const body = tag('div', 'iui-hero-body');
    if (node.p.meta) body.append(bindText(tag('div', 'iui-eyebrow'), node.p.meta, ctl.rt));
    const title = bindText(tag(node.p.url ? 'a' : 'h4', 'iui-hero-title'), node.p.title, ctl.rt);
    cardTap(el, ctl, node, 'title', title, false);
    body.append(title);
    if (node.p.detail) body.append(bindText(tag('p', 'iui-variant-detail'), node.p.detail, ctl.rt));
    el.append(body);
    return {el, slot: body};
  });
  define('form', (node, ctl) => {
    const el = tag('section', 'iui-form'), body = tag('div', 'iui-form-body'), submit = tag('button', 'iui-button is-primary iui-form-submit');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    submit.type = 'button';
    el.append(body, submit);
    const sent = `_form${node.id}`, fields = [];
    if (!ctl.rt.declared.has(sent)) ctl.rt.declare(sent, false);
    const empty = value => value === '' || value === null || value === undefined || (Array.isArray(value) && !value.length);
    const draw = values => {
      const done = Boolean(values[sent]);
      el.classList.toggle('is-sent', done);
      body.inert = done;
      submit.disabled = done || fields.some(field => field.c === 'choice' && !field.p.multi && empty(values[field.p.var]));
      submit.textContent = done ? 'Отправлено' : textOf(node.p.submit ?? 'Отправить', values);
    };
    submit.onclick = () => {
      const values = ctl.rt.values;
      // без шаблона сообщение собираем из подписей полей
      const text = node.p.send !== undefined ? textOf(node.p.send, values)
        : fields.map(field => `${textOf(field.p.label ?? field.p.var, values)}: ${formatValue(values[field.p.var], field.p.format || '')}`).join('\n');
      haptic();
      // чат занят ответом: не помечаем отправленным, введённое остаётся в полях
      if (window.DokiUIHost?.send?.(text) !== false) ctl.rt.set(sent, true);
    };
    ctl.rt.watch(draw);
    return {el, slot: body, after(child) { if (child?.node.p.var) { fields.push(child.node); draw(ctl.rt.values); } }};
  });
  define('choice', (node, ctl) => {
    const el = tag('fieldset', 'iui-choice'), name = node.p.var, multi = Boolean(node.p.multi);
    if (!ctl.rt.declared.has(name)) ctl.rt.declare(name, multi ? [] : (node.p.value || ''));
    if (node.p.label) el.append(bindText(tag('legend', 'iui-field-label'), node.p.label, ctl.rt));
    const buttons = (node.p.options || []).map(option => {
      const text = textOf(option, ctl.rt.values), button = tag('button', 'iui-option-row');
      button.type = 'button';
      button.setAttribute('role', multi ? 'checkbox' : 'radio');
      button.append(tag('i', multi ? 'iui-option-box' : 'iui-option-dot'), tag('span', '', text));
      button.onclick = () => {
        haptic();
        if (!multi) { ctl.rt.set(name, text); return; }
        const current = Array.isArray(ctl.rt.values[name]) ? ctl.rt.values[name] : [];
        ctl.rt.set(name, current.includes(text) ? current.filter(item => item !== text) : [...current, text]);
      };
      el.append(button);
      return {button, text};
    });
    if (!multi) el.setAttribute('role', 'radiogroup');
    ctl.rt.watch(values => {
      const current = values[name];
      for (const {button, text} of buttons) {
        const on = multi ? Array.isArray(current) && current.includes(text) : current === text;
        button.classList.toggle('is-on', on);
        button.setAttribute('aria-checked', String(on));
      }
    });
    return {el};
  });
  define('row', (node, ctl) => {
    const el = tag('div', 'iui-row');
    const label = tag('div', 'iui-row-label');
    label.append(bindText(tag('span'), node.p.label, ctl.rt));
    if (node.p.hint) label.append(bindText(tag('small'), node.p.hint, ctl.rt));
    el.append(label);
    if (node.p.value !== undefined) {
      const value = bindText(tag('b', 'iui-row-value'), node.p.value, ctl.rt);
      if (node.p.tone) value.dataset.tone = node.p.tone;
      el.append(value);
    }
    return {el};
  });
  define('parts', (node, ctl) => {
    const el = tag('div', 'iui-parts');
    if (node.p.title) el.append(bindText(tag('div', 'iui-parts-title'), node.p.title, ctl.rt));
    const bar = tag('div', 'iui-parts-bar'), legend = tag('div', 'iui-parts-legend');
    bar.setAttribute('role', 'img');
    el.append(bar, legend);
    const items = [];
    const draw = values => {
      const amounts = items.map(item => Math.max(0, toNumber(valueOf(item.node.p.value, values))));
      const total = amounts.reduce((sum, value) => sum + value, 0) || 1;
      items.forEach((item, index) => {
        item.segment.style.flexGrow = String(amounts[index] / total);
        item.segment.style.flexBasis = '0';
        item.segment.hidden = amounts[index] <= 0;
        const text = formatValue(amounts[index], item.node.p.format || '');
        if (item.value.textContent !== text) item.value.textContent = text;
      });
      bar.setAttribute('aria-label', items.map((item, index) => `${textOf(item.node.p.label, values)}: ${formatValue(amounts[index], item.node.p.format || '')}`).join(', '));
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const tone = child.node.p.tone || CHART_TONES[items.length % CHART_TONES.length];
      const segment = tag('i', 'iui-part');
      segment.style.background = toneVar(tone);
      const entry = tag('div', 'iui-part-legend'), head = tag('span', 'iui-part-name'), dot = tag('i');
      dot.style.background = toneVar(tone);
      head.append(dot, bindText(tag('span'), child.node.p.label, ctl.rt));
      const value = tag('b');
      entry.append(head, value);
      bar.append(segment); legend.append(entry);
      items.push({node: child.node, segment, value});
      draw(ctl.rt.values);
    }};
  });
  define('part', node => ({el: null, node}));
  define('progress', (node, ctl) => {
    const el = tag('div', 'iui-progress'), head = tag('div', 'iui-progress-head');
    const value = tag('b');
    head.append(bindText(tag('span'), node.p.label, ctl.rt), value);
    const track = tag('div', 'iui-progress-track'), fill = tag('i');
    fill.style.background = toneVar(node.p.tone);
    track.append(fill);
    track.setAttribute('role', 'progressbar');
    el.append(head, track);
    ctl.rt.watch(values => {
      const amount = toNumber(valueOf(node.p.value, values)), max = node.p.max === undefined ? 100 : toNumber(valueOf(node.p.max, values));
      const part = max > 0 ? Math.max(0, Math.min(1, amount / max)) : 0;
      fill.style.width = `${part * 100}%`;
      value.textContent = formatValue(amount, node.p.format || (node.p.max === undefined ? '%' : ''));
      track.setAttribute('aria-valuenow', String(amount));
    });
    return {el};
  });
  define('table', (node, ctl) => {
    const el = tag('div', 'iui-table-wrap iui-scroll-x'), table = tag('table', 'iui-table'), body = tag('tbody');
    if (node.p.head?.length) {
      const head = tag('thead'), row = tag('tr');
      for (const cell of node.p.head) row.append(bindText(tag('th'), cell, ctl.rt));
      head.append(row); table.append(head);
    }
    table.append(body); el.append(table);
    return {el, slot: body};
  });
  define('tr', (node, ctl) => {
    const el = tag('tr');
    if (node.p.best) el.className = 'is-best';
    for (const cell of node.p.cells || []) el.append(bindText(tag('td'), cell, ctl.rt));
    return {el};
  });
  define('timeline', (node, ctl) => {
    const el = tag('div', 'iui-timeline');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-h'), node.p.title, ctl.rt));
    const list = tag('ol', 'iui-timeline-list');
    el.append(list);
    return {el, slot: list};
  });
  define('at', (node, ctl) => {
    const el = tag('li', 'iui-at');
    if (node.p.tone) el.style.setProperty('--iui-at', toneVar(node.p.tone));
    if (node.p.time) el.append(bindText(tag('span', 'iui-at-time'), node.p.time, ctl.rt));
    const content = tag('div', 'iui-at-body');
    content.append(bindText(tag('b'), node.p.title, ctl.rt));
    if (node.p.detail) content.append(bindText(tag('span'), node.p.detail, ctl.rt));
    el.append(content);
    if (node.p.image) el.append(picture(ctl, node.id, node.p.image, node.p.title, 'iui-at-photo'));
    return {el};
  });

  function picture(ctl, nodeId, image, alt, className, {zoom = true, eager = false, preview = false} = {}) {
    const box = tag('div', `iui-picture ${className}${zoom ? '' : ' no-zoom'}`);
    const img = tag('img');
    img.alt = textOf(alt, ctl.rt.values) || '';
    img.loading = eager ? 'eager' : 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
    box.append(img);
    const drop = () => { box.classList.add('is-empty'); box.dispatchEvent(new CustomEvent('iui-image-gone', {bubbles: true})); };
    let requested = '', generation = 0;
    const load = (src, credit = '', logo = false) => {
      if (!src) { if (!requested) drop(); return; }
      if (src === requested) return;
      requested = src;
      const current = ++generation;
      if (credit) img.title = credit;
      box.classList.remove('is-empty');
      // у страницы нет обложки, только значок сайта: он стоит знаком по центру, растянутый он мылится
      box.classList.toggle('is-logo', Boolean(logo));
      img.onload = () => {
        box.classList.add('is-ready');
        // обложка страницы (og:image) широкая: её нельзя резать в вертикальной рамке
        box.classList.toggle('is-wide', !logo && img.naturalWidth >= img.naturalHeight * 1.5);
        box.dispatchEvent(new CustomEvent('iui-image-ready', {bubbles: true}));
      };
      const viaPreview = preview && /^https:\/\//.test(src) && window.DokiUIHost?.pageCover && !window.DokiUIHost?.isPrivate?.();
      img.onerror = () => {
        if (current !== generation) return;
        if (viaPreview && img.src !== src) { img.onerror = drop; img.src = src; }
        else drop();
      };
      let ownMedia = false;
      try { const parsed = new URL(src, location.href); ownMedia = parsed.origin === location.origin && /\/api\/(?:media|share)(?:\/|$)/.test(parsed.pathname); } catch {}
      if (ownMedia) ctl.authorize?.(src).then(url => { if (current === generation) img.src = url; }).catch(drop);
      else if (viaPreview) window.DokiUIHost.pageCover(src).then(url => {
        if (current === generation) img.src = url || src;
      }).catch(() => { if (current === generation) img.src = src; });
      // blob: - фото, которое для заготовки внутри OpenUI нашёл и уже скачал наш сервер
      else if (/^(https:\/\/|blob:)/.test(src)) img.src = src;
      else drop();
      if (zoom) box.onclick = () => window.DokiUIHost?.openImage?.(img.src, img.alt, img);
    };
    ctl.images.set(nodeId, load);
    if (image?.src) load(image.src, image.credit, image.logo);
    else if (!ctl.live) {
      // готовый ответ: картинка уже не придёт, вместо вечной загрузки сразу запасной вид
      box.classList.add('is-empty');
      queueMicrotask(drop);
    }
    return box;
  }
  // в шторку уходит текст без разметки: модель пишет название ссылкой [Имя](адрес) или жирным, а заголовок шторки - простой текст.
  // Разбираем тем же markdown, что и карточку, в template: там картинки и обработчики не оживают
  const MD_LINK = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/;
  function plainText(text) {
    if (!/[*_`\[\\$<~]/.test(text)) return text;
    const html = inlineHtml(text);
    if (html === null) return text.replace(new RegExp(MD_LINK.source, 'g'), '$1').replace(/\*\*|__|`/g, '');
    const box = document.createElement('template');
    box.innerHTML = html;
    return box.content.textContent.replace(/\s+/g, ' ').trim();
  }
  // карточка про конкретный предмет: нажатие открывает шторку, ссылки и кнопки внутри живут как раньше
  function opensDetail(el, ctl, node, field) {
    const props = node.p, text = value => (value === undefined ? '' : plainText(textOf(value, ctl.rt.values)));
    el.classList.add('iui-openable'); el.setAttribute('role', 'button'); el.tabIndex = 0;
    const open = () => {
      const photo = el.querySelector('.iui-picture.is-ready img');
      haptic();
      // ссылка из названия становится кнопкой страницы, если своей url у карточки нет
      const named = props[field] === undefined ? null : textOf(props[field], ctl.rt.values).match(MD_LINK);
      window.DokiCardSheet?.open({card: el, block: () => ctl.key, node: node.id, name: text(props[field]), about: props.about || '',
        detail: text(props.detail), photo: photo?.currentSrc || photo?.src || '', price: text(props.price), hours: text(props.hours),
        rating: props.rating === undefined ? '' : formatValue(props.rating), address: props.address || '', tag: props.tag || '', url: props.url || named?.[2] || ''});
    };
    el.addEventListener('click', event => { if (!event.target.closest('a,button,input,select,textarea,label,summary')) open(); });
    el.addEventListener('keydown', event => { if (event.target === el && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open(); } });
  }
  // карточка со ссылкой ведёт на страницу вся: настоящая ссылка - заголовок (фокус, долгое нажатие, средняя кнопка),
  // остальная площадь нажимает её; в Telegram такую ссылку перехватывает общий обработчик и открывает во внешнем браузере
  function opensPage(el, link) {
    el.classList.add('iui-openable', 'is-link');
    el.addEventListener('click', event => {
      if (event.target.closest('a,button,input,select,textarea,label,summary')) return;
      haptic(); link.click();
    });
  }
  // одно правило для всех карточек: есть ссылка - страница, есть предмет - справка, иначе (сравнение, план) нажатие ничего не делает
  function cardTap(el, ctl, node, field, title, subject) {
    if (node.p.url && title.tagName === 'A') { openLink(title, node.p.url); opensPage(el, title); return 'page'; }
    if (subject) { opensDetail(el, ctl, node, field); return 'detail'; }
    return '';
  }
  // у варианта и строки списка предмет бывает не всегда: «план А» искать в интернете незачем
  // превью страницы по ссылке - не признак предмета: такая карточка по-прежнему открывает свою ссылку
  const aboutSubject = props => Boolean(props.about || (props.image && !props.image.page));
  define('item', (node, ctl) => {
    // строка списка сама ссылка: внутри неё нет кнопок, поэтому обёртка <a> целиком
    const el = tag(node.p.url ? 'a' : 'div', 'iui-item');
    let tap = '';
    if (node.p.url) { openLink(el, node.p.url); el.classList.add('iui-openable', 'is-link'); tap = 'page'; }
    else if (aboutSubject(node.p)) { opensDetail(el, ctl, node, 'title'); tap = 'detail'; }
    if (node.p.image) el.append(picture(ctl, node.id, node.p.image, node.p.title, 'iui-item-thumb', {zoom: !tap, preview: Boolean(node.p.url)}));
    const body = tag('div', 'iui-item-body');
    body.append(bindText(tag('b', 'iui-item-title'), node.p.title, ctl.rt));
    if (node.p.detail) body.append(bindText(tag('span', 'iui-item-detail'), node.p.detail, ctl.rt));
    if (node.p.meta) body.append(bindText(tag('small', 'iui-item-meta'), node.p.meta, ctl.rt));
    el.append(body);
    return {el};
  });
  define('gallery', () => {
    const el = tag('div', 'iui-gallery');
    const layout = () => { el.dataset.count = String(el.querySelectorAll(':scope > .iui-figure:not(.is-gone)').length); };
    el.addEventListener('iui-image-gone', event => { event.target.closest('.iui-figure')?.classList.add('is-gone'); layout(); });
    return {el, slot: el, layout, after: layout};
  });
  define('img', (node, ctl) => {
    const el = tag('figure', 'iui-figure');
    el.append(picture(ctl, node.id, node.p.image, node.p.caption, 'iui-figure-image'));
    if (node.p.caption) el.append(bindText(tag('figcaption'), node.p.caption, ctl.rt));
    el.addEventListener('iui-image-gone', () => el.classList.add('is-gone'));
    return {el};
  });

  function chipBar(ctl) {
    const bar = tag('div', 'iui-chips iui-scroll-x');
    bar.dataset.owner = String(ctl.seq++);
    return bar;
  }
  // общее для новых компонентов
  const icon = (name, className = '') => { const element = tag('i', `iui-ic iui-ic-${name}${className ? ` ${className}` : ''}`); element.setAttribute('aria-hidden', 'true'); return element; };
  const internal = (ctl, name, value) => { if (!ctl.rt.declared.has(name)) ctl.rt.declare(name, value); return name; };
  const listOf = value => Array.isArray(value) ? value : [];
  const clampInt = (value, count) => Math.max(0, Math.min(count - 1, Math.trunc(toNumber(value))));
  const openLink = (element, url) => { element.href = url; element.target = '_blank'; element.rel = 'noopener noreferrer'; return element; };
  const softIn = element => { if (!reducedMotion() && element.animate) element.animate([{opacity: 0, transform: 'translateY(4px)'}, {opacity: 1, transform: 'none'}], {duration: 220, easing: 'cubic-bezier(.22,1,.36,1)'}); };
  const MONTHS_GENITIVE = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const MONTHS_NOMINATIVE = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  const isoDate = text => { const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || '')); return match ? {year: Number(match[1]), month: Number(match[2]), day: Number(match[3])} : null; };
  const ruDate = text => { const date = isoDate(text); return date ? `${date.day} ${MONTHS_GENITIVE[date.month - 1]}` : String(text || ''); };
  const duration = minutes => {
    const whole = Math.round(minutes), hours = Math.floor(whole / 60), rest = whole % 60;
    return [hours ? `${hours} ч` : '', rest || !hours ? `${rest} мин` : ''].filter(Boolean).join(' ');
  };
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    // в webview бывает без clipboard: тот же запасной путь, что у кнопки в блоке кода
    const field = tag('textarea');
    field.value = text; field.readOnly = true;
    field.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
    document.body.append(field);
    field.select(); field.setSelectionRange(0, text.length);
    let done = false;
    try { done = document.execCommand('copy'); } catch {}
    field.remove();
    return done;
  }
  function copyButton(className, label, read) {
    const button = tag('button', className), text = tag('span', '', label);
    button.type = 'button';
    button.append(icon('files'), text);
    button.onclick = async () => {
      haptic();
      if (await copyText(read())) {
        text.textContent = 'Скопировано';
        setTimeout(() => { text.textContent = label; }, 1400);
      } else window.DokiUIHost?.notify?.('Не получилось скопировать');
    };
    return button;
  }
  // замеры всех полок одним проходом за кадр: сначала читаем, потом пишем. иначе каждая загруженная картинка
  // заставляла браузер пересчитать раскладку всего чата, и он вставал на секунды
  const measures = new Set();
  let measureFrame = 0;
  function measureLater(read) {
    measures.add(read);
    if (measureFrame) return;
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      const writes = [...measures].map(task => task());
      measures.clear();
      for (const write of writes) write();
    });
  }
  // номер карточки в ленте: последнюю нельзя докрутить к началу, поэтому конец ленты считаем отдельно
  function nearestCard(track, cards) {
    if (!cards.length) return -1;
    if (track.scrollLeft + track.clientWidth >= track.scrollWidth - 2) return cards.length - 1;
    const pad = parseFloat(getComputedStyle(track).paddingLeft) || 0;
    let best = 0, gap = Infinity;
    cards.forEach((card, index) => {
      const distance = Math.abs(card.offsetLeft - pad - track.scrollLeft);
      if (distance < gap) { gap = distance; best = index; }
    });
    return best;
  }

  define('map', (node, ctl) => {
    const el = tag('div', 'iui-map-block');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-h'), node.p.title, ctl.rt));
    const bar = chipBar(ctl); bar.hidden = true;
    const mapNode = tag('div', 'iui-map'), list = tag('ol', 'iui-places iui-scroll-x');
    el.append(bar, mapNode, list);
    const places = [];
    let map = null, group = '', scheduled = 0, requested = false, active = null, quietUntil = 0, settle = 0;
    const visible = () => places.filter(place => !group || place.group === group);
    const pinSize = place => place.photo ? 46 : 32;
    const pinFace = place => {
      const face = tag('span', `iui-pin-face${place.photo ? ' has-photo' : ''}${place === active ? ' is-active' : ''}`), number = String(places.indexOf(place) + 1);
      if (place.photo) {
        const img = tag('img');
        img.alt = ''; img.referrerPolicy = 'no-referrer'; img.src = place.photo;
        face.append(img, tag('b', '', number));
      } else face.textContent = number;
      // как подпись на Apple Maps: у выбранной точки или при наведении, текст пишет модель, поэтому только textContent
      face.append(tag('i', 'iui-pin-label', place.name));
      return face;
    };
    const reveal = place => {
      // прокрутка своя: scrollIntoView сдвинул бы ещё и чат
      quietUntil = performance.now() + 700;
      const pad = parseFloat(getComputedStyle(list).paddingLeft) || 0;
      list.scrollTo({left: place.row.offsetLeft - pad, behavior: reducedMotion() ? 'auto' : 'smooth'});
    };
    const select = (place, {pan = false, scroll = false} = {}) => {
      if (place !== active) {
        const previous = active;
        active = place;
        for (const item of [previous, place]) {
          if (!item) continue;
          const on = item === active;
          item.card.classList.toggle('is-active', on);
          item.card.setAttribute('aria-pressed', String(on));
          if (!item.marker) continue;
          item.marker.setFace(pinFace(item), pinSize(item));
          item.marker.setFront(on);
        }
      }
      if (scroll) reveal(place);
      if (pan && map) map.pan(place.geo);
    };
    const pins = () => {
      if (!map) return;
      for (const place of places) { place.marker?.remove(); place.marker = null; place.row.hidden = Boolean(group && place.group !== group); }
      const points = visible().map(place => {
        place.marker = map.addPin({geo: place.geo, element: pinFace(place), size: pinSize(place), onClick: () => { select(place, {scroll: true, pan: true}); haptic(); }});
        place.marker.setFront(place === active);
        return place.geo;
      });
      map.fit(points);
    };
    const begin = () => {
      window.DokiMap.create(mapNode, {center: visible()[0]?.geo}).then(engine => { map = engine; pins(); })
        .catch(() => { mapNode.replaceChildren(tag('span', 'map-fallback', 'Карта недоступна')); });
    };
    const start = () => {
      if (requested || !mapNode.isConnected) return;
      requested = true;
      if (!window.IntersectionObserver) { begin(); return; }
      // библиотека тяжёлая: старые карты в истории чата грузим, только когда до них долистали
      const seen = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        seen.disconnect();
        begin();
      }, {rootMargin: '400px'});
      seen.observe(mapNode);
    };
    const refresh = () => {
      if (scheduled) return;
      scheduled = requestAnimationFrame(() => { scheduled = 0; start(); pins(); });
    };
    const chips = () => {
      const groups = [...new Set(places.map(place => place.group).filter(Boolean))];
      bar.hidden = groups.length < 2;
      bar.replaceChildren();
      for (const name of ['', ...groups]) {
        const chip = tag('button', 'iui-chip' + (group === name ? ' is-on' : ''), name || 'Все места');
        chip.type = 'button';
        chip.onclick = () => {
          group = name;
          if (active && group && active.group !== group) select(active);
          chips(); pins();
          list.scrollTo({left: 0});
          haptic();
        };
        bar.append(chip);
      }
    };
    list.addEventListener('scroll', () => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (performance.now() < quietUntil) return;
        const shown = visible(), index = nearestCard(list, shown.map(place => place.row));
        if (index >= 0 && shown[index] !== active) select(shown[index], {pan: true});
      }, 140);
    }, {passive: true});
    ctl.onAttach(refresh);
    return {el, add(child) {
      const props = child.node.p, number = String(places.length + 1);
      const row = tag('li', 'iui-place'), card = tag('div', 'iui-place-card'), media = tag('div', 'iui-place-media'), body = tag('div', 'iui-place-body');
      const place = {name: textOf(props.name, ctl.rt.values), geo: props.geo, group: props.group || '', row, card, marker: null, photo: ''};
      // сервер уточнил точку по названию: карта подвинет её и переберёт границы
      ctl.geos.set(child.node.id, geo => { place.geo = geo; refresh(); });
      card.setAttribute('aria-pressed', 'false');
      media.dataset.letter = ([...place.name][0] || '').toUpperCase();
      if (props.image) {
        // пину нужно то же фото сразу, поэтому в ленте оно грузится без отложенной загрузки
        const box = picture(ctl, child.node.id, props.image, props.name, 'iui-place-photo', {zoom: false, eager: true});
        const setPhoto = src => {
          if (place.photo === src) return;
          place.photo = src;
          // карточки с фото только когда оно нашлось: иначе лента из пустых плиток
          if (src) list.classList.add('has-photos');
          place.marker?.setFace(pinFace(place), pinSize(place));
        };
        box.querySelector('img').addEventListener('load', event => setPhoto(event.target.src));
        box.addEventListener('iui-image-gone', () => setPhoto(''));
        media.append(box);
        if (props.image.src) list.classList.add('has-photos');
      }
      media.append(tag('span', 'iui-place-number', number));
      if (props.tag) media.append(tag('span', 'iui-place-tag', props.tag));
      const name = tag('b', 'iui-place-name');
      name.append(tag('span', 'iui-place-index', number), bindText(tag('span'), props.name, ctl.rt));
      body.append(name);
      const facts = tag('div', 'iui-place-facts');
      if (props.tag) facts.append(tag('span', 'iui-place-tag-inline', props.tag));
      if (props.rating !== undefined) {
        const rating = tag('span', 'iui-place-rating');
        rating.append(tag('i', 'iui-star', '★'), tag('span', '', formatValue(props.rating)));
        rating.setAttribute('aria-label', `Оценка ${formatValue(props.rating)}`);
        facts.append(rating);
      }
      if (props.price !== undefined) facts.append(bindText(tag('span', 'iui-place-price'), props.price, ctl.rt));
      if (facts.children.length) body.append(facts);
      if (props.detail) body.append(bindText(tag('span', 'iui-place-detail'), props.detail, ctl.rt));
      if (props.address) body.append(tag('span', 'iui-place-address', props.address));
      if (props.hours !== undefined) {
        const hours = tag('span', 'iui-place-hours');
        hours.append(icon('clock'), bindText(tag('span'), props.hours, ctl.rt));
        body.append(hours);
      }
      if (props.url) {
        const link = openLink(tag('a', 'iui-place-link', 'Открыть сайт'), props.url);
        link.addEventListener('click', event => event.stopPropagation());
        body.append(link);
      }
      card.append(media, body); row.append(card); list.append(row);
      // точка на карте выбирается вместе со шторкой: закрыл её и видишь то же место
      const choose = () => select(place, {pan: true, scroll: true});
      card.addEventListener('click', event => { if (!event.target.closest('a,button')) choose(); });
      card.addEventListener('keydown', event => { if (event.target === card && (event.key === 'Enter' || event.key === ' ')) choose(); });
      opensDetail(card, ctl, child.node, 'name');
      places.push(place);
      child.el = row;
      chips(); refresh();
    }};
  });

  define('shelf', (node, ctl) => {
    const el = tag('section', 'iui-shelf'), head = tag('div', 'iui-shelf-head'), track = tag('div', 'iui-shelf-track iui-scroll-x'), count = tag('span', 'iui-shelf-count');
    count.setAttribute('aria-hidden', 'true');
    if (node.p.title) head.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    head.append(count);
    el.append(head, track);
    const measure = () => {
      const cards = [...track.children], wide = track.scrollWidth > track.clientWidth + 1;
      const label = wide ? `${nearestCard(track, cards) + 1}/${cards.length}` : '';
      return () => {
        count.hidden = !wide;
        head.hidden = !node.p.title && !wide;
        if (wide && count.textContent !== label) count.textContent = label;
      };
    };
    const sync = () => measureLater(measure);
    track.addEventListener('scroll', sync, {passive: true});
    // все снимки - обложки страниц: карточки становятся горизонтальными, как превью ссылок
    let revealTimer = 0;
    const reveal = () => {
      if (revealTimer) { clearTimeout(revealTimer); revealTimer = 0; }
      el.classList.remove('is-loading');
      sync();
    };
    const checkReady = () => {
      const photos = [...track.querySelectorAll('.iui-pick-photo')];
      if (!photos.length || photos.every(p => p.classList.contains('is-ready') || p.classList.contains('is-empty'))) {
        reveal();
      }
    };
    const covers = () => {
      // значок сайта встаёт в любую рамку и не мешает остальным быть обложками
      const photos = [...track.querySelectorAll('.iui-pick-photo:not(.is-empty):not(.is-logo)')];
      el.classList.toggle('is-covers', photos.length > 0 && photos.every(photo => photo.classList.contains('is-wide')));
      checkReady();
      sync();
    };
    track.addEventListener('iui-image-ready', covers);
    track.addEventListener('iui-image-gone', covers);
    ctl.onAttach(() => {
      const hasPhotos = track.querySelector('.iui-pick-photo:not(.is-ready):not(.is-empty)');
      if (hasPhotos) {
        // ждём загрузки фото карточек до показа полки (потолок 2.8с, чтобы мёртвый хост не держал блок)
        el.classList.add('is-loading');
        revealTimer = setTimeout(reveal, 2800);
      }
      sync();
      if (window.ResizeObserver) new ResizeObserver(sync).observe(track);
    });
    return {el, add(child) {
      if (!child.node.p.tone) child.el.dataset.tone = CHART_TONES[track.children.length % CHART_TONES.length];
      track.append(child.el);
      sync();
    }};
  });
  define('pick', (node, ctl) => {
    const props = node.p, el = tag('article', 'iui-pick'), media = tag('div', 'iui-pick-media'), body = tag('div', 'iui-pick-body');
    const name = bindText(tag(props.url ? 'a' : 'b', 'iui-pick-name'), props.name, ctl.rt);
    // карточка полки всегда про предмет: без ссылки нажатие открывает справку о нём
    cardTap(el, ctl, node, 'name', name, true);
    if (props.tone) { el.dataset.tone = props.tone; el.classList.add('has-tone'); }
    // без фото вместо пустоты буква на цветном фоне: высота карточек в ленте не прыгает
    media.append(tag('span', 'iui-pick-letter', ([...textOf(props.name, ctl.rt.values)][0] || '').toUpperCase()));
    if (props.image) media.append(picture(ctl, node.id, props.image, props.name, 'iui-pick-photo', {zoom: false, eager: true, preview: Boolean(props.url)}));
    if (props.tag) media.append(tag('span', 'iui-pick-tag', props.tag));
    body.append(name);
    if (props.detail) body.append(bindText(tag('span', 'iui-pick-detail'), props.detail, ctl.rt));
    if (props.rating !== undefined || props.price !== undefined) {
      const facts = tag('div', 'iui-pick-facts');
      if (props.price !== undefined) facts.append(bindText(tag('b'), props.price, ctl.rt));
      if (props.rating !== undefined) {
        const rating = tag('span', 'iui-place-rating');
        rating.append(tag('i', 'iui-star', '★'), tag('span', '', formatValue(props.rating)));
        facts.append(rating);
      }
      body.append(facts);
    }
    if (props.meta) body.append(bindText(tag('small', 'iui-pick-meta'), props.meta, ctl.rt));
    if (props.why) body.append(bindText(tag('span', 'iui-pick-why'), props.why, ctl.rt));
    el.append(media, body);
    return {el};
  });

  define('agenda', (node, ctl) => {
    const el = tag('section', 'iui-agenda'), bar = chipBar(ctl), panels = tag('div', 'iui-agenda-days'), grand = tag('div', 'iui-agenda-grand');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    bar.hidden = true; grand.hidden = true;
    el.append(bar, panels, grand);
    const dayVar = internal(ctl, `_day${node.id}`, 0), doneVar = node.p.check ? internal(ctl, `_done${node.id}`, []) : '';
    const days = [];
    let slots = 0;
    const api = {
      check: Boolean(node.p.check), format: node.p.format || '',
      nextSlot: () => slots++,
      isDone: index => listOf(ctl.rt.values[doneVar]).includes(index),
      toggle: index => {
        const done = new Set(listOf(ctl.rt.values[doneVar]));
        if (done.has(index)) done.delete(index); else done.add(index);
        ctl.rt.set(doneVar, [...done].sort((a, b) => a - b)); haptic();
      },
    };
    const draw = values => {
      if (!days.length) return;
      const active = clampInt(values[dayVar], days.length);
      let minutes = 0, money = 0;
      days.forEach((day, index) => {
        const on = index === active;
        if (on && day.el.hidden && ctl.ready) softIn(day.el);
        day.el.hidden = !on;
        day.chip.classList.toggle('is-on', on);
        day.chip.setAttribute('aria-pressed', String(on));
        const sum = day.paint(values);
        minutes += sum.minutes; money += sum.money;
      });
      const parts = [minutes ? duration(minutes) : '', money ? formatValue(money, api.format) : ''].filter(Boolean);
      grand.hidden = days.length < 2 || !parts.length;
      grand.textContent = `Всего за ${days.length} ${formatValue(days.length, 'plural:день,дня,дней')}: ${parts.join(', ')}`;
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      child.attach(api);
      const index = days.length, chip = bindText(tag('button', 'iui-chip'), child.node.p.title, ctl.rt);
      chip.type = 'button';
      chip.onclick = () => { ctl.rt.set(dayVar, index); haptic(); };
      bar.append(chip); panels.append(child.el);
      child.el.hidden = true;
      days.push({el: child.el, chip, paint: child.paint});
      bar.hidden = days.length < 2;
      panels.classList.toggle('is-single', days.length < 2);
      draw(ctl.rt.values);
    }};
  });
  define('day', (node, ctl) => {
    const el = tag('div', 'iui-day'), list = tag('ol', 'iui-slots'), total = tag('div', 'iui-day-total');
    el.append(bindText(tag('div', 'iui-eyebrow iui-day-title'), node.p.title, ctl.rt));
    if (node.p.note) el.append(bindText(tag('p', 'iui-note'), node.p.note, ctl.rt));
    el.append(list, total);
    total.hidden = true;
    const rows = [];
    let api = null;
    const paint = values => {
      let minutes = 0, money = 0, finished = 0;
      for (const row of rows) {
        const props = row.props, cost = props.cost !== undefined ? toNumber(valueOf(props.cost, values)) : 0;
        minutes += props.dur || 0; money += cost;
        const parts = [props.dur ? duration(props.dur) : '', props.cost !== undefined ? formatValue(cost, api.format) : ''].filter(Boolean);
        row.meta.hidden = !parts.length;
        row.meta.textContent = parts.join(' · ');
        if (row.check) {
          const done = api.isDone(row.index);
          if (done) finished++;
          row.el.classList.toggle('is-done', done);
          row.check.setAttribute('aria-pressed', String(done));
        }
      }
      const parts = [minutes ? duration(minutes) : '', money ? formatValue(money, api.format) : ''].filter(Boolean);
      const tally = api.check && rows.length ? `Сделано ${finished} из ${rows.length}` : '';
      total.hidden = !parts.length && !tally;
      total.replaceChildren(tag('b', '', parts.length ? `Итого: ${parts.join(', ')}` : ''), tag('span', '', tally));
      return {minutes, money};
    };
    return {el, paint, attach(owner) { api = owner; }, add(child) {
      const props = child.node.p, row = tag('li', 'iui-slot');
      if (props.tone) row.dataset.tone = props.tone;
      const time = tag('span', 'iui-slot-time', props.time || ''), body = tag('div', 'iui-slot-body');
      const title = bindText(tag(props.url ? 'a' : 'b', 'iui-slot-title'), props.title, ctl.rt);
      if (props.url) openLink(title, props.url);
      const head = tag('div', 'iui-slot-head');
      if (props.icon) head.append(tag('span', 'iui-slot-icon', props.icon));
      head.append(title);
      body.append(head);
      if (props.detail) body.append(bindText(tag('span', 'iui-slot-detail'), props.detail, ctl.rt));
      if (props.image) body.append(picture(ctl, child.node.id, props.image, props.title, 'iui-slot-photo'));
      const meta = tag('small', 'iui-slot-meta');
      body.append(meta);
      row.append(time, body);
      const entry = {el: row, props, meta, check: null, index: 0};
      if (api?.check) {
        entry.index = api.nextSlot();
        entry.check = tag('button', 'iui-slot-check');
        entry.check.type = 'button';
        entry.check.setAttribute('aria-label', `Отметить: ${textOf(props.title, ctl.rt.values)}`);
        entry.check.append(icon('check'));
        entry.check.onclick = () => api.toggle(entry.index);
        row.append(entry.check);
      }
      list.append(row); rows.push(entry);
      child.el = row;
      paint(ctl.rt.values);
    }};
  });

  define('ledger', (node, ctl) => {
    const el = tag('section', 'iui-ledger'), list = tag('div', 'iui-ledger-list'), foot = tag('div', 'iui-ledger-total');
    const footLabel = bindText(tag('span'), node.p.total ?? 'Итого', ctl.rt), footValue = tag('b');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    foot.append(footLabel, footValue);
    el.append(list, foot);
    const format = node.p.format || '', waterfall = Boolean(node.p.waterfall), rows = [];
    let lastGroup = '';
    const draw = values => {
      const amounts = rows.map(row => row.amount(values));
      let running = 0, sum = 0;
      const spans = rows.map((row, index) => {
        if (row.props.result) return [0, amounts[index]];
        const from = running;
        running += amounts[index]; sum += amounts[index];
        return [from, running];
      });
      const reach = (waterfall ? Math.max(...spans.flat().map(Math.abs), 0) : Math.max(...amounts.map(Math.abs), 0)) || 1;
      rows.forEach((row, index) => {
        const amount = amounts[index], text = formatValue(amount, format);
        if (row.value.textContent !== text) row.value.textContent = text;
        const [from, to] = waterfall ? spans[index] : [0, amount];
        const left = Math.min(Math.abs(from), Math.abs(to)), right = Math.max(Math.abs(from), Math.abs(to));
        row.fill.style.left = `${left / reach * 100}%`;
        row.fill.style.width = `${Math.max(.5, (right - left) / reach * 100)}%`;
        if (!row.props.tone) row.fill.style.background = row.props.result ? 'var(--text)' : amount < 0 ? 'var(--iui-danger)' : 'var(--iui-accent)';
        row.paintQty?.(values);
      });
      foot.hidden = !rows.length || rows.some(row => row.props.result);
      const total = formatValue(sum, format);
      if (footValue.textContent !== total) footValue.textContent = total;
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const props = child.node.p;
      if (props.group && props.group !== lastGroup) { lastGroup = props.group; list.append(tag('div', 'iui-eyebrow iui-entry-group', props.group)); }
      const row = tag('div', 'iui-entry'), line = tag('div', 'iui-entry-line'), label = tag('div', 'iui-row-label'), value = tag('b', 'iui-entry-value');
      if (props.result) row.classList.add('is-result');
      if (props.tone) { row.dataset.tone = props.tone; value.dataset.tone = props.tone; }
      label.append(bindText(tag('span'), props.name, ctl.rt));
      const small = tag('small');
      label.append(small);
      line.append(label, value);
      const track = tag('div', 'iui-entry-bar'), fill = tag('i');
      if (props.tone) fill.style.background = toneVar(props.tone);
      track.append(fill);
      row.append(line);
      const hasQty = props.qty !== undefined, qtyVar = `_qty${child.node.id}`;
      const qtyOf = values => {
        if (!hasQty) return 1;
        return props.edit ? toNumber(values[qtyVar]) : toNumber(valueOf(props.qty, values));
      };
      let paintQty = values => {
        const hint = props.hint !== undefined ? textOf(props.hint, values) : '';
        const unit = props.unit !== undefined ? textOf(props.unit, values) : '';
        const price = formatValue(toNumber(valueOf(props.amount, values)), format);
        const each = hasQty ? `${props.edit ? '' : `${formatValue(qtyOf(values))} ${unit} × `}${price}${props.edit && unit ? ` за ${unit}` : ''}` : '';
        const text = [each, hint].filter(Boolean).join(' · ');
        small.hidden = !text;
        if (small.textContent !== text) small.textContent = text;
      };
      if (hasQty && props.edit) {
        const initial = toNumber(valueOf(props.qty, ctl.rt.values)), step = Number.isInteger(initial) ? 1 : .5, ceiling = Math.max(99, initial * 10);
        internal(ctl, qtyVar, initial);
        const stepper = tag('div', 'iui-entry-stepper'), minus = tag('button', 'iui-round is-small', '−'), plus = tag('button', 'iui-round is-small', '+'), count = tag('span', 'iui-entry-qty');
        minus.type = plus.type = 'button';
        minus.setAttribute('aria-label', 'Меньше'); plus.setAttribute('aria-label', 'Больше');
        const change = direction => {
          const next = Math.max(0, Math.min(ceiling, toNumber(ctl.rt.values[qtyVar]) + direction * step));
          ctl.rt.set(qtyVar, next); haptic();
        };
        minus.onclick = () => change(-1); plus.onclick = () => change(1);
        stepper.append(minus, count, plus);
        row.append(stepper);
        const base = paintQty;
        paintQty = values => {
          base(values);
          const current = toNumber(values[qtyVar]), unit = props.unit !== undefined ? textOf(props.unit, values) : '';
          count.textContent = `${formatValue(current)}${unit ? ` ${unit}` : ''}`;
          minus.disabled = current <= 0; plus.disabled = current >= ceiling;
        };
      }
      row.append(track);
      list.append(row);
      rows.push({props, value, fill, paintQty: values => paintQty(values), amount: values => toNumber(valueOf(props.amount, values)) * qtyOf(values)});
      child.el = row;
      draw(ctl.rt.values);
    }};
  });
  define('entry', () => ({el: null}));

  const END_ICONS = {success: 'check', green: 'check', teal: 'check', warning: 'clock', orange: 'clock', yellow: 'clock', danger: 'zap', red: 'zap'};
  define('decide', (node, ctl) => {
    const el = tag('section', 'iui-card iui-decide'), trail = chipBar(ctl), stage = tag('div', 'iui-decide-stage');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    trail.hidden = true;
    el.append(trail, stage);
    const name = internal(ctl, `_path${node.id}`, []), root = {kids: []};
    let signature = null, drawn = '';
    const go = path => { ctl.rt.set(name, path); haptic(); };
    const finish = (data, values) => {
      const props = data.node.p, box = tag('div', 'iui-end'), head = tag('div', 'iui-end-head');
      box.dataset.tone = props.tone || 'accent';
      head.append(icon(END_ICONS[props.tone] || 'lightbulb'), bindText(tag('b'), props.result, ctl.rt));
      box.append(head);
      if (props.detail) box.append(bindText(tag('p'), props.detail, ctl.rt));
      if (props.url) box.append(openLink(tag('a', 'iui-end-link', 'Подробнее'), props.url));
      return box;
    };
    const restart = () => {
      const button = tag('button', 'iui-button is-secondary iui-decide-again');
      button.type = 'button';
      button.append(icon('refresh-cw'), tag('span', '', 'Начать заново'));
      button.onclick = () => go([]);
      return button;
    };
    const draw = values => {
      const path = [], answers = [];
      let current = root.kids[0] || null;
      for (const step of listOf(values[name])) {
        const way = current?.node.c === 'ask' ? current.kids[toNumber(step)] : null;
        if (!way) break;
        path.push(toNumber(step)); answers.push(way);
        current = way.kids[0] || {node: {c: 'open'}, kids: [], way};
      }
      const texts = current?.node.c === 'ask' ? [current.node.id, textOf(current.node.p.question, values), ...current.kids.map(item => textOf(item.node.p.answer, values))] : [current?.node.id, current?.node.c];
      const next = JSON.stringify([path, texts, ctl.ready, answers.map(item => textOf(item.node.p.answer, values))]);
      if (next === signature) return;
      signature = next;
      trail.hidden = !answers.length;
      trail.replaceChildren(...answers.map((way, index) => {
        const chip = tag('button', 'iui-chip iui-decide-step', textOf(way.node.p.answer, values));
        chip.type = 'button';
        chip.setAttribute('aria-label', `Вернуться: ${textOf(way.node.p.answer, values)}`);
        chip.onclick = () => go(path.slice(0, index));
        return chip;
      }));
      stage.replaceChildren();
      if (current?.node.c === 'ask') {
        const props = current.node.p;
        stage.append(bindText(tag('p', 'iui-decide-question'), props.question, ctl.rt));
        if (props.hint) stage.append(bindText(tag('p', 'iui-note'), props.hint, ctl.rt));
        const ways = tag('div', 'iui-decide-ways');
        current.kids.forEach((way, index) => {
          const button = bindText(tag('button', 'iui-way'), way.node.p.answer, ctl.rt);
          button.type = 'button';
          button.onclick = () => go([...path, index]);
          ways.append(button);
        });
        stage.append(ways);
      } else if (current?.node.c === 'end') {
        stage.append(finish(current, values), restart());
      } else if (current?.node.c === 'open' && ctl.ready) {
        // строка вывода могла выпасть из-за ошибки модели: человек не должен застрять на пустом месте
        stage.append(tag('p', 'iui-note', 'Для этого ответа вывода нет.'), restart());
      }
      // анимация только при переходе по ветке, а не при каждой новой строке потока
      const place = JSON.stringify(path);
      if (place !== drawn && ctl.ready) softIn(stage);
      drawn = place;
    };
    ctl.rt.watch(draw);
    return {el, add(child) { root.kids.push(child.data); ctl.rt.schedule(); }};
  });
  define('ask way end', (node, ctl) => {
    const data = {node, kids: []};
    return {el: null, data, add(child) { data.kids.push(child.data); ctl.rt.schedule(); }};
  });

  define('draft', (node, ctl) => {
    const el = tag('section', 'iui-card iui-draft'), bar = chipBar(ctl), sheet = tag('div', 'iui-draft-sheet'), text = tag('p', 'iui-draft-text'), count = tag('small', 'iui-draft-count');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    if (node.p.to !== undefined || node.p.channel) {
      const to = tag('div', 'iui-draft-to');
      if (node.p.to !== undefined) to.append(bindText(tag('span'), node.p.to, ctl.rt));
      if (node.p.channel) to.append(tag('span', '', node.p.channel));
      el.append(to);
    }
    bar.hidden = true;
    sheet.append(text, count);
    el.append(bar, sheet);
    const actions = tag('div', 'iui-draft-actions'), shorter = tag('button', 'iui-button is-chip', 'Переписать короче');
    shorter.type = 'button';
    const name = internal(ctl, `_version${node.id}`, 0), versions = [];
    const currentVersion = () => versions[clampInt(ctl.rt.values[name], versions.length)];
    shorter.onclick = () => {
      const version = currentVersion();
      if (!version) return;
      haptic();
      const label = textOf(version.label ?? '', ctl.rt.values);
      window.DokiUIHost?.send?.(label ? `Перепиши вариант «${label}» короче` : 'Перепиши этот текст короче');
    };
    actions.append(copyButton('iui-button is-primary iui-draft-copy', 'Копировать', () => currentVersion()?.body || ''), shorter);
    el.append(actions);
    const draw = values => {
      if (!versions.length) return;
      const active = clampInt(values[name], versions.length), version = versions[active];
      versions.forEach((item, index) => {
        item.chip.classList.toggle('is-on', index === active);
        item.chip.setAttribute('aria-pressed', String(index === active));
      });
      // текст только как текст: он копируется и отправляется человеком, разметка здесь не нужна
      if (text.textContent !== version.body) text.textContent = version.body;
      if (version.tone) sheet.dataset.tone = version.tone; else delete sheet.dataset.tone;
      const size = [...version.body].length;
      count.textContent = `${formatValue(size, 'int')} ${formatValue(size, 'plural:символ,символа,символов')}`;
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const props = child.node.p, index = versions.length, chip = bindText(tag('button', 'iui-chip'), props.label ?? `Вариант ${index + 1}`, ctl.rt);
      chip.type = 'button';
      chip.onclick = () => { ctl.rt.set(name, index); haptic(); };
      bar.append(chip);
      versions.push({body: props.body, label: props.label, tone: props.tone, chip});
      bar.hidden = versions.length < 2;
      draw(ctl.rt.values);
    }};
  });
  define('version', () => ({el: null}));

  define('tree', (node, ctl) => {
    const el = tag('section', 'iui-tree'), list = tag('div', 'iui-tree-list');
    if (node.p.mono) el.classList.add('is-mono');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    el.append(list);
    const name = internal(ctl, `_tree${node.id}`, []), levels = node.p.open === undefined ? 1 : Math.max(0, node.p.open), rows = [];
    const api = {
      mono: Boolean(node.p.mono), rows,
      isOpen: (id, depth) => (depth < levels) !== listOf(ctl.rt.values[name]).includes(id),
      toggle: id => {
        const toggled = new Set(listOf(ctl.rt.values[name]));
        if (toggled.has(id)) toggled.delete(id); else toggled.add(id);
        // список в состоянии ограничен: старые отметки уходят первыми
        ctl.rt.set(name, [...toggled].slice(-60)); haptic();
      },
    };
    ctl.rt.watch(() => { for (const paint of rows) paint(); });
    return {el, add(child) { child.setup(api, 0); list.append(child.el); }};
  });
  define('node', (node, ctl) => {
    const props = node.p, el = tag('div', 'iui-tree-node'), row = tag('button', 'iui-tree-row is-leaf'), kids = tag('div', 'iui-tree-kids'), mark = tag('span', 'iui-tree-mark');
    row.type = 'button';
    if (props.tone) row.dataset.tone = props.tone;
    const text = tag('span', 'iui-tree-text'), line = tag('span', 'iui-tree-line');
    if (props.icon) line.append(tag('span', 'iui-tree-emoji', props.icon));
    line.append(bindText(tag('span', 'iui-tree-name'), props.name, ctl.rt));
    if (props.badge !== undefined) line.append(bindText(tag('span', 'iui-tree-badge'), props.badge, ctl.rt));
    text.append(line);
    if (props.detail !== undefined) text.append(bindText(tag('small', 'iui-tree-detail'), props.detail, ctl.rt));
    row.append(mark, text);
    kids.hidden = true;
    el.append(row, kids);
    let api = null, depth = 0, shown = null;
    const paint = () => {
      const parent = kids.children.length > 0;
      row.classList.toggle('is-leaf', !parent);
      if (parent) {
        const open = api.isOpen(node.id, depth);
        if (open !== shown) {
          shown = open;
          kids.hidden = !open;
          row.setAttribute('aria-expanded', String(open));
          if (open && ctl.ready) softIn(kids);
        }
      } else row.removeAttribute('aria-expanded');
      const kind = parent ? (api.mono ? 'folder' : 'chevron-down') : (api.mono ? 'file' : '');
      if (mark.dataset.kind !== kind) { mark.dataset.kind = kind; mark.replaceChildren(...(kind ? [icon(kind)] : [])); }
    };
    row.onclick = () => { if (kids.children.length) api.toggle(node.id); };
    return {el, setup(owner, level) { api = owner; depth = level; api.rows.push(paint); paint(); }, add(child) {
      child.setup(api, depth + 1);
      kids.append(child.el);
      paint();
    }};
  });

  define('matrix', (node, ctl) => {
    const el = tag('section', 'iui-card iui-matrix'), weights = tag('div', 'iui-weights'), list = tag('div', 'iui-matrix-list');
    const details = tag('details', 'iui-details'), summary = tag('summary', 'iui-details-head'), body = tag('div', 'iui-details-body'), tableBox = tag('div', 'iui-table-wrap iui-scroll-x');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    summary.append(tag('span', '', 'Все оценки'));
    body.append(tableBox, tag('p', 'iui-note', 'Оценки - мнение модели по источникам, важность меняйте под себя.'));
    details.append(summary, body);
    weights.hidden = true; details.hidden = true;
    const weightsLabel = tag('div', 'iui-field-label', 'Что для вас важнее');
    weightsLabel.hidden = true;
    el.append(weightsLabel, weights, list, details);
    const name = internal(ctl, `_weights${node.id}`, []), scale = node.p.scale || 10, crits = [], options = [];
    let order = '';
    const weightsOf = values => {
      const stored = listOf(values[name]);
      return crits.map((crit, index) => stored.length === crits.length ? Math.max(0, toNumber(stored[index])) : crit.weight);
    };
    const paintTable = () => {
      const table = tag('table', 'iui-table iui-matrix-table'), head = tag('tr'), rows = tag('tbody');
      head.append(tag('th', '', 'Критерий'));
      for (const option of options) head.append(tag('th', '', textOf(option.props.name, ctl.rt.values)));
      crits.forEach((crit, index) => {
        const row = tag('tr'), top = Math.max(...options.map(option => option.props.scores[index]));
        row.append(tag('td', '', textOf(crit.props.name, ctl.rt.values)));
        for (const option of options) row.append(tag('td', option.props.scores[index] === top && options.length > 1 ? 'is-top' : '', formatValue(option.props.scores[index])));
        rows.append(row);
      });
      const thead = tag('thead');
      thead.append(head);
      table.append(thead, rows);
      tableBox.replaceChildren(table);
    };
    const draw = values => {
      const current = weightsOf(values), whole = current.reduce((sum, value) => sum + value, 0);
      crits.forEach((crit, index) => {
        crit.value.textContent = formatValue(current[index]);
        crit.minus.disabled = current[index] <= 0;
        crit.plus.disabled = current[index] >= crit.top;
      });
      for (const option of options) {
        option.total = whole ? option.props.scores.reduce((sum, score, index) => sum + score * (current[index] || 0), 0) / whole : 0;
        option.score.textContent = formatValue(option.total, '.1');
        option.segments.forEach((segment, index) => {
          const part = whole ? option.props.scores[index] * (current[index] || 0) / (whole * scale) * 100 : 0;
          segment.style.width = `${part}%`;
          segment.hidden = part <= 0;
        });
        option.track.setAttribute('aria-label', `${textOf(option.props.name, values)}: ${formatValue(option.total, '.1')} из ${formatValue(scale)}`);
      }
      const sorted = options.slice().sort((a, b) => b.total - a.total || a.index - b.index), next = sorted.map(option => option.index).join();
      if (next !== order) {
        const before = new Map(options.map(option => [option, option.el.getBoundingClientRect().top]));
        for (const option of sorted) list.append(option.el);
        if (order && ctl.ready && !reducedMotion()) for (const option of options) {
          const shift = before.get(option) - option.el.getBoundingClientRect().top;
          if (shift && option.el.animate) option.el.animate([{transform: `translateY(${shift}px)`}, {transform: 'none'}], {duration: 280, easing: 'cubic-bezier(.22,1,.36,1)'});
        }
        order = next;
      }
      const best = whole && sorted.length > 1 ? sorted[0] : null;
      for (const option of options) {
        const on = option === best;
        option.el.classList.toggle('is-best', on);
        option.badge.hidden = !on;
      }
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const props = child.node.p;
      if (child.node.c === 'crit') {
        const index = crits.length, row = tag('div', 'iui-weight'), label = tag('div', 'iui-weight-label'), dot = tag('i'), minus = tag('button', 'iui-round is-small', '−'), plus = tag('button', 'iui-round is-small', '+'), value = tag('b', 'iui-weight-value');
        dot.style.background = toneVar(CHART_TONES[index % CHART_TONES.length]);
        const name2 = tag('span');
        name2.append(bindText(tag('span'), props.name, ctl.rt));
        if (props.hint !== undefined) name2.append(bindText(tag('small'), props.hint, ctl.rt));
        label.append(dot, name2);
        minus.type = plus.type = 'button';
        minus.setAttribute('aria-label', `Меньше важность: ${textOf(props.name, ctl.rt.values)}`);
        plus.setAttribute('aria-label', `Больше важность: ${textOf(props.name, ctl.rt.values)}`);
        const initial = props.weight === undefined ? 1 : Math.max(0, props.weight), crit = {props, weight: initial, top: Math.max(5, initial), value, minus, plus};
        const change = direction => {
          const current = weightsOf(ctl.rt.values);
          current[index] = Math.max(0, Math.min(crit.top, current[index] + direction));
          ctl.rt.set(name, current); haptic();
        };
        minus.onclick = () => change(-1); plus.onclick = () => change(1);
        const stepper = tag('div', 'iui-weight-stepper');
        stepper.append(minus, value, plus);
        row.append(label, stepper);
        weights.append(row);
        crits.push(crit);
        weights.hidden = false; weightsLabel.hidden = false;
        child.el = row;
      } else {
        const card = tag('article', 'iui-opt'), head = tag('div', 'iui-opt-head'), badge = tag('span', 'iui-badge iui-opt-badge'), titleBox = tag('div', 'iui-opt-title');
        badge.append(icon('check'), tag('span', '', 'Лучший по вашим весам'));
        badge.hidden = true;
        const title = bindText(tag(props.url ? 'a' : 'b', 'iui-opt-name'), props.name, ctl.rt);
        if (props.url) openLink(title, props.url);
        titleBox.append(title);
        if (props.why !== undefined) titleBox.append(bindText(tag('span', 'iui-opt-why'), props.why, ctl.rt));
        const score = tag('b'), scoreBox = tag('div', 'iui-opt-score');
        scoreBox.append(score, tag('small', '', `из ${formatValue(scale)}`));
        head.append(titleBox, scoreBox);
        if (props.image) head.prepend(picture(ctl, child.node.id, props.image, props.name, 'iui-opt-thumb'));
        const track = tag('div', 'iui-opt-track');
        track.setAttribute('role', 'img');
        const segments = props.scores.map((_, index) => {
          const segment = tag('i');
          segment.style.background = toneVar(CHART_TONES[index % CHART_TONES.length]);
          track.append(segment);
          return segment;
        });
        card.append(badge, head, track);
        list.append(card);
        options.push({props, el: card, score, segments, track, badge, total: 0, index: options.length});
        details.hidden = options.length < 1 || crits.length < 1;
        paintTable();
        child.el = card;
      }
      draw(ctl.rt.values);
    }};
  });
  define('crit opt', () => ({el: null}));

  const LEVEL_RANK = {danger: 0, red: 0, warning: 1, orange: 1, yellow: 1, success: 3, green: 3, teal: 3, muted: 3};
  const LEVEL_FACE = {0: ['zap', 'Срочно'], 1: ['clock', 'Скоро'], 2: ['lightbulb', ''], 3: ['check', 'Можно подождать']};
  const levelRank = tone => LEVEL_RANK[tone] ?? 2;
  define('triage', (node, ctl) => {
    const el = tag('section', 'iui-triage');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    const list = tag('div', 'iui-triage-list');
    el.append(list);
    const name = internal(ctl, `_open${node.id}`, []), levels = [];
    const draw = values => {
      const top = Math.min(...levels.map(level => level.rank), 9), opened = listOf(values[name]);
      for (const level of levels) {
        // без признаков раскрывать нечего: уровень - просто строка, без стрелки
        const fixed = level.rank === top, plain = !level.count, open = fixed || opened.includes(level.id);
        level.el.classList.toggle('is-top', fixed);
        level.el.classList.toggle('is-plain', plain);
        level.el.classList.toggle('is-open', open && !plain);
        level.head.disabled = fixed || plain;
        if (fixed || plain) level.head.removeAttribute('aria-expanded'); else level.head.setAttribute('aria-expanded', String(open));
        level.signs.hidden = !open;
        level.summary.hidden = open || !level.count;
        level.summary.textContent = `${level.count} ${formatValue(level.count, 'plural:признак,признака,признаков')}`;
      }
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const rank = levelRank(child.node.p.tone), [faceIcon, word] = LEVEL_FACE[rank], level = child.level;
      level.rank = rank;
      level.word.textContent = word;
      level.word.hidden = !word;
      level.icon.replaceChildren(icon(faceIcon));
      level.head.onclick = () => {
        const opened = new Set(listOf(ctl.rt.values[name]));
        if (opened.has(level.id)) opened.delete(level.id); else opened.add(level.id);
        ctl.rt.set(name, [...opened]); haptic();
      };
      level.changed = () => draw(ctl.rt.values);
      // тяжёлые выше, даже если модель написала уровни в другом порядке
      const next = levels.find(item => item.rank > rank);
      list.insertBefore(child.el, next ? next.el : null);
      levels.push(level);
      draw(ctl.rt.values);
    }};
  });
  define('level', (node, ctl) => {
    const el = tag('section', 'iui-level'), head = tag('button', 'iui-level-head'), face = tag('span', 'iui-level-face'), iconBox = tag('span', 'iui-level-icon'), word = tag('span', 'iui-level-word'), signs = tag('ul', 'iui-level-signs');
    if (node.p.tone) el.dataset.tone = node.p.tone;
    head.type = 'button';
    const text = tag('span', 'iui-level-text'), summary = tag('small', 'iui-level-summary');
    face.append(iconBox, word);
    text.append(face, bindText(tag('span', 'iui-level-action'), node.p.action, ctl.rt), summary);
    head.append(text, icon('chevron-down', 'iui-level-chevron'));
    el.append(head, signs);
    const level = {el, head, id: node.id, word, icon: iconBox, signs, summary, count: 0, rank: 2, changed: null};
    return {el, level, add(child) {
      const item = tag('li');
      item.append(tag('i'), bindText(tag('span'), child.node.p.text, ctl.rt));
      signs.append(item);
      level.count = signs.children.length;
      child.el = item;
      level.changed?.();
    }};
  });
  define('sign', () => ({el: null}));

  define('gauge', (node, ctl) => {
    const props = node.p, el = tag('section', 'iui-gauge'), head = tag('div', 'iui-gauge-head'), number = tag('div', 'iui-gauge-number'), value = tag('strong'), badge = tag('span', 'iui-gauge-zone');
    if (props.label !== undefined) el.append(bindText(tag('div', 'iui-field-label'), props.label, ctl.rt));
    number.append(value);
    if (props.unit !== undefined) number.append(bindText(tag('span'), props.unit, ctl.rt));
    head.append(number, badge);
    const scale = tag('div', 'iui-gauge-scale'), marker = tag('i', 'iui-gauge-marker'), bar = tag('div', 'iui-gauge-bar'), ticks = tag('div', 'iui-gauge-ticks'), legend = tag('div', 'iui-gauge-legend');
    bar.setAttribute('role', 'img');
    scale.append(marker, bar, ticks);
    el.append(head, scale, legend);
    if (props.hint !== undefined) el.append(bindText(tag('p', 'iui-note'), props.hint, ctl.rt));
    const zones = [], format = props.format || '';
    badge.hidden = true;
    const draw = values => {
      const amount = toNumber(valueOf(props.value, values)), uppers = zones.map(zone => toNumber(valueOf(zone.node.p.upto, values)));
      const low = props.min !== undefined ? toNumber(valueOf(props.min, values)) : Math.min(0, amount, ...uppers);
      const high = props.max !== undefined ? toNumber(valueOf(props.max, values)) : Math.max(amount, ...uppers, low + 1);
      const span = (high - low) || 1, place = number => Math.max(0, Math.min(100, (number - low) / span * 100));
      value.textContent = formatValue(amount, format);
      marker.style.left = `${place(amount)}%`;
      let start = low, currentIndex = -1;
      zones.forEach((zone, index) => {
        // последняя зона тянется до конца шкалы: выше её границы значение всё равно считается в ней
        const upper = uppers[index], width = (index === zones.length - 1 ? 100 : place(upper)) - place(start);
        zone.segment.style.flexGrow = String(Math.max(.1, width));
        if (currentIndex < 0 && amount <= upper) currentIndex = index;
        zone.limit.textContent = `до ${formatValue(upper, format)}`;
        start = upper;
      });
      if (currentIndex < 0 && zones.length) currentIndex = zones.length - 1;
      zones.forEach((zone, index) => {
        const on = index === currentIndex;
        zone.entry.classList.toggle('is-on', on);
        zone.segment.classList.toggle('is-on', on);
      });
      const current = zones[currentIndex];
      badge.hidden = !current?.node.p.label;
      if (current) {
        badge.textContent = textOf(current.node.p.label ?? '', values);
        badge.dataset.tone = current.tone;
      }
      bar.setAttribute('aria-label', `${textOf(props.label ?? '', values)}: ${formatValue(amount, format)}${current ? `, ${textOf(current.node.p.label ?? '', values)}` : ''}`);
      // соседние подписи шкалы на узком экране наезжают друг на друга, лишние прячем
      const width = bar.clientWidth || 300, marks = [low, ...uppers];
      let last = -Infinity;
      ticks.replaceChildren(...marks.flatMap((mark, index) => {
        const at = place(mark), px = at / 100 * width;
        const isEnd = index === marks.length - 1;
        if (px - last < 30 && !isEnd) return [];
        last = px;
        const tick = tag('span', at <= 0 ? 'is-start' : at >= 100 ? 'is-end' : '', formatValue(mark, format));
        tick.style.left = `${at}%`;
        return [tick];
      }));
    };
    ctl.rt.watch(draw);
    ctl.onAttach(() => draw(ctl.rt.values));
    return {el, add(child) {
      const tone = child.node.p.tone || CHART_TONES[zones.length % CHART_TONES.length], segment = tag('i'), entry = tag('div', 'iui-gauge-entry'), dot = tag('i'), limit = tag('small');
      segment.style.background = toneVar(tone);
      dot.style.background = toneVar(tone);
      const name = tag('span');
      if (child.node.p.label !== undefined) bindText(name, child.node.p.label, ctl.rt);
      entry.append(dot, name, limit);
      bar.append(segment); legend.append(entry);
      zones.push({node: child.node, tone, segment, entry, limit});
      child.el = entry;
      draw(ctl.rt.values);
    }};
  });
  define('zone', () => ({el: null}));

  const folded = text => String(text || '').toLocaleLowerCase('ru').replace(/ё/g, 'е');
  define('terms', (node, ctl) => {
    const el = tag('section', 'iui-terms'), search = tag('div', 'iui-terms-search'), input = tag('input', 'iui-input'), bar = chipBar(ctl), list = tag('div', 'iui-terms-list'), empty = tag('p', 'iui-note', 'Ничего не нашлось.');
    if (node.p.title) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    input.type = 'search'; input.placeholder = 'Поиск';
    input.setAttribute('aria-label', 'Поиск по словарю'); input.setAttribute('enterkeyhint', 'search');
    search.append(icon('search'), input);
    search.hidden = true; bar.hidden = true; empty.hidden = true;
    el.append(search, bar, list, empty);
    const tagVar = internal(ctl, `_tag${node.id}`, ''), items = [], tags = [];
    let query = '';
    const filter = values => {
      const current = String(values[tagVar] || ''), needle = folded(query.trim());
      let shown = 0;
      for (const item of items) {
        const on = (!current || item.tag === current) && (!needle || item.text.includes(needle));
        item.el.hidden = !on;
        if (on) shown++;
      }
      empty.hidden = shown > 0 || !items.length;
      for (const chip of bar.children) {
        const on = chip.dataset.tag === current;
        chip.classList.toggle('is-on', on);
        chip.setAttribute('aria-pressed', String(on));
      }
    };
    input.addEventListener('input', () => { query = input.value; filter(ctl.rt.values); });
    ctl.rt.watch(filter);
    const addChip = (label, value) => {
      const chip = tag('button', 'iui-chip', label);
      chip.type = 'button'; chip.dataset.tag = value;
      chip.onclick = () => { ctl.rt.set(tagVar, value); haptic(); };
      bar.append(chip);
    };
    return {el, add(child) {
      const props = child.node.p, values = ctl.rt.values, row = tag('div', 'iui-term'), head = tag(props.example !== undefined ? 'button' : 'div', 'iui-term-head'), text = tag('span', 'iui-term-text'), line = tag('span', 'iui-term-line');
      line.append(bindText(tag('b'), props.word, ctl.rt));
      if (props.say !== undefined) line.append(bindText(tag('small', 'iui-term-say'), props.say, ctl.rt));
      text.append(line);
      if (props.meaning !== undefined) text.append(bindText(tag('span', 'iui-term-meaning'), props.meaning, ctl.rt));
      head.append(text);
      row.append(head);
      if (props.example !== undefined) {
        head.type = 'button';
        head.setAttribute('aria-expanded', 'false');
        head.append(icon('chevron-down', 'iui-term-chevron'));
        const example = bindText(tag('blockquote', 'iui-quote iui-term-example'), props.example, ctl.rt);
        example.hidden = true;
        row.append(example);
        head.onclick = () => {
          example.hidden = !example.hidden;
          row.classList.toggle('is-open', !example.hidden);
          head.setAttribute('aria-expanded', String(!example.hidden));
          if (!example.hidden) softIn(example);
          haptic();
        };
      }
      list.append(row);
      items.push({el: row, tag: props.tag || '', text: folded([props.word, props.meaning, props.example, props.say].map(item => textOf(item ?? '', values)).join(' '))});
      if (props.tag && !tags.includes(props.tag)) {
        if (!tags.length) addChip('Все', '');
        tags.push(props.tag);
        addChip(props.tag, props.tag);
      }
      bar.hidden = tags.length < 2;
      search.hidden = !node.p.search && items.length <= 8;
      child.el = row;
      filter(values);
    }};
  });
  define('term', () => ({el: null}));

  let sharedAudio = null;
  // звук разрешён только после касания, поэтому контекст заводится в обработчике кнопки
  const wakeAudio = () => {
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (Context && !sharedAudio) sharedAudio = new Context();
      sharedAudio?.resume?.();
    } catch { sharedAudio = null; }
  };
  const beepNow = (frequency = 880, length = .14) => {
    if (!sharedAudio) return;
    try {
      const oscillator = sharedAudio.createOscillator(), gain = sharedAudio.createGain(), at = sharedAudio.currentTime;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(.0001, at);
      gain.gain.exponentialRampToValueAtTime(.18, at + .012);
      gain.gain.exponentialRampToValueAtTime(.0001, at + length);
      oscillator.connect(gain).connect(sharedAudio.destination);
      oscillator.start(at); oscillator.stop(at + length + .02);
    } catch {}
  };
  // считаем по метке времени, а не по тикам: фон и спящий экран не сбивают отсчёт, состояние переживает перезагрузку
  function clockEngine(ctl, name, plan, {sound = false, paint}) {
    internal(ctl, name, {run: false, at: 0, done: 0});
    let ticker = 0, wake = null, lastKind = '', away = 0;
    const read = () => {
      const state = ctl.rt.values[name];
      return state && typeof state === 'object' && !Array.isArray(state) ? {run: Boolean(state.run), at: toNumber(state.at), done: toNumber(state.done)} : {run: false, at: 0, done: 0};
    };
    const elapsed = state => state.done + (state.run ? Math.max(0, Date.now() - state.at) : 0);
    const phase = () => {
      const {work, rest, rounds} = plan(), state = read(), ms = elapsed(state), workMs = work * 1000, restMs = rest * 1000, cycle = workMs + restMs, total = rounds * workMs + (rounds - 1) * restMs;
      if (ms >= total) return {kind: 'done', round: rounds, rounds, left: 0, span: workMs, run: false, started: true, total};
      const round = Math.min(rounds - 1, Math.floor(ms / cycle)), inside = ms - round * cycle, isWork = inside < workMs;
      return {kind: isWork ? 'work' : 'rest', round: round + 1, rounds, left: isWork ? workMs - inside : cycle - inside, span: isWork ? workMs : restMs, run: state.run, started: ms > 0, total};
    };
    const releaseWake = () => { try { wake?.release?.(); } catch {} wake = null; };
    const stopTicker = () => { clearInterval(ticker); ticker = 0; releaseWake(); };
    const announce = info => {
      if (info.kind === lastKind) return;
      const changed = lastKind && read().run;
      lastKind = info.kind;
      if (!changed && info.kind !== 'done') return;
      if (sound) { beepNow(info.kind === 'rest' ? 520 : 880); if (info.kind === 'done') setTimeout(() => beepNow(1040, .22), 180); }
      if (sound) try { navigator.vibrate?.(info.kind === 'done' ? [120, 80, 120] : 90); } catch {}
    };
    const tick = () => {
      if (!ctl.root.isConnected) {
        // сообщение могут перерисовать, но совсем исчезнувшему виджету считать незачем
        if (++away > 40) stopTicker();
        return;
      }
      away = 0;
      const info = phase();
      announce(info);
      if (info.kind === 'done' && read().run) {
        ctl.rt.set(name, {run: false, at: 0, done: Math.round(info.total)});
        stopTicker();
      }
      paint(phase());
    };
    const startTicker = () => {
      if (ticker) return;
      ticker = setInterval(tick, 200);
      navigator.wakeLock?.request?.('screen').then(lock => { if (ticker) wake = lock; else lock.release?.(); }).catch(() => {});
    };
    const engine = {
      phase, read,
      toggle() {
        if (sound) wakeAudio();
        const state = read(), info = phase();
        if (info.kind === 'done') { lastKind = ''; ctl.rt.set(name, {run: true, at: Date.now(), done: 0}); startTicker(); }
        else if (state.run) { ctl.rt.set(name, {run: false, at: 0, done: Math.round(elapsed(state))}); stopTicker(); }
        else { ctl.rt.set(name, {run: true, at: Date.now(), done: state.done}); startTicker(); }
        paint(phase());
      },
      reset() { lastKind = ''; ctl.rt.set(name, {run: false, at: 0, done: 0}); stopTicker(); paint(phase()); },
    };
    lastKind = phase().kind;
    if (read().run) ctl.onAttach(startTicker);
    ctl.rt.watch(() => paint(phase()));
    return engine;
  }
  const clockText = ms => {
    const whole = Math.ceil(ms / 1000), hours = Math.floor(whole / 3600), minutes = Math.floor(whole % 3600 / 60), seconds = whole % 60;
    return `${hours ? `${hours}:${String(minutes).padStart(2, '0')}` : minutes}:${String(seconds).padStart(2, '0')}`;
  };
  const timerPlan = (ctl, seconds, rest, rounds) => () => ({
    work: Math.max(1, Math.min(86400, toNumber(valueOf(seconds, ctl.rt.values)))),
    rest: rest === undefined ? 0 : Math.max(0, Math.min(86400, toNumber(valueOf(rest, ctl.rt.values)))),
    rounds: Math.max(1, Math.min(99, Math.trunc(rounds || 1))),
  });
  define('timer', (node, ctl) => {
    const props = node.p, el = tag('section', 'iui-card iui-timer'), box = tag('div', 'iui-timer-ring'), time = tag('strong', 'iui-timer-time'), kind = tag('span', 'iui-timer-kind'), round = tag('span', 'iui-timer-round');
    const svg = svgTag('svg', {viewBox: '0 0 180 180', 'aria-hidden': 'true'}), length = 2 * Math.PI * 82;
    const arc = svgTag('circle', {cx: 90, cy: 90, r: 82, class: 'iui-timer-arc', 'stroke-dasharray': `${length} ${length}`, transform: 'rotate(-90 90 90)'});
    svg.append(svgTag('circle', {cx: 90, cy: 90, r: 82, class: 'iui-timer-track'}), arc);
    kind.setAttribute('aria-live', 'polite');
    const label = tag('div', 'iui-timer-center');
    label.append(time, kind);
    box.append(svg, label);
    const controls = tag('div', 'iui-timer-controls'), toggle = tag('button', 'iui-timer-button is-main'), reset = tag('button', 'iui-timer-button');
    toggle.type = reset.type = 'button';
    reset.append(icon('refresh-cw')); reset.setAttribute('aria-label', 'Сбросить');
    controls.append(reset, toggle);
    el.append(box, round, controls);
    const paint = info => {
      const text = clockText(info.left || (info.kind === 'done' ? 0 : info.span));
      if (time.textContent !== text) time.textContent = text;
      time.classList.toggle('is-long', text.length > 5);
      const name = info.kind === 'done' ? 'Готово' : info.kind === 'rest' ? 'Отдых' : textOf(props.label ?? (info.rounds > 1 ? 'Работа' : 'Таймер'), ctl.rt.values);
      if (kind.textContent !== name) kind.textContent = name;
      el.dataset.phase = info.kind;
      round.hidden = info.rounds < 2;
      round.textContent = `Раунд ${info.round} из ${info.rounds}`;
      arc.setAttribute('stroke-dasharray', `${(info.kind === 'done' ? 1 : info.left / info.span) * length} ${length}`);
      const running = info.run;
      toggle.replaceChildren(running ? tag('span', 'iui-timer-pause') : icon(info.kind === 'done' ? 'refresh-cw' : 'play'));
      toggle.classList.toggle('is-running', running);
      toggle.setAttribute('aria-label', running ? 'Пауза' : info.kind === 'done' ? 'Запустить снова' : 'Старт');
      reset.disabled = !info.started;
    };
    const clock = clockEngine(ctl, `_timer${node.id}`, timerPlan(ctl, props.seconds, props.rest, props.rounds), {sound: Boolean(props.beep), paint});
    toggle.onclick = () => { clock.toggle(); haptic(); };
    reset.onclick = () => { clock.reset(); haptic(); };
    return {el};
  });

  const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  define('calendar', (node, ctl) => {
    const el = tag('section', 'iui-card iui-calendar'), head = tag('div', 'iui-calendar-head'), prev = tag('button', 'iui-round is-small iui-calendar-prev'), next = tag('button', 'iui-round is-small iui-calendar-next'), title = tag('b', 'iui-calendar-month');
    const week = tag('div', 'iui-calendar-week'), grid = tag('div', 'iui-calendar-grid'), list = tag('div', 'iui-calendar-list');
    if (node.p.title !== undefined) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    prev.type = next.type = 'button';
    prev.append(icon('chevron-down')); next.append(icon('chevron-down'));
    prev.setAttribute('aria-label', 'Предыдущий месяц'); next.setAttribute('aria-label', 'Следующий месяц');
    head.append(prev, title, next);
    for (const name of WEEKDAYS) week.append(tag('span', '', name));
    el.append(head, week, grid, list);
    const [baseYear, baseMonth] = node.p.month.split('-').map(Number), marks = [];
    const monthVar = internal(ctl, `_month${node.id}`, 0), dayVar = internal(ctl, `_picked${node.id}`, '');
    const dayKey = (year, month, day) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const monthAt = offset => { const whole = baseYear * 12 + baseMonth - 1 + offset; return {year: Math.floor(whole / 12), month: whole % 12 + 1}; };
    const offsetOf = key => { const date = isoDate(key); return (date.year * 12 + date.month - 1) - (baseYear * 12 + baseMonth - 1); };
    const today = () => { const now = new Date(); return dayKey(now.getFullYear(), now.getMonth() + 1, now.getDate()); };
    let signature = '';
    const draw = values => {
      const last = Math.max(0, ...marks.map(mark => offsetOf(mark.to || mark.from)));
      const offset = Math.max(0, Math.min(last, Math.trunc(toNumber(values[monthVar]))));
      const picked = String(values[dayVar] || '');
      const texts = marks.map(mark => textOf(mark.props.label, values) + textOf(mark.props.detail ?? '', values)).join('|');
      const next_ = `${offset}/${last}/${picked}/${marks.length}/${texts}`;
      if (next_ === signature) return;
      signature = next_;
      const {year, month} = monthAt(offset), first = dayKey(year, month, 1), count = new Date(Date.UTC(year, month, 0)).getUTCDate(), end = dayKey(year, month, count);
      const lead = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7, now = today();
      title.textContent = `${MONTHS_NOMINATIVE[month - 1]} ${year}`;
      head.classList.toggle('has-nav', last > 0);
      prev.disabled = offset <= 0; next.disabled = offset >= last;
      const visible = marks.filter(mark => mark.from <= end && (mark.to || mark.from) >= first);
      const cells = [];
      for (let index = 0; index < lead; index++) cells.push(tag('span', 'iui-date-cell is-blank'));
      for (let day = 1; day <= count; day++) {
        const key = dayKey(year, month, day), here = visible.filter(mark => mark.from <= key && (mark.to || mark.from) >= key);
        const cell = tag(here.length ? 'button' : 'span', 'iui-date-cell');
        cell.append(tag('span', 'iui-date-number', String(day)));
        if (key === now) cell.classList.add('is-today');
        if (here.length) {
          cell.type = 'button';
          cell.classList.add('has-mark');
          cell.dataset.tone = here[0].tone;
          const range = here.find(mark => mark.to);
          if (range) {
            cell.classList.add('in-range');
            if (key === range.from || day === 1) cell.classList.add('range-start');
            if (key === range.to || day === count) cell.classList.add('range-end');
          }
          const dots = tag('span', 'iui-date-dots');
          for (const mark of here.slice(0, 3)) { const dot = tag('i'); dot.style.background = toneVar(mark.tone); dots.append(dot); }
          cell.append(dots);
          cell.setAttribute('aria-label', `${day} ${MONTHS_GENITIVE[month - 1]}: ${here.map(mark => textOf(mark.props.label, values)).join(', ')}`);
          if (picked === key) cell.classList.add('is-on');
          cell.onclick = () => { ctl.rt.set(dayVar, picked === key ? '' : key); haptic(); };
        }
        cells.push(cell);
      }
      grid.replaceChildren(...cells);
      list.replaceChildren(...visible.map(mark => {
        const row = tag('button', 'iui-mark-row'), from = isoDate(mark.from), when = tag('span', 'iui-mark-when');
        row.type = 'button';
        row.dataset.tone = mark.tone;
        when.textContent = mark.to ? `${ruDate(mark.from)} - ${ruDate(mark.to)}` : `${from.day} ${MONTHS_GENITIVE[from.month - 1]}`;
        const body = tag('span', 'iui-mark-body');
        body.append(when, bindText(tag('b'), mark.props.label, ctl.rt));
        if (mark.props.detail !== undefined) body.append(bindText(tag('small'), mark.props.detail, ctl.rt));
        const dot = tag('i', 'iui-mark-dot');
        dot.style.background = toneVar(mark.tone);
        row.append(dot, body);
        const key = mark.from >= first ? mark.from : first;
        const selected = picked && mark.from <= picked && (mark.to || mark.from) >= picked;
        row.classList.toggle('is-on', Boolean(selected));
        row.onclick = () => { ctl.rt.set(dayVar, picked === key ? '' : key); haptic(); };
        return row;
      }));
    };
    prev.onclick = () => { ctl.rt.set(monthVar, Math.max(0, toNumber(ctl.rt.values[monthVar]) - 1)); ctl.rt.set(dayVar, ''); haptic(); };
    next.onclick = () => { ctl.rt.set(monthVar, toNumber(ctl.rt.values[monthVar]) + 1); ctl.rt.set(dayVar, ''); haptic(); };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const props = child.node.p;
      marks.push({props, from: props.day, to: props.to && props.to !== props.day ? props.to : '', tone: props.tone || 'accent'});
      marks.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
      draw(ctl.rt.values);
    }};
  });
  define('date', () => ({el: null}));

  // слова, а не символы: правка в одном слове подсвечивается целиком и читается легче
  const diffTokens = text => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) || [];
  function wordDiff(before, after) {
    const a = diffTokens(before), b = diffTokens(after);
    if (a.length * b.length > 120000 || !a.length || !b.length) return null;
    const width = b.length + 1, table = new Uint16Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
    const left = [], right = [];
    let i = 0, j = 0, common = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { left.push([a[i], false]); right.push([b[j], false]); if (a[i].trim()) common++; i++; j++; }
      else if (j >= b.length || (i < a.length && table[(i + 1) * width + j] >= table[i * width + j + 1])) left.push([a[i++], true]);
      else right.push([b[j++], true]);
    }
    // когда общего почти нет, пословная подсветка только шумит
    const words = Math.max(a.filter(item => item.trim()).length, b.filter(item => item.trim()).length);
    return common / words >= .4 ? {left: mergeWords(left), right: mergeWords(right)} : null;
  }
  // пробел между двумя правками - часть одной правки, иначе подсветка рассыпается на кусочки
  function mergeWords(parts) {
    const out = [];
    parts.forEach(([text, changed], index) => {
      const flag = changed || (!text.trim() && parts[index - 1]?.[1] && parts[index + 1]?.[1]);
      if (out.length && out[out.length - 1][1] === Boolean(flag)) out[out.length - 1][0] += text;
      else out.push([text, Boolean(flag)]);
    });
    return out;
  }
  const paintWords = (element, parts) => {
    element.replaceChildren(...parts.map(([text, changed]) => changed && text.trim() ? tag('mark', '', text) : document.createTextNode(text)));
  };
  define('diff', (node, ctl) => {
    const el = tag('section', 'iui-card iui-diff'), head = tag('div', 'iui-diff-head'), lines = tag('div', 'iui-diff-lines'), scroller = tag('div', 'iui-diff-body iui-scroll-x'), rows = [];
    if (node.p.lang) el.classList.add('is-code');
    const titleBox = tag('div', 'iui-diff-title');
    if (node.p.title !== undefined) titleBox.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    if (node.p.lang) titleBox.append(tag('small', '', node.p.lang));
    head.append(titleBox, copyButton('iui-button is-secondary iui-diff-copy', 'Копировать результат', () => rows.filter(row => row.kind !== 'del').map(row => row.text).join('\n')));
    scroller.append(lines);
    el.append(head, scroller);
    let frame = 0;
    const markWords = () => {
      frame = 0;
      for (let index = 0; index < rows.length;) {
        if (rows[index].kind !== 'del') { index++; continue; }
        const removed = [], added = [];
        while (rows[index]?.kind === 'del') removed.push(rows[index++]);
        while (rows[index]?.kind === 'add') added.push(rows[index++]);
        removed.forEach((row, offset) => {
          const pair = added[offset], parts = pair ? wordDiff(row.text, pair.text) : null;
          if (parts) { paintWords(row.body, parts.left); paintWords(pair.body, parts.right); }
          else { row.body.textContent = row.text; if (pair) pair.body.textContent = pair.text; }
        });
      }
    };
    return {el, add(child) {
      const kind = child.node.c, props = child.node.p, text = ' '.repeat(Math.max(0, Math.min(40, props.indent || 0))) + (props.text || '');
      const row = tag('div', `iui-diff-row is-${kind}`), sign = tag('span', 'iui-diff-sign', kind === 'add' ? '+' : kind === 'del' ? '-' : ''), body = tag('span', 'iui-diff-text', text);
      sign.setAttribute('aria-hidden', 'true');
      if (kind !== 'same') row.setAttribute('aria-label', `${kind === 'add' ? 'Добавлено' : 'Удалено'}: ${text}`);
      row.append(sign, body);
      lines.append(row);
      rows.push({kind, text, body});
      child.el = row;
      if (!frame) frame = requestAnimationFrame(markWords);
    }};
  });
  define('same del add', () => ({el: null}));

  const TEL_RE = /^\+?[\d ()-]{2,24}$/, MAIL_RE = /^[^\s@<>"'`:/]{1,64}@[^\s@<>"'`:/]{1,190}\.[^\s@<>"'`:/.]{2,24}$/;
  define('contact', (node, ctl) => {
    const props = node.p, el = tag('section', 'iui-card iui-contact'), head = tag('div', 'iui-contact-head'), titleBox = tag('div', 'iui-contact-title'), rows = tag('div', 'iui-contact-rows');
    titleBox.append(bindText(tag('h4', 'iui-card-title'), props.name, ctl.rt));
    if (props.role !== undefined) titleBox.append(bindText(tag('span', 'iui-contact-role'), props.role, ctl.rt));
    head.append(titleBox);
    if (props.image) head.append(picture(ctl, node.id, props.image, props.name, 'iui-contact-photo', {preview: Boolean(props.site)}));
    el.append(head, rows);
    const line = (kindIcon, content, href = '') => {
      const row = tag(href ? 'a' : 'div', 'iui-contact-row');
      if (href) row.href = href;
      row.append(icon(kindIcon), content);
      rows.append(row);
      return row;
    };
    const phone = TEL_RE.test(props.phone || '') ? props.phone : '', mail = MAIL_RE.test(props.email || '') ? props.email : '';
    const call = phone ? `tel:${phone.replace(/[^\d+]/g, '')}` : '';
    if (phone) line('smartphone', tag('span', '', phone), call);
    if (mail) line('mail', tag('span', '', mail), `mailto:${mail}`);
    if (props.site && /^https:\/\//.test(props.site)) {
      let host = props.site;
      try { host = new URL(props.site).hostname.replace(/^www\./, ''); } catch {}
      openLink(line('globe', tag('span', '', host), props.site), props.site);
    }
    if (props.address !== undefined) line('target', bindText(tag('span'), props.address, ctl.rt));
    if (props.hours !== undefined) line('clock', bindText(tag('span'), props.hours, ctl.rt));
    if (props.note !== undefined) el.append(bindText(tag('p', 'iui-note'), props.note, ctl.rt));
    const actions = tag('div', 'iui-contact-actions');
    if (call) { const button = tag('a', 'iui-button is-primary iui-contact-call'); button.href = call; button.append(icon('smartphone'), tag('span', '', 'Позвонить')); actions.append(button); }
    else if (mail) { const button = tag('a', 'iui-button is-primary iui-contact-call'); button.href = `mailto:${mail}`; button.append(icon('mail'), tag('span', '', 'Написать')); actions.append(button); }
    if (props.address !== undefined) actions.append(copyButton('iui-button is-secondary iui-contact-copy', 'Копировать адрес', () => textOf(props.address, ctl.rt.values)));
    if (actions.children.length) el.append(actions);
    return {el};
  });

  const CELL_WORD = {success: 'Хорошо', green: 'Хорошо', teal: 'Хорошо', warning: 'Средне', orange: 'Средне', yellow: 'Средне', danger: 'Плохо', red: 'Плохо'};
  define('strip', (node, ctl) => {
    const el = tag('section', 'iui-strip'), head = tag('div', 'iui-strip-head'), track = tag('div', 'iui-strip-track iui-scroll-x'), detail = tag('p', 'iui-strip-detail');
    if (node.p.title !== undefined) head.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    if (node.p.unit !== undefined) head.append(bindText(tag('small'), node.p.unit, ctl.rt));
    if (head.children.length) el.append(head);
    detail.hidden = true;
    el.append(track, detail);
    const name = internal(ctl, `_cell${node.id}`, -1), cells = [];
    const layout = () => {
      const count = cells.length;
      // 12 месяцев читаются двумя рядами, дни подряд удобнее листать
      track.dataset.layout = count <= 6 || count === 12 ? 'grid' : 'scroll';
      track.style.setProperty('--iui-cols', String(count === 12 ? 6 : Math.max(1, count)));
    };
    const draw = values => {
      const active = Math.trunc(toNumber(values[name])), cell = cells[active];
      cells.forEach((item, index) => {
        item.el.classList.toggle('is-on', index === active);
        item.el.setAttribute('aria-pressed', String(index === active));
      });
      detail.hidden = !cell;
      if (!cell) return;
      const props = cell.props;
      detail.textContent = [textOf(props.label, values), [textOf(props.value ?? '', values), textOf(props.sub ?? '', values)].filter(Boolean).join(', '), CELL_WORD[props.tone] || ''].filter(Boolean).join(' - ');
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const props = child.node.p, index = cells.length, cell = tag('button', 'iui-cell');
      cell.type = 'button';
      if (props.tone) cell.dataset.tone = props.tone;
      cell.append(bindText(tag('span', 'iui-cell-label'), props.label, ctl.rt));
      if (props.icon) cell.append(tag('span', 'iui-cell-icon', props.icon));
      if (props.value !== undefined) cell.append(bindText(tag('b', 'iui-cell-value'), props.value, ctl.rt));
      if (props.sub !== undefined) cell.append(bindText(tag('small', 'iui-cell-sub'), props.sub, ctl.rt));
      if (props.level !== undefined) {
        const level = tag('span', 'iui-cell-level'), fill = tag('i');
        fill.style.height = `${Math.max(0, Math.min(1, props.level)) * 100}%`;
        level.append(fill);
        cell.append(level);
      }
      cell.onclick = () => { ctl.rt.set(name, toNumber(ctl.rt.values[name]) === index ? -1 : index); haptic(); };
      track.append(cell);
      cells.push({el: cell, props});
      child.el = cell;
      layout(); draw(ctl.rt.values);
    }};
  });
  define('cell', () => ({el: null}));

  const niceQty = value => {
    const amount = value >= 100 ? Math.round(value / 5) * 5 : value >= 10 ? Math.round(value) : value >= 1 ? Math.round(value * 4) / 4 : Number(value.toPrecision(2));
    return formatValue(amount);
  };
  define('recipe', (node, ctl) => {
    const props = node.p, el = tag('section', 'iui-card iui-recipe');
    if (props.image) el.append(picture(ctl, node.id, props.image, props.title, 'iui-recipe-photo', {preview: Boolean(props.url)}));
    const head = tag('div', 'iui-recipe-head');
    head.append(bindText(tag('h4', 'iui-card-title'), props.title, ctl.rt));
    if (props.time) { const time = tag('span', 'iui-recipe-time'); time.append(icon('clock'), tag('span', '', duration(props.time))); head.append(time); }
    el.append(head);
    const macros = [['kcal', 'ккал'], ['protein', 'белки'], ['fat', 'жиры'], ['carb', 'углеводы']].filter(([key]) => props[key] !== undefined);
    if (macros.length) {
      const box = tag('div', 'iui-recipe-macros');
      for (const [key, label] of macros) {
        const item = tag('div'), value = tag('b');
        ctl.rt.watch(values => { value.textContent = formatValue(Math.round(toNumber(valueOf(props[key], values)))); });
        item.append(value, tag('small', '', label));
        box.append(item);
      }
      el.append(box, tag('p', 'iui-note', 'На порцию, примерно.'));
    }
    const base = props.servings > 0 ? props.servings : 0, servings = base ? internal(ctl, `_servings${node.id}`, base) : '';
    const scale = () => base ? Math.max(1, toNumber(ctl.rt.values[servings])) / base : 1;
    if (base) {
      const line = tag('div', 'iui-stepper-line iui-recipe-servings'), minus = tag('button', 'iui-round', '−'), plus = tag('button', 'iui-round', '+'), center = tag('div', 'iui-stepper-value'), value = tag('strong'), unit = tag('span');
      const ceiling = Math.max(24, base * 4);
      minus.type = plus.type = 'button';
      minus.setAttribute('aria-label', 'Меньше порций'); plus.setAttribute('aria-label', 'Больше порций');
      center.append(value, unit);
      line.append(minus, center, plus);
      el.append(line);
      const change = direction => { ctl.rt.set(servings, Math.max(1, Math.min(ceiling, toNumber(ctl.rt.values[servings]) + direction))); haptic(); };
      minus.onclick = () => change(-1); plus.onclick = () => change(1);
      ctl.rt.watch(values => {
        const current = toNumber(values[servings]);
        value.textContent = formatValue(current);
        unit.textContent = formatValue(current, 'plural:порция,порции,порций');
        minus.disabled = current <= 1; plus.disabled = current >= ceiling;
      });
    }
    const ingTitle = tag('div', 'iui-field-label', 'Что нужно'), list = tag('div', 'iui-check-list iui-ings'), stepsTitle = tag('div', 'iui-field-label', 'Как готовить'), steps = tag('ol', 'iui-cooks');
    ingTitle.hidden = true; stepsTitle.hidden = true;
    const ings = [], doneVar = internal(ctl, `_ings${node.id}`, []);
    const amountOf = (entry, values) => {
      const qty = valueOf(entry.props.qty, values);
      const unit = entry.props.unit !== undefined ? textOf(entry.props.unit, values) : '';
      if (qty === undefined || qty === null || qty === '') return unit;
      const text = typeof qty === 'number' ? niceQty(qty * scale()) : String(qty);
      return unit ? `${text} ${unit}` : text;
    };
    const copy = copyButton('iui-button is-secondary iui-recipe-copy', 'Скопировать список', () => ings.map(entry => {
      const amount = amountOf(entry, ctl.rt.values);
      return `${textOf(entry.props.name, ctl.rt.values)}${amount ? `: ${amount}` : ''}`;
    }).join('\n'));
    copy.hidden = true;
    el.append(ingTitle, list, copy, stepsTitle, steps);
    const draw = values => {
      const done = listOf(values[doneVar]);
      ings.forEach((entry, index) => {
        const text = amountOf(entry, values);
        if (entry.amount.textContent !== text) entry.amount.textContent = text;
        const on = done.includes(index);
        entry.input.checked = on;
        entry.el.classList.toggle('is-done', on);
      });
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const child_ = child.node.p;
      if (child.node.c === 'ing') {
        const row = tag('label', 'iui-check iui-ing'), input = tag('input'), text = tag('span', 'iui-check-text'), amount = tag('b', 'iui-ing-amount'), index = ings.length;
        input.type = 'checkbox';
        text.append(bindText(tag('span'), child_.name, ctl.rt));
        if (child_.note !== undefined) text.append(bindText(tag('small'), child_.note, ctl.rt));
        row.append(input, tag('i', 'iui-check-box'), text, amount);
        input.onchange = () => {
          const done = new Set(listOf(ctl.rt.values[doneVar]));
          if (input.checked) done.add(index); else done.delete(index);
          ctl.rt.set(doneVar, [...done].sort((a, b) => a - b)); haptic();
        };
        list.append(row);
        ings.push({el: row, props: child_, input, amount});
        ingTitle.hidden = false; copy.hidden = false;
        child.el = row;
        draw(ctl.rt.values);
      } else {
        const row = tag('li', 'iui-cook'), mark = tag('span', 'iui-stage-mark iui-cook-mark', String(steps.children.length + 1)), body = tag('div', 'iui-cook-body');
        body.append(bindText(tag('p'), child_.text, ctl.rt));
        if (child_.timer > 0) {
          const chip = tag('button', 'iui-cook-timer'), label = tag('span');
          chip.type = 'button';
          chip.append(icon('clock'), label);
          const paint = info => {
            const text = info.kind === 'done' ? 'Готово' : clockText(info.left);
            if (label.textContent !== text) label.textContent = text;
            chip.classList.toggle('is-running', info.run);
            chip.classList.toggle('is-done', info.kind === 'done');
            chip.setAttribute('aria-label', info.run ? `Пауза, осталось ${text}` : info.kind === 'done' ? 'Таймер закончился, запустить снова' : `Запустить таймер на ${text}`);
          };
          const clock = clockEngine(ctl, `_cook${child.node.id}`, timerPlan(ctl, child_.timer), {sound: true, paint});
          chip.onclick = () => { clock.toggle(); haptic(); };
          body.append(chip);
        }
        row.append(mark, body);
        steps.append(row);
        stepsTitle.hidden = false;
        child.el = row;
      }
    }};
  });
  define('ing cook', () => ({el: null}));

  define('quad', (node, ctl) => {
    const el = tag('section', 'iui-quad');
    if (node.p.title !== undefined) el.append(bindText(tag('h4', 'iui-card-title'), node.p.title, ctl.rt));
    if (node.p.x !== undefined || node.p.y !== undefined) {
      const axes = tag('div', 'iui-quad-axes');
      if (node.p.x !== undefined) axes.append(bindText(tag('span'), node.p.x, ctl.rt));
      if (node.p.y !== undefined) axes.append(bindText(tag('span'), node.p.y, ctl.rt));
      el.append(axes);
    }
    const grid = tag('div', 'iui-quad-grid');
    el.append(grid);
    return {el, add(child) {
      child.place(grid.children.length);
      grid.append(child.el);
    }};
  });
  define('box', (node, ctl) => {
    const el = tag('section', 'iui-box'), head = tag('div', 'iui-box-head'), mini = tag('span', 'iui-box-mini'), title = tag('div', 'iui-box-title'), body = tag('div', 'iui-box-body');
    if (node.p.tone) el.dataset.tone = node.p.tone;
    mini.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 4; index++) mini.append(tag('i'));
    title.append(bindText(tag('b'), node.p.name, ctl.rt));
    if (node.p.hint !== undefined) title.append(bindText(tag('small'), node.p.hint, ctl.rt));
    head.append(mini, title);
    el.append(head, body);
    return {el, slot: body, place(index) { mini.children[index]?.classList.add('is-on'); }};
  });

  const SCORE_RE = /^\s*(\d{1,3})\s*[:\-–]\s*(\d{1,3})(?:\s*(.*))?$/;
  define('match', (node, ctl) => {
    const props = node.p, el = tag('article', 'iui-match'), teams = tag('div', 'iui-match-teams'), meta = tag('div', 'iui-match-meta');
    const parts = [ruDate(props.date)];
    if (props.status !== undefined) { const status = textOf(props.status, ctl.rt.values); parts.push(parts[0] ? status.toLowerCase() : status); }
    meta.textContent = parts.filter(Boolean).join(', ');
    meta.hidden = !meta.textContent;
    const score = SCORE_RE.exec(props.score || '');
    const team = (name, own, other) => {
      const row = tag('div', 'iui-match-team');
      if (score && Number(own) > Number(other)) row.classList.add('is-winner');
      row.append(bindText(tag('span'), name, ctl.rt), tag('b', '', score ? own : ''));
      return row;
    };
    teams.append(team(props.home, score?.[1], score?.[2]), team(props.away, score?.[2], score?.[1]));
    el.append(meta, teams);
    if (score?.[3]) el.append(tag('small', 'iui-match-extra', score[3]));
    else if (!score && props.score) el.append(tag('small', 'iui-match-extra', props.score));
    const league = props.league !== undefined ? textOf(props.league, ctl.rt.values) : '';
    // соседние матчи одной лиги идут одной группой, поэтому место в ответе выбирает сам компонент
    const join = target => {
      let group = target.lastElementChild;
      if (!group?.classList?.contains('iui-matches') || group.dataset.league !== league) {
        group = tag('section', 'iui-matches iui-node');
        group.dataset.league = league;
        if (league) group.append(tag('div', 'iui-eyebrow iui-matches-league', league));
        group.append(tag('div', 'iui-matches-list'), tag('small', 'iui-matches-asof'));
        target.append(group);
      }
      group.querySelector('.iui-matches-list').append(el);
      const foot = group.querySelector('.iui-matches-asof'), stored = group.dataset.asof;
      // в группе показываем самую старую дату: устаревший результат не должен выглядеть свежим
      if (!stored || String(props.asof) < stored) { group.dataset.asof = props.asof; foot.textContent = `Данные на ${ruDate(props.asof)}`; }
    };
    return {el, join};
  });
  define('place slot labels series plot mark option check bar stage', () => ({el: null}));

  function fieldShell(ctl, label) {
    const el = tag('div', 'iui-field');
    if (label !== undefined) el.append(bindText(tag('label', 'iui-field-label'), label, ctl.rt));
    return el;
  }
  define('slider', (node, ctl) => {
    const {var: name, range, step, label, unit, format} = node.p;
    const el = tag('div', 'iui-slider'), head = tag('div', 'iui-slider-head');
    const title = label !== undefined ? bindText(tag('span'), label, ctl.rt) : tag('span', '', name);
    const shown = tag('b');
    head.append(title, shown);
    const input = tag('input', 'iui-range');
    input.type = 'range'; input.min = String(range[0]); input.max = String(range[1]);
    input.step = String(step || (range[1] - range[0] <= 1 ? (range[1] - range[0]) / 100 : 1));
    input.setAttribute('aria-label', textOf(label, ctl.rt.values) || name);
    const ticks = tag('div', 'iui-ticks');
    const unitStep = step || 1;
    const mid = range[1] - range[0] > 1 ? Math.round((range[0] + range[1]) / 2 / unitStep) * unitStep : (range[0] + range[1]) / 2;
    for (const tick of [range[0], mid, range[1]]) ticks.append(tag('span', '', formatValue(tick, format || '')));
    el.append(head, input, ticks);
    ctl.rt.watch(values => {
      const value = toNumber(values[name]);
      if (toNumber(input.value) !== value) input.value = String(value);
      input.style.setProperty('--iui-p', `${(value - range[0]) / (range[1] - range[0]) * 100}%`);
      const text = formatValue(value, format || '') + (unit ? ` ${textOf(unit, values)}` : '');
      if (shown.textContent !== text) shown.textContent = text;
    });
    input.addEventListener('input', () => { ctl.dragging(true); ctl.rt.set(name, toNumber(input.value)); });
    input.addEventListener('change', () => { ctl.dragging(false); haptic(); });
    return {el};
  });
  define('stepper', (node, ctl) => {
    const {var: name, range, step = 1, label, unit} = node.p;
    const el = tag('div', 'iui-stepper');
    if (label !== undefined) el.append(bindText(tag('div', 'iui-eyebrow'), label, ctl.rt));
    const line = tag('div', 'iui-stepper-line');
    const minus = tag('button', 'iui-round', '−'), plus = tag('button', 'iui-round', '+');
    minus.type = plus.type = 'button';
    minus.setAttribute('aria-label', 'Меньше'); plus.setAttribute('aria-label', 'Больше');
    const center = tag('div', 'iui-stepper-value'), value = tag('strong');
    center.append(value);
    if (unit !== undefined) center.append(bindText(tag('span'), unit, ctl.rt));
    line.append(minus, center, plus);
    el.append(line);
    const change = direction => {
      const next = Math.max(range[0], Math.min(range[1], toNumber(ctl.rt.values[name]) + direction * step));
      ctl.rt.set(name, Math.round(next * 1e6) / 1e6); haptic();
    };
    minus.onclick = () => change(-1);
    plus.onclick = () => change(1);
    ctl.rt.watch(values => {
      const current = toNumber(values[name]);
      value.textContent = formatValue(current);
      minus.disabled = current <= range[0];
      plus.disabled = current >= range[1];
    });
    return {el};
  });
  define('segmented', (node, ctl) => {
    const {var: name, options, label} = node.p;
    const el = tag('div', 'iui-field'), bar = chipBar(ctl);
    if (label !== undefined) el.append(bindText(tag('div', 'iui-field-label'), label, ctl.rt));
    el.append(bar);
    const buttons = options.map(option => {
      const text = textOf(option, ctl.rt.values);
      const button = bindText(tag('button', 'iui-chip'), option, ctl.rt);
      button.type = 'button';
      button.onclick = () => { ctl.rt.set(name, text); haptic(); };
      bar.append(button);
      return [button, text];
    });
    ctl.rt.watch(values => {
      for (const [button, text] of buttons) {
        const on = String(values[name]) === text;
        button.classList.toggle('is-on', on);
        button.setAttribute('aria-pressed', String(on));
      }
    });
    return {el};
  });
  define('toggle', (node, ctl) => {
    const el = tag('label', 'iui-toggle');
    const input = tag('input'); input.type = 'checkbox';
    el.append(bindText(tag('span'), node.p.label, ctl.rt), input, tag('i', 'iui-toggle-track'));
    input.onchange = () => { ctl.rt.set(node.p.var, input.checked); haptic(); };
    ctl.rt.watch(values => { input.checked = Boolean(values[node.p.var]); });
    return {el};
  });
  define('select', (node, ctl) => {
    const el = fieldShell(ctl, node.p.label), select = tag('select', 'iui-input');
    for (const option of node.p.options) {
      const text = textOf(option, ctl.rt.values), item = tag('option', '', text);
      item.value = text;
      select.append(item);
    }
    el.append(select);
    select.onchange = () => ctl.rt.set(node.p.var, select.value);
    ctl.rt.watch(values => { if (select.value !== String(values[node.p.var])) select.value = String(values[node.p.var]); });
    return {el};
  });
  define('input', (node, ctl) => {
    const el = fieldShell(ctl, node.p.label), input = tag('input', 'iui-input');
    const kind = node.p.kind || 'text';
    input.type = kind;
    if (kind === 'number') input.inputMode = 'decimal';
    if (node.p.placeholder) input.placeholder = node.p.placeholder;
    el.append(input);
    input.addEventListener('input', () => ctl.rt.set(node.p.var, kind === 'number' ? toNumber(input.value) : input.value));
    ctl.rt.watch(values => {
      if (document.activeElement === input) return;
      input.value = String(values[node.p.var] ?? '');
    });
    return {el};
  });
  define('checklist', (node, ctl) => {
    const el = tag('div', 'iui-checklist'), head = tag('div', 'iui-check-progress'), list = tag('div', 'iui-check-list');
    const name = node.p.var || `_check${node.id}`;
    if (!ctl.rt.declared.has(name)) ctl.rt.declare(name, []);
    const headText = tag('span'), headTrack = tag('div', 'iui-bar-track'), headFill = tag('i');
    headTrack.append(headFill); head.append(headText, headTrack);
    el.append(head, list);
    const inputs = [];
    const draw = values => {
      const done = Array.isArray(values[name]) ? values[name] : [];
      inputs.forEach((input, index) => { input.checked = done.includes(index); input.closest('.iui-check').classList.toggle('is-done', input.checked); });
      const count = done.filter(index => index < inputs.length).length;
      headText.textContent = inputs.length ? `Сделано ${count} из ${inputs.length}` : '';
      headFill.style.width = `${inputs.length ? count / inputs.length * 100 : 0}%`;
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const row = tag('label', 'iui-check'), input = tag('input'), index = inputs.length;
      input.type = 'checkbox';
      const text = tag('span', 'iui-check-text');
      text.append(bindText(tag('span'), child.node.p.label, ctl.rt));
      if (child.node.p.hint) text.append(bindText(tag('small'), child.node.p.hint, ctl.rt));
      row.append(input, tag('i', 'iui-check-box'), text);
      input.onchange = () => {
        const done = new Set(Array.isArray(ctl.rt.values[name]) ? ctl.rt.values[name] : []);
        if (input.checked) done.add(index); else done.delete(index);
        ctl.rt.set(name, [...done].sort((a, b) => a - b)); haptic();
      };
      inputs.push(input); list.append(row); draw(ctl.rt.values);
    }};
  });
  define('play', (node, ctl) => {
    const {var: name, range, duration = 5, loop, label} = node.p;
    const el = tag('div', 'iui-play'), button = tag('button', 'iui-round iui-play-button');
    button.type = 'button';
    const input = tag('input', 'iui-range');
    input.type = 'range'; input.min = String(range[0]); input.max = String(range[1]);
    input.step = String((range[1] - range[0]) / 400);
    input.setAttribute('aria-label', textOf(label, ctl.rt.values) || name);
    const wrap = tag('div', 'iui-play-track');
    if (label !== undefined) wrap.append(bindText(tag('span', 'iui-field-label'), label, ctl.rt));
    wrap.append(input);
    el.append(button, wrap);
    let playing = false, last = 0, frame = 0;
    const paint = () => { button.textContent = playing ? '❚❚' : '▶'; button.setAttribute('aria-label', playing ? 'Пауза' : 'Запустить'); button.classList.toggle('is-playing', playing); };
    const tick = now => {
      if (!playing) return;
      if (!el.isConnected) { playing = false; paint(); return; }
      const delta = (now - last) / 1000; last = now;
      let next = toNumber(ctl.rt.values[name]) + delta / duration * (range[1] - range[0]);
      if (next >= range[1]) {
        if (loop) next = range[0];
        else { next = range[1]; playing = false; paint(); }
      }
      ctl.dragging(true);
      ctl.rt.set(name, next, {silent: true});
      if (playing) frame = requestAnimationFrame(tick); else ctl.dragging(false);
    };
    button.onclick = () => {
      playing = !playing; paint();
      if (playing) {
        if (toNumber(ctl.rt.values[name]) >= range[1]) ctl.rt.set(name, range[0], {silent: true});
        last = performance.now();
        frame = requestAnimationFrame(tick);
      } else { cancelAnimationFrame(frame); ctl.dragging(false); }
    };
    input.addEventListener('input', () => { playing = false; paint(); cancelAnimationFrame(frame); ctl.dragging(true); ctl.rt.set(name, toNumber(input.value)); });
    input.addEventListener('change', () => ctl.dragging(false));
    ctl.rt.watch(values => {
      const value = toNumber(values[name]);
      input.value = String(value);
      input.style.setProperty('--iui-p', `${(value - range[0]) / (range[1] - range[0]) * 100}%`);
    });
    paint();
    return {el};
  });
  // модель ставит эмодзи по смыслу (в начале кнопки, в звене цепочки, в заголовке), а мы рисуем вместо него иконку из пака:
  // название иконки ей знать не нужно, эмодзи она выбирает точно. Эмодзи шрифта не центрируется в кружке и выглядит
  // чужим рядом с линейными иконками, поэтому сам он в интерфейсе не показывается. Ключи без U+FE0F и оттенков кожи
  const EMOJI_ICONS = {
    search: '🔍 🔎 🧐', 'shopping-bag': '🛒 🛍 🏷 🏪', 'credit-card': '💳', wallet: '👛', banknote: '💵 💶 💷 💴 💸 🤑',
    'badge-percent': '💰 💲', 'trending-up': '📈', 'trending-down': '📉', 'chart-no-axes-column-increasing': '📊', scale: '⚖ 🆚',
    play: '▶ ⏯', film: '🎬 🎞 🍿 🎥', tv: '📺', globe: '🌍 🌎 🌏 🗺 🧭 🌐', 'map-pin': '📍 📌', plane: '✈ 🛫 🛬',
    'train-front': '🚆 🚄 🚅 🚇 🚉 🚋', car: '🚗 🚕 🚙 🏎 🚘', bike: '🚲 🚴', truck: '🚚 🚛', package: '📦', box: '🗃',
    'building-2': '🏙 🏢 🏬 🏗', house: '🏠 🏡 🏘', landmark: '🏛 🏦 🗽 🕌 ⛪ 🏰 🏯 🗼', factory: '🏭',
    mountain: '⛰ 🏔 🗻 🏕', waves: '🌊 🏖 🏝', 'tree-pine': '🌲 🌳 🌴 🏞', sprout: '🌱 🌾', leaf: '🌿 🍃 🍀',
    sun: '☀ 🌞 🌤 ⛅ 🔆', moon: '🌙 🌛 🌜 🌚 🌝 🌃', snowflake: '❄ ☃ ⛄ 🧊', cloud: '☁ 🌧 🌦 ⛈ 🌩 🌨', wind: '💨 🌬 🌪',
    flame: '🔥 🌶', droplet: '💧 💦 🚰 🩸', thermometer: '🌡 🤒', atom: '⚛', 'flask-conical': '🧪 🔬 ⚗', cpu: '🤖 💾 🖲',
    gauge: '⏲', clock: '⏰ ⏱ 🕒 🕐 ⌚ 🕰', hourglass: '⌛ ⏳', 'calendar-days': '📅 🗓 📆',
    utensils: '🍳 🍽 🥘 🍲 🥞 🍝 🍜 🍛 🍕 🍔 🌮 🥪 🍷 🍺 🥂', salad: '🥗 🥬 🥦 🥕 🍅', apple: '🍎 🍏 🍐 🍊 🍋 🍌 🍇 🍓 🍒 🥝',
    fish: '🐟 🐠 🍣 🦐 🐡', coffee: '☕ 🍵 🧋', lightbulb: '💡', brain: '🧠 🤔 ❓ ❔ 🤓', 'book-open': '📚 📖 📘 📗 📙 📕 📓',
    newspaper: '📰 🗞', 'graduation-cap': '🎓 🏫', 'square-pen': '✏ 📝 ✍ 🖊 🖋', heart: '❤ 💙 💚 💛 🧡 💜 🖤 🤍 💖 💗 😍 🥰',
    stethoscope: '🩺 🏥', pill: '💊 💉 🩹', dumbbell: '🏋 💪 🤸 🏃 🧘 ⛹ 🏊', 'music-2': '🎵 🎶 🎼 🎸 🎹', headphones: '🎧',
    mic: '🎤 🎙', camera: '📷 📸 📹', image: '🖼', palette: '🎨', laptop: '💻', monitor: '🖥', smartphone: '📱 📲 ☎ 📞',
    settings: '⚙', cog: '🔩', wrench: '🔧 🛠', hammer: '🔨 ⚒ 🪛', rocket: '🚀', zap: '⚡', 'battery-full': '🔋 🪫', plug: '🔌',
    target: '🎯', trophy: '🏆 🥇', medal: '🏅 🥈 🥉 🎖', star: '⭐ 🌟 ✨ 💫', gift: '🎁 🎉 🎊 🎈 🥳', ticket: '🎫 🎟',
    'gamepad-2': '🎮 🕹 👾 🎲 ♟', bell: '🔔 📢 📣', mail: '📩 ✉ 📧 📨 📬', 'messages-square': '💬 🗣', 'users-round': '👥 👪 🫂',
    user: '👤 🙋 🧑 👨 👩', baby: '👶 🧒 🍼', dog: '🐶 🐕 🐾 🐱 🐈', briefcase: '💼', file: '📄 📎 📋 📃 📑', folder: '📁 📂',
    download: '⬇ 📥', share: '📤', 'external-link': '🔗', plus: '➕', 'refresh-cw': '🔄 🔁', recycle: '♻',
    check: '✅ ☑ ✔ 👌', 'thumbs-up': '👍', 'thumbs-down': '👎', smile: '😊 🙂 😀 😃 😄 😁 😉', 'circle-alert': '❗ ❕ ‼',
    'triangle-alert': '⚠ 🚨', info: 'ℹ', 'circle-x': '❌ ✖', ban: '🚫 ⛔', lock: '🔒 🔐', key: '🔑 🗝', 'shield-check': '🛡',
    flag: '🚩 🏁', 'code-xml': '👨‍💻 🧑‍💻 ⌨', presentation: '📽', database: '🗄', puzzle: '🧩', crown: '👑', bed: '🛏 😴 💤',
    'hand-heart': '🤝 🙏',
  };
  const ICON_BY_EMOJI = new Map(Object.entries(EMOJI_ICONS).flatMap(([name, list]) => list.split(' ').map(emoji => [emoji, name])));
  const EMOJI = '\\p{Extended_Pictographic}(?:\\uFE0F|\\u200D\\p{Extended_Pictographic}|\\p{Emoji_Modifier})*';
  const LEAD_EMOJI = new RegExp(`^\\s*(${EMOJI})\\s*`, 'u');
  const ONLY_EMOJI = new RegExp(`^\\s*(${EMOJI})\\s*$`, 'u');
  // имя иконки пака для эмодзи или '' для незнакомого
  function emojiIcon(emoji) {
    return ICON_BY_EMOJI.get(String(emoji || '').replace(/[\uFE0F\u{1F3FB}-\u{1F3FF}]/gu, '')) || '';
  }
  function leadEmoji(label) {
    const match = typeof label === 'string' ? label.match(LEAD_EMOJI) : null;
    if (!match) return {label, icon: ''};
    return {label: label.slice(match[0].length), icon: emojiIcon(match[1]) || 'follow'};
  }
  function packIcon(name, className = '') {
    const mark = tag('i', ('iui-ic ' + className).trim());
    mark.setAttribute('aria-hidden', 'true');
    mark.style.setProperty('--icon', name === 'follow' ? 'var(--iui-ic-follow)' : `var(--ic-${name})`);
    return mark;
  }
  define('button', (node, ctl) => {
    const {send, copy, set, url, style} = node.p;
    const kind = style || (send !== undefined ? 'chip' : 'secondary');
    const el = tag(url ? 'a' : 'button', `iui-button is-${kind}`);
    const lead = leadEmoji(node.p.label);
    // продолжение всегда с иконкой: без эмодзи - стрелка, у остальных кнопок иконка только по эмодзи
    const iconName = lead.icon || (kind === 'chip' ? 'follow' : '');
    const text = iconName ? tag('span') : el;
    if (iconName) el.append(packIcon(iconName, 'iui-lead-ic'), text);
    bindText(text, lead.label, ctl.rt);
    if (url) { el.href = url; el.target = '_blank'; el.rel = 'noopener noreferrer'; return {el, inline: true}; }
    el.type = 'button';
    el.onclick = async () => {
      haptic();
      if (set) ctl.rt.apply(set);
      if (copy !== undefined) {
        try {
          await navigator.clipboard.writeText(textOf(copy, ctl.rt.values));
          const previous = text.textContent;
          text.textContent = 'Скопировано'; text._iuiText = null;
          setTimeout(() => { text.textContent = previous; }, 1400);
        } catch { window.DokiUIHost?.notify?.('Не получилось скопировать'); }
      }
      if (send !== undefined) window.DokiUIHost?.send?.(textOf(send, ctl.rt.values));
    };
    return {el, inline: true};
  });
  define('quiz', (node, ctl) => {
    const el = tag('section', 'iui-quiz');
    el.append(bindText(tag('h4', 'iui-h'), node.p.question, ctl.rt));
    const list = tag('div', 'iui-quiz-list'), why = tag('p', 'iui-quiz-why');
    why.hidden = true;
    el.append(list, why);
    const name = `_quiz${node.id}`;
    if (!ctl.rt.declared.has(name)) ctl.rt.declare(name, -1);
    const options = [];
    const draw = values => {
      const chosen = toNumber(values[name]);
      options.forEach((option, index) => {
        const answered = chosen >= 0;
        option.button.disabled = answered;
        option.button.classList.toggle('is-correct', answered && Boolean(option.props.correct));
        option.button.classList.toggle('is-wrong', answered && index === chosen && !option.props.correct);
      });
      const choice = options[chosen];
      why.hidden = !choice;
      if (choice) {
        const correct = Boolean(choice.props.correct);
        const fallback = options.find(item => item.props.correct);
        setRich(why, `${correct ? '**Верно.** ' : '**Не совсем.** '}${textOf(choice.props.why || fallback?.props.why || '', values)}`);
        why.dataset.tone = correct ? 'success' : 'warning';
      }
    };
    ctl.rt.watch(draw);
    return {el, add(child) {
      const button = bindText(tag('button', 'iui-quiz-option'), child.node.p.label, ctl.rt), index = options.length;
      button.type = 'button';
      button.onclick = () => { ctl.rt.set(name, index); haptic(); };
      options.push({button, props: child.node.p});
      list.append(button); draw(ctl.rt.values);
    }};
  });
  define('steps', (node, ctl) => {
    const el = tag('section', 'iui-steps'), dots = tag('div', 'iui-step-dots'), panels = tag('div', 'iui-step-panels'), nav = tag('div', 'iui-step-nav');
    const back = tag('button', 'iui-button is-secondary', 'Назад'), next = tag('button', 'iui-button is-primary', 'Дальше');
    back.type = next.type = 'button';
    nav.append(back, next);
    el.append(dots, panels, nav);
    const name = `_step${node.id}`;
    if (!ctl.rt.declared.has(name)) ctl.rt.declare(name, 0);
    const list = [];
    const draw = values => {
      const count = list.length, active = Math.max(0, Math.min(count - 1, Math.trunc(toNumber(values[name]))));
      list.forEach((panel, index) => {
        const on = index === active;
        if (on && panel.hidden && ctl.ready && !reducedMotion() && panel.animate) panel.animate([{opacity: 0, transform: 'translateX(8px)'}, {opacity: 1, transform: 'none'}], {duration: 240, easing: 'cubic-bezier(.22,1,.36,1)'});
        panel.hidden = !on;
      });
      [...dots.children].forEach((dot, index) => { dot.classList.toggle('is-on', index <= active); });
      back.disabled = active <= 0;
      next.hidden = active >= count - 1;
      nav.hidden = count < 2;
    };
    back.onclick = () => { ctl.rt.set(name, Math.max(0, toNumber(ctl.rt.values[name]) - 1)); haptic(); };
    next.onclick = () => { ctl.rt.set(name, Math.min(list.length - 1, toNumber(ctl.rt.values[name]) + 1)); haptic(); };
    ctl.rt.watch(draw);
    return {el, add(child) {
      list.push(child.el); panels.append(child.el); dots.append(tag('i'));
      child.el.hidden = true; draw(ctl.rt.values);
    }};
  });
  define('step', (node, ctl) => {
    const el = tag('div', 'iui-step iui-stack');
    el.append(bindText(tag('h4', 'iui-h'), node.p.title, ctl.rt));
    return {el, slot: el};
  });
  define('flash', (node, ctl) => {
    const el = tag('button', 'iui-flash');
    el.type = 'button';
    const front = bindText(tag('span', 'iui-flash-face'), node.p.front, ctl.rt), back = bindText(tag('span', 'iui-flash-face iui-flash-back'), node.p.back, ctl.rt);
    el.append(front, back);
    const name = `_flash${node.id}`;
    if (!ctl.rt.declared.has(name)) ctl.rt.declare(name, false);
    el.onclick = () => { ctl.rt.set(name, !ctl.rt.values[name]); haptic(); };
    ctl.rt.watch(values => el.classList.toggle('is-flipped', Boolean(values[name])));
    return {el};
  });

  // график: цвета идут по фиксированному порядку, метки и подписи всегда цветом текста
  const niceTicks = (low, high, count = 4) => {
    if (low === high) { low -= 1; high += 1; }
    const raw = (high - low) / count, power = Math.pow(10, Math.floor(Math.log10(raw))), scaled = raw / power;
    const step = (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * power;
    const start = Math.floor(low / step) * step, end = Math.ceil(high / step) * step, out = [];
    for (let tick = start; tick <= end + step / 2; tick += step) out.push(Math.round(tick / step) * step);
    return out;
  };
  const compact = (value, format) => {
    if (format && format !== 'int') {
      if (Math.abs(value) >= 10000 && /^[₽$€£₸₴¥]$/.test(format)) return formatValue(value / 1000, '') + ' тыс.';
      return formatValue(value, format);
    }
    return Math.abs(value) >= 10000 ? formatValue(value / 1000, '') + ' тыс.' : formatValue(Math.round(value * 100) / 100);
  };
  define('chart', (node, ctl) => {
    const el = tag('figure', 'iui-chart');
    if (node.p.title) el.append(bindText(tag('figcaption', 'iui-chart-title'), node.p.title, ctl.rt));
    const legend = tag('div', 'iui-legend'), canvas = tag('div', 'iui-chart-canvas'), tip = tag('div', 'iui-tip');
    tip.hidden = true;
    canvas.append(tip);
    const svg = svgTag('svg', {role: 'img'});
    canvas.prepend(svg);
    el.append(legend, canvas);
    const tableToggle = tag('button', 'iui-chart-toggle', 'Показать таблицей');
    tableToggle.type = 'button';
    const tableBox = tag('div', 'iui-table-wrap iui-scroll-x'); tableBox.hidden = true;
    el.append(tableBox, tableToggle);
    tableToggle.onclick = () => { tableBox.hidden = !tableBox.hidden; tableToggle.textContent = tableBox.hidden ? 'Показать таблицей' : 'Скрыть таблицу'; };
    const series = [], marks = [];
    let labels = null, width = 0;
    const height = Math.max(140, Math.min(520, node.p.height || (node.p.kind === 'radar' ? 300 : 240)));
    const kind = node.p.kind, format = node.p.format || '', barLike = kind === 'bar' || kind === 'stacked';
    const collect = values => {
      const out = [];
      series.forEach((item, index) => {
        const props = item.p, tone = props.tone || CHART_TONES[index % CHART_TONES.length];
        if (item.c === 'plot') {
          const from = toNumber(valueOf(props.from ?? 0, values)), to = toNumber(valueOf(props.to ?? 10, values)), points = Math.max(8, Math.min(240, props.points || 80));
          const local = Object.create(values), xs = [], ys = [];
          for (let i = 0; i <= points; i++) {
            const x = from + (to - from) * i / points;
            local.x = x;
            xs.push(x); ys.push(toNumber(valueOf(props.expr, local)));
          }
          out.push({name: textOf(props.name ?? '', values), tone, xs, ys, numeric: true});
        } else {
          out.push({name: textOf(props.name, values), tone, ys: (props.data || []).map(value => toNumber(valueOf(value, values)))});
        }
      });
      return out;
    };
    const paintLegend = (data, values) => {
      const named = data.filter(item => item.name);
      legend.hidden = named.length < 2 && kind !== 'donut';
      const sig = named.map(item => item.name + item.tone).join('|');
      if (legend.dataset.sig === sig) return;
      legend.dataset.sig = sig;
      legend.replaceChildren(...named.map(item => {
        const entry = tag('span', 'iui-legend-item'), dot = tag('i');
        dot.style.background = toneVar(item.tone);
        entry.append(dot, tag('span', '', item.name));
        return entry;
      }));
    };
    const paintTable = (data, axis) => {
      const table = tag('table', 'iui-table'), head = tag('tr');
      head.append(tag('th', '', node.p.xlabel ? textOf(node.p.xlabel, ctl.rt.values) : ''));
      for (const item of data) head.append(tag('th', '', item.name || 'Значение'));
      const thead = tag('thead'), body = tag('tbody');
      thead.append(head);
      const size = Math.min(40, axis.length);
      const stride = Math.max(1, Math.ceil(axis.length / size));
      for (let index = 0; index < axis.length; index += stride) {
        const row = tag('tr');
        row.append(tag('td', '', String(axis[index])));
        for (const item of data) row.append(tag('td', '', formatValue(Math.round((item.ys[index] ?? 0) * 100) / 100, format)));
        body.append(row);
      }
      table.append(thead, body);
      tableBox.replaceChildren(table);
    };
    const draw = () => {
      const values = ctl.rt.values;
      width = canvas.clientWidth || el.clientWidth || 480;
      svg.replaceChildren();
      const data = collect(values);
      paintLegend(data, values);
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      svg.style.height = `${height}px`;
      tableToggle.hidden = !data.length;
      if (!data.length) return;
      if (kind === 'donut') { drawDonut(data, values); return; }
      if (kind === 'radar') { drawRadar(data, values); return; }
      if (kind === 'heatmap') { drawHeatmap(data, values); return; }
      const padding = {left: 44, right: 14, top: 12, bottom: 26};
      const plotW = Math.max(20, width - padding.left - padding.right), plotH = height - padding.top - padding.bottom;
      // у стопки ось считается по суммам, а не по отдельным сегментам
      const allY = kind === 'stacked'
        ? (data[0]?.ys || []).map((_, index) => data.reduce((sum, item) => sum + Math.max(0, item.ys[index] || 0), 0))
        : data.flatMap(item => item.ys).filter(Number.isFinite);
      if (!allY.length) return;
      const ticks = niceTicks(barLike ? Math.min(0, ...allY) : Math.min(...allY), Math.max(...allY));
      const low = ticks[0], high = ticks[ticks.length - 1];
      const y = value => padding.top + plotH * (1 - (value - low) / ((high - low) || 1));
      for (const tick of ticks) {
        svg.append(svgTag('line', {x1: padding.left, x2: width - padding.right, y1: y(tick), y2: y(tick), class: 'iui-grid'}));
        const text = svgTag('text', {x: padding.left - 8, y: y(tick) + 4, 'text-anchor': 'end', class: 'iui-axis'});
        text.textContent = compact(tick, format);
        svg.append(text);
      }
      const numeric = data[0].numeric;
      const count = Math.max(...data.map(item => item.ys.length));
      const names = labels ? labels.map(item => textOf(item, values)) : Array.from({length: count}, (_, index) => String(index + 1));
      const axisValues = numeric ? data[0].xs.map(value => Math.round(value * 100) / 100) : names;
      paintTable(data, axisValues);
      const minX = numeric ? data[0].xs[0] : 0, maxX = numeric ? data[0].xs[data[0].xs.length - 1] : count - 1;
      const xLine = position => padding.left + plotW * (maxX === minX ? .5 : (position - minX) / (maxX - minX));
      const xAt = index => numeric ? xLine(data[0].xs[index]) : barLike ? padding.left + plotW * (index + .5) / count : xLine(index);
      const every = Math.max(1, Math.ceil(count / Math.max(2, Math.floor(plotW / 62))));
      if (numeric) {
        for (const tick of niceTicks(minX, maxX, Math.max(2, Math.floor(plotW / 90)))) {
          if (tick < minX - 1e-9 || tick > maxX + 1e-9) continue;
          const text = svgTag('text', {x: xLine(tick), y: height - 7, 'text-anchor': 'middle', class: 'iui-axis'});
          text.textContent = formatValue(tick);
          svg.append(text);
        }
      } else {
        names.forEach((name, index) => {
          if (index % every) return;
          const text = svgTag('text', {x: xAt(index), y: height - 7, 'text-anchor': barLike ? 'middle' : index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle', class: 'iui-axis'});
          text.textContent = name;
          svg.append(text);
        });
      }
      if (kind === 'stacked') {
        const band = plotW / count, each = Math.min(36, band * .62);
        for (let index = 0; index < count; index++) {
          let floor = 0;
          data.forEach((item, seriesIndex) => {
            const value = Math.max(0, item.ys[index] || 0);
            if (!value) return;
            // 2 px просвета между сегментами вместо обводки
            const top = y(floor + value), bottom = y(floor) - (floor ? 2 : 0);
            svg.append(svgTag('rect', {x: xAt(index) - each / 2, y: top, width: each, height: Math.max(1, bottom - top), rx: seriesIndex === data.length - 1 ? 3 : 1, fill: toneVar(item.tone), class: 'iui-mark'}));
            floor += value;
          });
        }
      } else if (barLike) {
        const band = plotW / count, group = Math.min(band * .72, 24 * data.length + 2 * (data.length - 1)), each = Math.min(24, (group - 2 * (data.length - 1)) / data.length);
        data.forEach((item, seriesIndex) => {
          item.ys.forEach((value, index) => {
            const left = xAt(index) - group / 2 + seriesIndex * (each + 2), top = y(Math.max(0, value)), bottom = y(Math.min(0, value)), radius = Math.min(4, each / 2, bottom - top);
            svg.append(svgTag('path', {d: `M${left} ${bottom}V${top + radius}Q${left} ${top} ${left + radius} ${top}H${left + each - radius}Q${left + each} ${top} ${left + each} ${top + radius}V${bottom}Z`, fill: toneVar(item.tone)}));
          });
        });
        if (data.length === 1 && count <= 8 && band > 42) data[0].ys.forEach((value, index) => {
          const text = svgTag('text', {x: xAt(index), y: y(Math.max(0, value)) - 6, 'text-anchor': 'middle', class: 'iui-value'});
          text.textContent = compact(value, format);
          svg.append(text);
        });
      } else {
        data.forEach(item => {
          const points = item.ys.map((value, index) => `${xAt(index)},${y(value)}`);
          if (kind === 'area') svg.append(svgTag('polygon', {points: `${xAt(0)},${y(Math.max(low, 0))} ${points.join(' ')} ${xAt(item.ys.length - 1)},${y(Math.max(low, 0))}`, fill: toneVar(item.tone), 'fill-opacity': .12}));
          if (kind !== 'scatter') svg.append(svgTag('polyline', {points: points.join(' '), fill: 'none', stroke: toneVar(item.tone), 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round'}));
          if (kind === 'scatter' || (!item.numeric && item.ys.length <= 12)) item.ys.forEach((value, index) => svg.append(svgTag('circle', {cx: xAt(index), cy: y(value), r: 4, fill: toneVar(item.tone), class: 'iui-dot'})));
          // подпись только у конца: цифры на каждой точке никто не читает
          if (kind !== 'scatter' && data.length <= 3 && item.ys.length) {
            const last = item.ys.length - 1;
            svg.append(svgTag('circle', {cx: xAt(last), cy: y(item.ys[last]), r: 4, fill: toneVar(item.tone), class: 'iui-dot'}));
          }
        });
      }
      for (const mark of marks) {
        const markX = toNumber(valueOf(mark.x, values)), markY = toNumber(valueOf(mark.y, values));
        const px = numeric ? xLine(markX) : xAt(markX), py = y(markY);
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        svg.append(svgTag('circle', {cx: px, cy: py, r: 5, fill: 'var(--text)', class: 'iui-dot'}));
        if (mark.label !== undefined) {
          const text = svgTag('text', {x: px, y: py - 10, 'text-anchor': px > width * .75 ? 'end' : px < width * .2 ? 'start' : 'middle', class: 'iui-value'});
          text.textContent = textOf(mark.label, values);
          svg.append(text);
        }
      }
      const cross = svgTag('line', {class: 'iui-cross', y1: padding.top, y2: padding.top + plotH, opacity: 0});
      svg.append(cross);
      canvas.onpointermove = event => {
        const box = canvas.getBoundingClientRect(), px = event.clientX - box.left;
        let best = 0, distance = Infinity;
        for (let index = 0; index < count; index++) {
          const gap = Math.abs(xAt(index) - px);
          if (gap < distance) { distance = gap; best = index; }
        }
        cross.setAttribute('x1', xAt(best)); cross.setAttribute('x2', xAt(best)); cross.setAttribute('opacity', 1);
        tip.replaceChildren(tag('div', 'iui-tip-head', String(axisValues[best] ?? '')));
        for (const item of data) {
          const line = tag('div', 'iui-tip-row'), dot = tag('i');
          dot.style.background = toneVar(item.tone);
          line.append(dot, tag('span', '', item.name || ''), tag('b', '', formatValue(Math.round((item.ys[best] ?? 0) * 100) / 100, format)));
          tip.append(line);
        }
        tip.hidden = false;
        tip.style.left = `${Math.max(4, Math.min(width - tip.offsetWidth - 4, xAt(best) + 10))}px`;
      };
      canvas.onpointerleave = () => { tip.hidden = true; cross.setAttribute('opacity', 0); };
      svg.setAttribute('aria-label', `${textOf(node.p.title ?? '', values)}. ${data.map(item => `${item.name}: ${item.ys.slice(-1)[0] ?? ''}`).join(', ')}`);
    };
    const drawRadar = (data, values) => {
      const names = labels ? labels.map(item => textOf(item, values)) : data[0].ys.map((_, index) => String(index + 1));
      paintTable(data, names);
      const count = names.length;
      if (count < 3) return;
      const cx = width / 2, cy = height / 2, radius = Math.max(40, Math.min(width / 2 - 72, height / 2 - 26));
      const ticks = niceTicks(0, Math.max(...data.flatMap(item => item.ys), 1), 4), ceiling = ticks[ticks.length - 1] || 1;
      const at = (index, part) => {
        const angle = -Math.PI / 2 + index / count * Math.PI * 2;
        return [cx + Math.cos(angle) * radius * part, cy + Math.sin(angle) * radius * part];
      };
      for (const tick of ticks.slice(1)) svg.append(svgTag('polygon', {points: names.map((_, index) => at(index, tick / ceiling).join(',')).join(' '), fill: 'none', class: 'iui-grid'}));
      names.forEach((name, index) => {
        const [x, y] = at(index, 1), [labelX, labelY] = at(index, 1.09);
        svg.append(svgTag('line', {x1: cx, y1: cy, x2: x, y2: y, class: 'iui-grid'}));
        const text = svgTag('text', {x: labelX, y: labelY + 4, 'text-anchor': Math.abs(labelX - cx) < 8 ? 'middle' : labelX > cx ? 'start' : 'end', class: 'iui-axis'});
        text.textContent = name;
        svg.append(text);
      });
      for (const item of data) {
        const points = names.map((_, index) => at(index, Math.max(0, item.ys[index] || 0) / ceiling));
        svg.append(svgTag('polygon', {points: points.map(point => point.join(',')).join(' '), fill: toneVar(item.tone), 'fill-opacity': data.length > 1 ? .12 : .2, stroke: toneVar(item.tone), 'stroke-width': 2, 'stroke-linejoin': 'round'}));
        points.forEach((point, index) => {
          const dot = svgTag('circle', {cx: point[0], cy: point[1], r: 3.5, fill: toneVar(item.tone), class: 'iui-dot'}), hint = svgTag('title');
          hint.textContent = `${item.name ? item.name + ', ' : ''}${names[index]}: ${formatValue(item.ys[index] ?? 0, format)}`;
          dot.append(hint); svg.append(dot);
        });
      }
      canvas.onpointermove = null;
      svg.setAttribute('aria-label', `${textOf(node.p.title ?? '', values)}. ${data.map(item => `${item.name}: ${item.ys.join(', ')}`).join('; ')}`);
    };
    const drawHeatmap = (data, values) => {
      const names = labels ? labels.map(item => textOf(item, values)) : data[0].ys.map((_, index) => String(index + 1));
      paintTable(data, names);
      legend.hidden = true;
      const side = data.some(item => item.name) ? Math.min(width * .32, 110) : 0, top = 24, row = 36, count = Math.max(1, names.length);
      const cell = (width - side) / count, total = top + data.length * row;
      svg.setAttribute('viewBox', `0 0 ${width} ${total}`);
      svg.style.height = `${total}px`;
      const all = data.flatMap(item => item.ys), low = Math.min(...all), span = (Math.max(...all) - low) || 1;
      names.forEach((name, index) => {
        const text = svgTag('text', {x: side + cell * (index + .5), y: 14, 'text-anchor': 'middle', class: 'iui-axis'});
        text.textContent = name;
        svg.append(text);
      });
      data.forEach((item, rowIndex) => {
        const y = top + rowIndex * row;
        if (side) { const text = svgTag('text', {x: 0, y: y + row / 2 + 4, class: 'iui-axis'}); text.textContent = item.name; svg.append(text); }
        item.ys.forEach((value, index) => {
          const part = (value - low) / span, square = svgTag('rect', {x: side + cell * index + 1, y: y + 1, width: Math.max(1, cell - 2), height: row - 2, rx: 6, fill: toneVar(node.p.tone || 'blue'), 'fill-opacity': .1 + part * .85, class: 'iui-mark'});
          const hint = svgTag('title');
          hint.textContent = `${item.name ? item.name + ', ' : ''}${names[index]}: ${formatValue(value, format)}`;
          square.append(hint); svg.append(square);
          if (cell >= 34) {
            const text = svgTag('text', {x: side + cell * (index + .5), y: y + row / 2 + 4, 'text-anchor': 'middle', class: 'iui-heat-value'});
            text.textContent = compact(value, format);
            if (part > .55) text.classList.add('is-strong');
            svg.append(text);
          }
        });
      });
      canvas.onpointermove = null;
      svg.setAttribute('aria-label', `${textOf(node.p.title ?? '', values)}. ${data.map(item => `${item.name}: ${item.ys.join(', ')}`).join('; ')}`);
    };
    const drawDonut = (data, values) => {
      const size = Math.min(width, height), cx = width / 2, cy = height / 2, radius = size / 2 - 14, thick = Math.max(16, radius * .28);
      const names = labels ? labels.map(item => textOf(item, values)) : [];
      const list = data.length === 1 && names.length
        ? data[0].ys.map((value, index) => ({name: names[index] || String(index + 1), value, tone: CHART_TONES[index % CHART_TONES.length]}))
        : data.map(item => ({name: item.name, value: item.ys[0] || 0, tone: item.tone}));
      paintLegend(list, values);
      const total = list.reduce((sum, item) => sum + Math.max(0, item.value), 0) || 1;
      let angle = -Math.PI / 2;
      const gap = list.length > 1 ? 2 / radius : 0;
      for (const item of list) {
        const sweep = Math.max(0, item.value) / total * Math.PI * 2;
        if (sweep > gap) {
          const start = angle + gap / 2, end = angle + sweep - gap / 2, large = end - start > Math.PI ? 1 : 0;
          const path = sweep >= Math.PI * 2 - .001
            ? `M${cx} ${cy - radius}A${radius} ${radius} 0 1 1 ${cx - .01} ${cy - radius}`
            : `M${cx + radius * Math.cos(start)} ${cy + radius * Math.sin(start)}A${radius} ${radius} 0 ${large} 1 ${cx + radius * Math.cos(end)} ${cy + radius * Math.sin(end)}`;
          const arc = svgTag('path', {d: path, fill: 'none', stroke: toneVar(item.tone), 'stroke-width': thick});
          const hint = svgTag('title'); hint.textContent = `${item.name}: ${formatValue(item.value, format)}`;
          arc.append(hint);
          svg.append(arc);
        }
        angle += sweep;
      }
      const sum = svgTag('text', {x: cx, y: cy + 7, 'text-anchor': 'middle', class: 'iui-donut-total'});
      // доли и так дают 100: число в центре нужно, только когда это настоящая сумма
      sum.textContent = !format && Math.abs(total - 100) < .5 ? '' : compact(total, format);
      svg.append(sum);
      paintTable([{name: 'Значение', ys: list.map(item => item.value)}], list.map(item => item.name));
      canvas.onpointermove = null;
      svg.setAttribute('aria-label', list.map(item => `${item.name}: ${formatValue(item.value, format)}`).join(', '));
    };
    let frame = 0;
    const later = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); };
    ctl.rt.watch(later);
    let drawnWidth = 0;
    // перерисовка меняет высоту холста: следим только за шириной, иначе наблюдатель будит сам себя
    const resized = () => { if (canvas.clientWidth !== drawnWidth) { drawnWidth = canvas.clientWidth; later(); } };
    ctl.onAttach(() => { later(); if (window.ResizeObserver) new ResizeObserver(resized).observe(canvas); });
    return {el, add(child) {
      if (child.node.c === 'labels') labels = child.node.p.items;
      else if (child.node.c === 'mark') marks.push(child.node.p);
      else series.push(child.node);
      later();
    }};
  });

  // сцена: координаты и подписи могут зависеть от значений, цвета только из темы
  const COLOR = value => value === 'none' ? 'none' : value === 'text' ? 'var(--text)' : value === 'surface' ? 'var(--bg)' : value === 'line' ? 'var(--line)' : value === 'muted' ? 'var(--muted)' : toneVar(value);
  function shapeStyle(ctl, element, props, scope, defaults = {}) {
    const stroke = props.stroke || defaults.stroke, fill = props.fill || defaults.fill;
    if (stroke) element.style.stroke = COLOR(stroke);
    if (fill) element.style.fill = COLOR(fill);
    if (props.dash) element.setAttribute('stroke-dasharray', String(props.dash));
    const dynamic = [props.width, props.opacity, props.if, props.round];
    const paint = values => {
      if (props.width !== undefined) element.setAttribute('stroke-width', String(toNumber(valueOf(props.width, values))));
      if (props.opacity !== undefined) element.style.opacity = String(toNumber(valueOf(props.opacity, values)));
      if (props.if !== undefined) element.style.display = valueOf(props.if, values) ? '' : 'none';
    };
    if (dynamic.some(item => item !== undefined)) ctl.rt.watch(paint, scope);
    if (props.tap) {
      element.classList.add('iui-tappable');
      element.setAttribute('role', 'button'); element.setAttribute('tabindex', '0');
      const run = event => { event.stopPropagation(); ctl.rt.apply(props.tap, scope); haptic(); };
      element.addEventListener('click', run);
      element.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); run(event); } });
    }
    if (props.hint !== undefined) {
      const title = svgTag('title');
      rtText(ctl, title, props.hint, scope);
      element.append(title);
    }
  }
  function rtText(ctl, element, source, scope) {
    if (isDynamic(source)) ctl.rt.watch(values => { const text = textOf(source, values); if (element.textContent !== text) element.textContent = text; }, scope);
    else element.textContent = String(source);
  }
  function makeShape(ctl, node, scope) {
    const props = node.p;
    const numbers = values => (props.at || []).map(item => toNumber(valueOf(item, values)));
    let element;
    switch (node.c) {
      case 'rect':
        element = svgTag('rect');
        ctl.rt.watch(values => {
          const [x, y, w, h] = numbers(values);
          element.setAttribute('x', x); element.setAttribute('y', y); element.setAttribute('width', Math.max(0, w)); element.setAttribute('height', Math.max(0, h));
          if (props.round !== undefined) element.setAttribute('rx', toNumber(valueOf(props.round, values)));
        }, scope);
        shapeStyle(ctl, element, props, scope, {fill: 'muted'});
        break;
      case 'circle':
        element = svgTag('circle');
        ctl.rt.watch(values => { const [x, y, r] = numbers(values); element.setAttribute('cx', x); element.setAttribute('cy', y); element.setAttribute('r', Math.max(0, r)); }, scope);
        shapeStyle(ctl, element, props, scope, {fill: 'accent'});
        break;
      case 'ellipse':
        element = svgTag('ellipse');
        ctl.rt.watch(values => { const [x, y, rx, ry] = numbers(values); element.setAttribute('cx', x); element.setAttribute('cy', y); element.setAttribute('rx', Math.max(0, rx)); element.setAttribute('ry', Math.max(0, ry)); }, scope);
        shapeStyle(ctl, element, props, scope, {fill: 'accent'});
        break;
      case 'line':
        element = svgTag('line');
        ctl.rt.watch(values => { const [x1, y1, x2, y2] = numbers(values); element.setAttribute('x1', x1); element.setAttribute('y1', y1); element.setAttribute('x2', x2); element.setAttribute('y2', y2); }, scope);
        if (props.width === undefined) element.setAttribute('stroke-width', 2);
        element.setAttribute('stroke-linecap', 'round');
        shapeStyle(ctl, element, props, scope, {stroke: 'text'});
        break;
      case 'arrow': {
        // наконечник считаем сами: context-stroke для маркеров есть не во всех движках
        element = svgTag('g');
        const shaft = svgTag('line', {'stroke-linecap': 'round'}), tip = svgTag('polygon');
        const color = COLOR(props.stroke || 'text');
        shaft.style.stroke = color; tip.style.fill = color;
        element.append(shaft, tip);
        ctl.rt.watch(values => {
          const [x1, y1, x2, y2] = numbers(values);
          const thick = props.width === undefined ? 2 : toNumber(valueOf(props.width, values));
          const angle = Math.atan2(y2 - y1, x2 - x1), size = 4 + thick * 2.5;
          shaft.setAttribute('x1', x1); shaft.setAttribute('y1', y1);
          shaft.setAttribute('x2', x2 - Math.cos(angle) * size * .7); shaft.setAttribute('y2', y2 - Math.sin(angle) * size * .7);
          shaft.setAttribute('stroke-width', thick);
          tip.setAttribute('points', `${x2},${y2} ${x2 - size * Math.cos(angle - .45)},${y2 - size * Math.sin(angle - .45)} ${x2 - size * Math.cos(angle + .45)},${y2 - size * Math.sin(angle + .45)}`);
        }, scope);
        shapeStyle(ctl, element, {...props, stroke: undefined, width: undefined}, scope);
        break;
      }
      case 'poly':
        element = svgTag('polygon');
        ctl.rt.watch(values => {
          const points = props.points.map(item => toNumber(valueOf(item, values)));
          let text = '';
          for (let i = 0; i + 1 < points.length; i += 2) text += `${points[i]},${points[i + 1]} `;
          element.setAttribute('points', text);
        }, scope);
        shapeStyle(ctl, element, props, scope, {fill: 'accent'});
        break;
      case 'path':
        element = svgTag('path');
        ctl.rt.watch(values => {
          element.setAttribute('d', props.d.map(item => typeof item === 'string' ? item : toNumber(valueOf(item, values))).join(' '));
        }, scope);
        if (props.width === undefined) element.setAttribute('stroke-width', 2);
        element.setAttribute('stroke-linecap', 'round'); element.setAttribute('stroke-linejoin', 'round');
        shapeStyle(ctl, element, props, scope, {stroke: 'text', fill: 'none'});
        break;
      case 'label':
        element = svgTag('text', {class: 'iui-scene-label'});
        ctl.rt.watch(values => {
          const [x, y] = numbers(values);
          element.setAttribute('x', x); element.setAttribute('y', y);
          if (props.size !== undefined) element.style.fontSize = `${toNumber(valueOf(props.size, values))}px`;
        }, scope);
        if (props.anchor) element.setAttribute('text-anchor', props.anchor);
        if (props.weight) element.style.fontWeight = String(props.weight);
        rtText(ctl, element, props.text, scope);
        shapeStyle(ctl, element, props, scope, {fill: 'text'});
        break;
      case 'group':
        element = svgTag('g', {class: 'iui-scene-group'});
        ctl.rt.watch(values => {
          const dx = toNumber(valueOf(props.dx ?? 0, values)), dy = toNumber(valueOf(props.dy ?? 0, values));
          const angle = toNumber(valueOf(props.rotate ?? 0, values)), size = props.scale === undefined ? 1 : toNumber(valueOf(props.scale, values));
          const cx = toNumber(valueOf(props.cx ?? 0, values)), cy = toNumber(valueOf(props.cy ?? 0, values));
          element.setAttribute('transform', `translate(${dx} ${dy}) rotate(${angle} ${cx} ${cy}) translate(${cx} ${cy}) scale(${size}) translate(${-cx} ${-cy})`);
        }, scope);
        shapeStyle(ctl, element, props, scope);
        break;
      default:
        return null;
    }
    return element;
  }
  define('scene', (node, ctl) => {
    const el = tag('figure', 'iui-scene');
    const svg = svgTag('svg', {viewBox: `0 0 ${node.p.w} ${node.p.h}`, role: 'img', preserveAspectRatio: 'xMidYMid meet'});
    if (node.p.alt) svg.setAttribute('aria-label', node.p.alt);
    if (node.p.height) el.style.setProperty('--iui-scene-h', `${Math.min(720, node.p.height)}px`);
    el.append(svg);
    return {el, instances: [{element: svg, scope: ctl.rt.values}]};
  });
  define('rect circle ellipse line arrow poly path label group repeat', () => ({el: null, shape: true}));

  define('tool', (node, ctl) => {
    const el = tag('section', 'iui-tool');
    const head = tag('div', 'iui-tool-head');
    head.append(tag('span', 'iui-tool-title', node.p.title || 'Инструмент'));
    const expand = tag('button', 'iui-tool-expand', 'Развернуть');
    expand.type = 'button';
    head.append(expand);
    const stage = tag('div', 'iui-tool-stage');
    stage.style.height = `${node.p.height || 480}px`;
    const skeleton = tag('div', 'iui-tool-skeleton', 'Собираю инструмент');
    stage.append(skeleton);
    el.append(head, stage);
    let frame = null;
    expand.onclick = () => {
      const on = el.classList.toggle('is-full');
      expand.textContent = on ? 'Свернуть' : 'Развернуть';
      document.documentElement.classList.toggle('iui-tool-open', on);
    };
    const run = html => {
      if (!html || frame) return;
      frame = tag('iframe', 'iui-tool-frame');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('title', node.p.title || 'Инструмент');
      frame.setAttribute('allow', '');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.loading = 'eager';
      frame.src = `${appBasePath}ui-sandbox`;
      const listener = event => {
        if (!frame.isConnected && ctl.attached) { window.removeEventListener('message', listener); return; }
        if (event.source !== frame.contentWindow || !event.data || typeof event.data !== 'object') return;
        if (event.data.type === 'dokky-ready') {
          const styles = getComputedStyle(document.documentElement);
          frame.contentWindow.postMessage({
            type: 'dokky-tool', html, saved: ctl.rt.values[`_tool${node.id}`] || null,
            theme: {dark: document.documentElement.dataset.theme !== 'light', bg: styles.getPropertyValue('--bg').trim(), text: styles.getPropertyValue('--text').trim(), muted: styles.getPropertyValue('--muted').trim(), line: styles.getPropertyValue('--line').trim(), accent: styles.getPropertyValue('--accent').trim(), panel: styles.getPropertyValue('--panel').trim()},
          }, '*');
          skeleton.remove();
        } else if (event.data.type === 'dokky-height' && !el.classList.contains('is-full')) {
          const height = Number(event.data.height);
          if (Number.isFinite(height) && height > 60) stage.style.height = `${Math.min(1200, Math.ceil(height))}px`;
        } else if (event.data.type === 'dokky-save') {
          try {
            if (JSON.stringify(event.data.value).length <= 4000) ctl.rt.set(`_tool${node.id}`, event.data.value);
          } catch {}
        }
      };
      window.addEventListener('message', listener);
      stage.append(frame);
    };
    ctl.tools.set(node.id, run);
    if (node.p.html) run(node.p.html);
    return {el};
  });

  class Controller {
    constructor({block = null, authorize = null, saved = null, live = false} = {}) {
      this.root = tag('div', 'iui iui-stack');
      this.authorize = authorize;
      this.live = live;
      this.ready = !live;
      // блок родился в потоке: место под него раскрывается плавно, а не толкает текст рывком
      this.fresh = live;
      this.cascade = 0;
      this.key = block?.key || '';
      this.nodes = new Map();
      this.images = new Map();
      this.geos = new Map();
      this.tools = new Map();
      this.seq = 0;
      this.attachHooks = [];
      this.attached = false;
      this.shapes = 0;
      this.dragTimer = 0;
      this.saveTimer = 0;
      this.rt = new Runtime(block?.state || {}, block?.lets || [], saved, () => this.queueSave());
      if (block) this.mountTree(block.nodes || [], null);
      this.observe();
    }
    observe() {
      // виджет появляется в DOM позже, чем собран: графикам и картам нужен настоящий размер.
      // под скелетоном блок не в DOM: размер у него появится при показе, его и ждём
      const check = () => { if (this.veiled) return; if (this.root.isConnected) this.markAttached(); else requestAnimationFrame(check); };
      requestAnimationFrame(check);
    }
    // блок слоя оформления: пока его выбирают или пока его не видно, на месте скелетон, а сам блок собирается в стороне
    wait(still = false) {
      this.veiled = true;
      this.deferred = [];
      this.veil = tag('div', 'iui-skeleton');
      this.veil.setAttribute('aria-hidden', 'true');
      if (still) this.veil.classList.add('is-still');
      for (const width of ['38%', '92%', '74%']) { const bar = tag('span'); bar.style.width = width; this.veil.append(bar); }
    }
    mountPoint() { return this.veiled ? this.veil : this.root; }
    // без анимации: повтор потока при входе в чат, «меньше движения» в системе
    unveil() {
      if (!this.veiled) return;
      this.veiled = false;
      this.deferred = [];
      if (this.veil.isConnected) { this.veil.replaceWith(this.root); this.markAttached(); }
      else this.observe();
    }
    // блок готов раньше, чем для него нашлось место, и место уже на экране: скелетон не нужен
    skipVeil() {
      this.veiled = false;
      this.pending = this.deferred;
      this.deferred = [];
    }
    playDeferred(queued = this.pending) {
      this.pending = null;
      if (!queued?.length) return false;
      this.live = true;
      this.cascade = 0;
      for (const [element, top] of queued) this.enter(element, top);
      this.live = false;
      return true;
    }
    // скелетон гаснет, место плавно подстраивается под блок, блок собирается сверху вниз
    reveal() {
      const veil = this.veil;
      if (!this.veiled || !veil.isConnected || reducedMotion() || !veil.animate) { this.unveil(); return Promise.resolve(); }
      const fade = veil.animate([{opacity: 1}, {opacity: 0}], {duration: 180, easing: 'ease-out', fill: 'forwards'});
      return fade.finished.catch(() => {}).then(() => {
        if (!this.veiled) return null;
        const host = veil.parentNode, from = host?.offsetHeight || 0, queued = this.deferred;
        this.veiled = false;
        this.deferred = [];
        veil.replaceWith(this.root);
        this.markAttached();
        if (host?.animate) morph(host, from, host.offsetHeight);
        // блок собран без анимации узлов (подключились посреди потока): проявляется целиком
        if (!this.playDeferred(queued) && this.root.animate) this.root.animate([{opacity: 0, transform: 'translateY(8px)'}, {opacity: 1, transform: 'none'}],
          {duration: 420, easing: 'cubic-bezier(.22,1,.36,1)'});
        return new Promise(resolve => setTimeout(resolve, 140));
      });
    }
    markAttached() {
      if (this.attached) return;
      this.attached = true;
      for (const hook of this.attachHooks) hook();
    }
    onAttach(hook) {
      if (this.attached) hook();
      else this.attachHooks.push(hook);
    }
    dragging(on) {
      clearTimeout(this.dragTimer);
      if (on) { this.root.classList.add('is-dragging'); this.dragTimer = setTimeout(() => this.root.classList.remove('is-dragging'), 180); }
      else this.root.classList.remove('is-dragging');
    }
    mountTree(nodes, parent) {
      for (const node of nodes) {
        this.mountNode(node, parent);
        if (node.k?.length) this.mountTree(node.k, node.id);
      }
    }
    mountNode(node, parentId) {
      const factory = COMPONENTS[node.c];
      if (!factory || this.nodes.has(node.id)) return;
      const parent = parentId === null || parentId === undefined ? null : this.nodes.get(parentId);
      if ((parentId !== null && parentId !== undefined) && !parent) return;
      const made = factory(node, this);
      const entry = {...made, node, parent};
      entry.owner = parent;
      this.nodes.set(node.id, entry);
      if (made.shape) { if (parent?.instances) this.mountShape(entry, parent); return; }
      if (parent?.add) { parent.add(entry); this.enter(entry.el); return; }
      if (!entry.el) return;
      const target = parent?.slot || this.root;
      if (made.join) made.join(target);
      else if (made.inline) {
        // кнопки подряд идут в одну строку
        let row = target.lastElementChild;
        if (!row?.classList?.contains('iui-actions')) { row = tag('div', 'iui-actions'); target.append(row); }
        row.append(entry.el);
      } else target.append(entry.el);
      parent?.after?.(entry);
      entry.el.classList.add('iui-node');
      this.enter(entry.el, !parent);
    }
    // каждый контейнер помнит свои копии: repeat размножает всё, что лежит внутри, на любой глубине
    mountShape(entry, parent) {
      const node = entry.node;
      entry.instances = [];
      for (const host of parent.instances) {
        if (node.c === 'repeat') {
          const [low, high] = node.p.range, step = Math.max(node.p.step || 1, (high - low) / 256);
          for (let value = low; value <= high + 1e-9; value += step) {
            const scope = Object.create(host.scope);
            scope[node.p.var] = value;
            entry.instances.push({element: host.element, scope});
          }
          continue;
        }
        if (this.shapes >= MAX_SHAPES) return;
        this.shapes++;
        const element = makeShape(this, node, host.scope);
        if (!element) continue;
        host.element.append(element);
        entry.instances.push({element, scope: host.scope});
      }
    }
    // появление сверху вниз: сначала фон блока, следом его заголовок, потом содержимое по очереди.
    // узлы из потока приходят то по одному, то пачкой: очередь растягивает пачку и не тормозит одиночные
    enter(element, top = false) {
      // под скелетоном появление откладывается до показа: тогда его видно
      if (this.veiled) { if (this.live) this.deferred.push([element, top]); return; }
      if (!this.live || !element?.animate || reducedMotion()) return;
      const now = performance.now(), start = Math.max(now, this.cascade), delay = start - now;
      const ease = 'cubic-bezier(.22,1,.36,1)';
      if (top) {
        // фон без размытия: размытие большой площади дорого и мылит рамку
        element.animate([{opacity: 0, transform: 'translateY(10px) scale(.985)'}, {opacity: 1, transform: 'none'}],
          {duration: 480, delay, easing: ease, fill: 'backwards'});
        for (const title of element.querySelectorAll(':scope > .iui-card-title, :scope > .iui-parts-title, :scope > .iui-shelf-head, :scope > .iui-strip-head, :scope > h4')) {
          title.animate([{opacity: 0, filter: 'blur(3px)', transform: 'translateY(6px)'}, {opacity: 1, filter: 'blur(0)', transform: 'none'}],
            {duration: 420, delay: delay + 110, easing: ease, fill: 'backwards'});
        }
        this.cascade = start + 190;
        return;
      }
      element.animate([{opacity: 0, filter: 'blur(4px)', transform: 'translateY(8px)'}, {opacity: 1, filter: 'blur(0)', transform: 'none'}],
        {duration: 420, delay, easing: ease, fill: 'backwards'});
      // длинная пачка не должна растягиваться на секунды
      this.cascade = start + (delay > 600 ? 24 : 70);
    }
    apply(op) {
      if (op.op === 'state') { if (!this.rt.declared.has(op.name)) { this.rt.declare(op.name, op.value); this.rt.schedule(); } return; }
      if (op.op === 'let') { this.rt.addLet(op.name, op.expr); return; }
      if (op.op === 'node') this.mountNode(op.node, op.parent);
    }
    end(event) {
      this.ready = true;
      this.live = false;
      if (event?.key) this.key = event.key;
      if (event?.html) for (const run of this.tools.values()) run(event.html);
      this.rt.flush();
    }
    setImage(nodeId, src, credit, logo) { this.images.get(nodeId)?.(src, credit, logo); }
    setGeo(nodeId, geo) { this.geos.get(nodeId)?.(geo); }
    finish(block) {
      this.key = block.key;
      this.ready = true;
      this.live = false;
      // готовые блоки не ждут прокрутки, чтобы проиграть старое появление
      this.fresh = false; this.pending = null;
      if (this.veiled) { reveals.observer?.unobserve(this.veil); this.unveil(); }
      const visit = nodes => {
        for (const node of nodes || []) {
          const image = node.p?.image;
          if (image) this.images.get(node.id)?.(image.src || '', image.credit, image.logo);
          if (node.c === 'tool' && node.p?.html) this.tools.get(node.id)?.(node.p.html);
          visit(node.k);
        }
      };
      visit(block.nodes);
      this.rt.flush();
    }
    queueSave() {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        const message = this.root.closest('[data-message-id]');
        const id = Number(message?.dataset.messageId);
        if (id > 0 && this.key) window.DokiUIHost?.saveState?.(id, this.key, this.rt.snapshot());
      }, 650);
    }
  }

  // поток ответа: контроллеры живут на элементе сообщения и переживают перерисовки markdown вокруг себя
  const MARKER = /\[\[doki:block:(\d+)\]\]/g;
  const PARTIAL_MARKER = /\[\[[a-z:]*\d*\]?$/;
  const hostToken = index => `IUIHOSTBLOCK${index}X`;
  const HOST_TOKEN = /^IUIHOSTBLOCK(\w+)X$/;
  const controllers = target => target._iui || (target._iui = new Map());
  // replay - события уже прошедшего потока (вход в чат во время ответа): ничего не анимируем повторно
  function streamEvent(target, event, authorize, replay = false) {
    if (event.type === 'reset') { target._iui = new Map(); return true; }
    if (!String(event.type).startsWith('ui_')) return false;
    const map = controllers(target), id = String(event.block);
    if (event.type === 'ui_wait') {
      if (!map.has(id)) {
        const ctl = new Controller({authorize, live: !reducedMotion() && !replay});
        ctl.wait(replay);
        map.set(id, ctl);
      }
      return true;
    }
    if (event.type === 'ui_begin') {
      if (!map.has(id)) map.set(id, new Controller({authorize, live: !reducedMotion() && !replay}));
      return true;
    }
    const ctl = map.get(id);
    if (!ctl) return true;
    if (event.type === 'ui_op') ctl.apply(event);
    else if (event.type === 'ui_end') {
      ctl.end(event);
      if (ctl.veiled) {
        if (replay || reducedMotion()) ctl.unveil();
        else if (ctl.inView) reveals.add(ctl);
      }
    } else if (event.type === 'ui_drop') {
      // пока место схлопывается, метка в тексте должна держать его в разметке
      ctl.dropped = true;
      dropVeil(ctl, replay, () => { if (map.get(id) === ctl) map.delete(id); });
    }
    // только координаты точки: фото от модели трогать нельзя
    else if (event.type === 'ui_image') { if (event.src || !event.geo) ctl.setImage(event.node, event.src, event.credit, event.logo); if (event.geo) ctl.setGeo(event.node, event.geo); }
    return true;
  }
  // метка становится абзацем-заглушкой: markdown не должен знать про интерфейс
  function prepareMarkdown(target, source) {
    const map = target._iui;
    return String(source || '').replace(PARTIAL_MARKER, '').replace(MARKER, (_, index) => map?.has(index) ? `\n\n${hostToken(index)}\n\n` : '');
  }
  function placeHosts(draft) {
    for (const paragraph of draft.querySelectorAll('p')) {
      const match = paragraph.textContent.trim().match(HOST_TOKEN);
      if (!match) continue;
      const host = tag('div', 'iui-host');
      host.dataset.iuiBlock = match[1];
      paragraph.replaceWith(host);
    }
  }
  function attach(target) {
    const map = target._iui;
    if (!map) return;
    for (const host of target.querySelectorAll('.iui-host:empty')) {
      const ctl = map.get(host.dataset.iuiBlock);
      if (!ctl) continue;
      // готовый блок, место которого уже видно: сразу собирается на глазах, скелетон не мелькает
      if (ctl.veiled && ctl.ready && ctl.fresh && onScreen(host)) ctl.skipVeil();
      host.append(ctl.mountPoint());
      if (!ctl.veiled) ctl.markAttached();
      if (ctl.fresh) { ctl.fresh = false; grow(host); }
      ctl.playDeferred();
      if (ctl.veiled) reveals.watch(ctl);
    }
  }
  const viewport = () => window.visualViewport?.height || innerHeight;
  const inView = element => {
    const rect = element.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > 24 && rect.top < viewport() - 24;
  };
  // пустое место под блок: высоты ещё нет, смотрим, попадает ли его начало в экран
  const onScreen = element => {
    const top = element.getBoundingClientRect().top;
    return top > -24 && top < viewport() - 48;
  };
  // плавная смена высоты места под блоком
  function morph(host, from, to) {
    if (reducedMotion() || !host.animate || !from || !to || Math.abs(from - to) < 2) return;
    host.style.overflow = 'clip';
    const motion = host.animate([{height: `${from}px`}, {height: `${to}px`}], {duration: 420, easing: 'cubic-bezier(.22,1,.36,1)'});
    const done = () => { host.style.overflow = ''; };
    motion.finished.then(done, done);
  }
  // скелетоны меняются на блоки, когда их видно, по одному сверху вниз
  const reveals = {
    queue: [], busy: false, observer: null,
    watch(ctl) {
      if (ctl.watched || !window.IntersectionObserver) { if (!window.IntersectionObserver) ctl.inView = true; return; }
      ctl.watched = true;
      this.observer ||= new IntersectionObserver(entries => {
        for (const entry of entries) {
          const owner = entry.target._iuiOwner;
          if (!owner) continue;
          owner.inView = entry.isIntersecting && (entry.intersectionRatio >= .35 || entry.intersectionRect.height >= 72);
          if (owner.inView && owner.ready) this.add(owner);
        }
      }, {threshold: [0, .35, .7]});
      ctl.veil._iuiOwner = ctl;
      this.observer.observe(ctl.veil);
    },
    add(ctl) {
      if (ctl.queued || !ctl.veiled || ctl.dropped) return;
      ctl.queued = true;
      this.queue.push(ctl);
      this.queue.sort((a, b) => a.veil.compareDocumentPosition(b.veil) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
      this.pump();
    },
    pump() {
      if (this.busy) return;
      const ctl = this.queue.shift();
      if (!ctl) return;
      ctl.queued = false;
      if (ctl.dropped || !ctl.veiled) { this.pump(); return; }
      this.busy = true;
      this.observer?.unobserve(ctl.veil);
      ctl.reveal().finally(() => { this.busy = false; this.pump(); });
    },
  };
  // заготовка не получила блока: скелетон схлопывается, а если его не видно - тихо уходит, не сдвигая читаемое
  function dropVeil(ctl, still, done) {
    if (ctl.veil) reveals.observer?.unobserve(ctl.veil);
    ctl.queued = false;
    const host = ctl.veil?.closest('.iui-host');
    if (!host) { done(); return; }
    if (still || reducedMotion() || !host.animate || !inView(host)) { removeKeepingPlace(host); done(); return; }
    const style = getComputedStyle(host);
    host.style.overflow = 'clip';
    const motion = host.animate([{height: `${host.offsetHeight}px`, marginTop: style.marginTop, marginBottom: style.marginBottom, opacity: 1},
      {height: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0}], {duration: 360, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'forwards'});
    const gone = () => { host.remove(); done(); };
    motion.finished.then(gone, gone);
  }
  function removeKeepingPlace(host) {
    // выше экрана: то, что человек читает, остаётся на месте (Safari сам прокрутку не поправит)
    const above = host.getBoundingClientRect().bottom <= 0;
    const anchor = above ? [...host.parentNode.children].find(item => item !== host && item.getBoundingClientRect().top >= 0) : null;
    const before = anchor?.getBoundingClientRect().top;
    host.remove();
    if (!anchor) return;
    const shift = anchor.getBoundingClientRect().top - before;
    if (Math.abs(shift) < 1) return;
    let scroller = anchor.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /(auto|scroll)/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    // мгновенно: у ленты чата плавная прокрутка, а сдвиг должен совпасть с удалением
    (scroller || document.scrollingElement)?.scrollBy?.({top: shift, behavior: 'instant'});
  }
  // место под новый блок раскрывается, текст ниже съезжает плавно
  function grow(host) {
    if (reducedMotion() || !host.animate) return;
    const height = host.offsetHeight;
    if (!height) return;
    const style = getComputedStyle(host);
    host.style.overflow = 'clip';
    const motion = host.animate([{height: '0px', marginTop: '0px', marginBottom: '0px'},
      {height: `${height}px`, marginTop: style.marginTop, marginBottom: style.marginBottom}],
      {duration: 420, easing: 'cubic-bezier(.22,1,.36,1)'});
    const done = () => { host.style.overflow = ''; };
    motion.finished.then(done, done);
  }
  // итоговый блок: живой контроллер остаётся на месте, иначе (история, другое устройство) собираем заново
  function finalHost(target, block, index, authorize) {
    const map = controllers(target);
    let id = null;
    for (const [key, ctl] of map) if (ctl.key === block.key && !ctl.claimed) { id = key; break; }
    if (id === null && map.has(String(index)) && !map.get(String(index)).claimed) id = String(index);
    if (id === null) {
      id = `f${index}`;
      map.set(id, new Controller({block, authorize, saved: block.saved}));
    } else map.get(id).finish(block);
    map.get(id).claimed = true;
    const host = tag('div', 'iui-host');
    host.dataset.iuiBlock = id;
    return host;
  }

  window.DokiUI = {
    create: options => new Controller(options),
    mount: (block, options = {}) => new Controller({...options, block}),
    evaluate, formatValue, streamEvent, prepareMarkdown, placeHosts, attach, finalHost, emojiIcon,
  };
})();
