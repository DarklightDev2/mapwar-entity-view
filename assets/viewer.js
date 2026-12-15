'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const SVG = 'http://www.w3.org/2000/svg';
  let fileData = null;
  let id = null;

  // ---------- small DOM helpers: every value is set as text, never as HTML ----------
  function el(tag, cls, ...kids) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    kids.flat().forEach((k) => {
      if (k === null || k === undefined || k === false) return;
      e.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
    });
    return e;
  }
  function svg(tag, attrs, ...kids) {
    const e = document.createElementNS(SVG, tag);
    Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, String(v)));
    kids.flat().forEach((k) => e.appendChild(k instanceof Node ? k : document.createTextNode(String(k))));
    return e;
  }

  // ---------- formatting ----------
  const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const money = (v) => (isNum(v) ? nf.format(Math.round(v)).replace('-', '−') : '—');
  const signed = (v) => (isNum(v) ? (v > 0 ? '+' : '') + money(v) : '—');
  const pct = (v) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.round(Math.abs(v) * 100) + '%' : '—');
  const mult = (v) => (isNum(v) ? '×' + v.toFixed(2) : '—');
  const text = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));
  const turnSpan = (a, b) => (isNum(a) && isNum(b) ? 'Sessions ' + a + '–' + b : isNum(b) ? 'Until session ' + b : isNum(a) ? 'From session ' + a : 'Ongoing');

  // ---------- tables ----------
  function table(headers, rows, numericCols) {
    const num = new Set(numericCols || []);
    const t = el('table');
    const thead = el('thead', null, el('tr', null, headers.map((h, i) => el('th', num.has(i) ? 'num' : null, h))));
    const tbody = el('tbody', null, rows.map((r) => el('tr', null, r.map((c, i) => el('td', num.has(i) ? 'num' : null, c)))));
    t.append(thead, tbody);
    return el('div', 'table-wrap', t);
  }
  function section(title, ...body) {
    return el('section', 'card', el('h2', null, title), ...body);
  }
  const empty = (msg) => el('p', 'muted', msg);

  // ---------- chart: Funds after each turn and income each turn ----------
  function chart(history) {
    const pts = history.filter((h) => isNum(h.turn));
    if (pts.length < 2) return empty('The chart appears once there are two or more turns on record.');
    const W = 640, H = 240, L = 64, R = 16, T = 16, B = 36;
    const series = [
      { key: 'fundsAfter', name: 'Funds after the session', cls: 'line-a' },
      { key: 'income', name: 'Income that session', cls: 'line-b' },
    ];
    const vals = pts.flatMap((p) => series.map((s) => p[s.key]).filter(isNum));
    let lo = Math.min(0, ...vals), hi = Math.max(...vals, 1);
    const step = niceStep((hi - lo) / 4);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    const x = (i) => L + (i * (W - L - R)) / (pts.length - 1);
    const y = (v) => T + ((hi - v) * (H - T - B)) / (hi - lo || 1);
    const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Funds and income by session', class: 'chart' });
    for (let v = lo; v <= hi + 1e-9; v += step) {
      g.appendChild(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? 'axis' : 'grid' }));
      g.appendChild(svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'tick' }, compact(v)));
    }
    pts.forEach((p, i) => g.appendChild(svg('text', { x: x(i), y: H - 12, 'text-anchor': 'middle', class: 'tick' }, 'S' + p.turn)));
    series.forEach((s) => {
      const coords = pts.map((p, i) => (isNum(p[s.key]) ? [x(i), y(p[s.key])] : null)).filter(Boolean);
      if (coords.length < 2) return;
      g.appendChild(svg('polyline', { points: coords.map((c) => c.join(',')).join(' '), class: s.cls, fill: 'none' }));
      pts.forEach((p, i) => {
        if (!isNum(p[s.key])) return;
        g.appendChild(svg('circle', { cx: x(i), cy: y(p[s.key]), r: 3.5, class: s.cls + ' dot' }, svg('title', {}, `Session ${p.turn} · ${s.name}: ${money(p[s.key])}`)));
      });
    });
    const legend = el('div', 'legend', series.map((s) => el('span', 'key ' + s.cls, s.name)));
    return el('div', null, g, legend);
  }
  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  }
  function compact(v) {
    const a = Math.abs(v);
    const s = a >= 1e6 ? (a / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k' : String(Math.round(a));
    return (v < 0 ? '−' : '') + s.replace('.0', '');
  }

  // ---------- dashboard ----------
  function render(d) {
    const dash = $('dash');
    dash.replaceChildren();
    const e = d.entity || {};
    const s = d.status || {};
    const hist = Array.isArray(d.history) ? d.history : [];
    const last = hist.length ? hist[hist.length - 1] : null;

    const head = el('header', 'dash-head',
      el('div', null,
        el('h1', null, text(e.name)),
        el('p', 'muted', [e.type, e.location, e.status].filter(Boolean).join(' · '))),
      el('div', 'right',
        el('p', 'muted', 'Session ' + text(d.turn) + ' · published ' + text(d.builtAt)),
        (() => { const b = el('button', 'secondary', 'Lock'); b.type = 'button'; b.addEventListener('click', () => location.reload()); return b; })()));

    const tiles = el('div', 'tiles',
      tile('Funds', money(s.funds)),
      tile('Income per year', money(s.incomePerYear)),
      tile('Influence (IP)', text(s.ip)),
      tile('Exposure', text(s.exposure)),
      tile('Debt remaining', money((d.loans || []).reduce((a, l) => a + (isNum(l.remaining) ? l.remaining : 0), 0))));

    const latest = last
      ? section('Last session',
          el('p', 'turn-line',
            el('strong', null, 'Session ' + text(last.turn)),
            isNum(last.years) ? ' (' + last.years + (last.years === 1 ? ' year' : ' years') + ')' : '',
            last.action ? ' · ' + last.action : '',
            last.result ? el('span', 'badge r-' + String(last.result).toLowerCase().replace(/\s+/g, '-'), last.result) : ''),
          last.note ? el('p', null, last.note) : null,
          last.gm ? el('p', 'muted', 'Investigator’s adjustment: ' + last.gm + (last.gmReason ? ' · ' + last.gmReason : '')) : null,
          el('div', 'mini-grid', [
            ['Funds before', money(last.fundsBefore)], ['Income', money(last.income)], ['Costs', money(last.costs)],
            ['Loan payments', money(last.loans)], ['Net', signed(last.net)], ['Funds after', money(last.fundsAfter)],
          ].map(([k, v]) => el('div', 'mini', el('span', 'tile-k', k), el('span', 'mini-v', v)))))
      : null;

    const pools = s.pools || {};
    const assets = d.assets || [];
    const incomeAssets = assets.filter((a) => a.kind !== 'Facility');
    const facilities = assets.filter((a) => a.kind === 'Facility');
    const income = section('Income',
      el('p', 'muted', 'Yearly amounts. Each session pays them once for every in-game year the session covers, after the income rolls.'),
      table(['Pool', 'Per year'], Object.keys(pools).filter((k) => isNum(pools[k]) && pools[k] !== 0).map((k) => [k, money(pools[k])]), [1]),
      incomeAssets.length
        ? (incomeAssets.some((a) => isNum(a.yearsLeft))
          ? table(['Asset', 'Category', 'Region', 'Base', 'Modifier', 'Income now', 'Years left', 'Sale value'],
              incomeAssets.map((a) => [text(a.name), text(a.category), text(a.region), money(a.base), mult(a.multiplier), money(a.income), isNum(a.yearsLeft) ? String(a.yearsLeft) : '—', money(a.saleValue)]),
              [3, 4, 5, 6, 7])
          : table(['Asset', 'Category', 'Region', 'Base', 'Modifier', 'Income now', 'Sale value'],
              incomeAssets.map((a) => [text(a.name), text(a.category), text(a.region), money(a.base), mult(a.multiplier), money(a.income), money(a.saleValue)]),
              [3, 4, 5, 6]))
        : empty('No income assets yet.'),
      facilities.length ? el('h3', null, 'Facilities') : null,
      facilities.length ? table(['Facility', 'Region'], facilities.map((a) => [text(a.name), text(a.region)])) : null);

    const mods = d.modifiers || [];
    const modifiers = section('Active modifiers',
      mods.length
        ? table(['Cause', 'Applies to', 'Change', 'When'], mods.map((m) => [text(m.label), text(m.scope), pct(m.change), turnSpan(m.from, m.to)]), [2])
        : empty('Nothing is changing your income right now.'));

    const ex = d.expenses || [];
    const costs = section('Costs',
      ex.length
        ? table(['Cost', 'Kind', 'Amount', 'Charged', 'When', 'This session'],
            ex.map((x) => [text(x.name), text(x.kind), money(x.amount), text(x.charged), turnSpan(x.from, x.to), x.active ? money(x.thisTurn) : 'Not this session']),
            [2, 5])
        : empty('No recurring costs.'));

    const ln = d.loans || [];
    const loans = section('Loans and staged builds',
      ln.length
        ? table(['Loan or build', 'Kind', 'Total owed', 'Per year', 'Paid', 'Remaining'],
            ln.map((l) => [text(l.name), l.terms === 'Staged build' ? 'Staged build' : 'Loan', money(l.total), money(l.installment), text(l.paid), money(l.remaining)]),
            [2, 3, 4, 5])
        : empty('No loans or staged builds.'),
      el('p', 'muted', 'Borrowing limit: ' + money(s.loanCap) + (isNum(s.launderingCap) ? ' · Laundering limit: ' + money(s.launderingCap) + ' per year' : '')));

    const ops = d.operators || [];
    const operators = section('Operators',
      ops.length
        ? table(['Name', 'Role', 'Specialty', 'Grade', 'Condition', 'Loyalty', 'Age'], ops.map((o) => [text(o.name), text(o.role), text(o.specialty), text(o.grade), text(o.condition), text(o.loyalty), text(o.age)]), [3])
        : empty('No operators.'));

    const cap = d.capabilities || {};
    const dom = d.domains || {};
    const profile = section('Capabilities and domains',
      el('div', 'caps', ['SC', 'TC', 'MP', 'RK', 'RS'].map((k) => el('div', 'cap', el('span', 'cap-k', k), el('span', 'cap-v', text(cap[k]))))),
      el('p', null, el('strong', null, 'Core: '), text(dom.core), el('br'), el('strong', null, 'Developing: '), text(dom.developing)),
      null);

    const history = section('History',
      chart(hist),
      hist.length
        ? (hist.some((h) => h.gm)
          ? table(['Session', 'Years', 'Action', 'Result', 'Investigator’s adjustment', 'Income', 'Costs', 'Loans', 'Net', 'Funds after'],
              hist.slice().reverse().map((h) => [text(h.turn), text(h.years), text(h.action), text(h.result), h.gm ? h.gm + (h.gmReason ? ': ' + h.gmReason : '') : '—', money(h.income), money(h.costs), money(h.loans), signed(h.net), money(h.fundsAfter)]),
              [5, 6, 7, 8, 9])
          : table(['Session', 'Years', 'Action', 'Result', 'Income', 'Costs', 'Loans', 'Net', 'Funds after'],
              hist.slice().reverse().map((h) => [text(h.turn), text(h.years), text(h.action), text(h.result), money(h.income), money(h.costs), money(h.loans), signed(h.net), money(h.fundsAfter)]),
              [4, 5, 6, 7, 8]))
        : empty('No sessions recorded yet.'));

    dash.append(head, tiles, latest || '', income, modifiers, costs, loans, operators, profile, history);
    $('login').hidden = true;
    dash.hidden = false;
  }
  function tile(label, value) {
    return el('div', 'tile', el('span', 'tile-k', label), el('span', 'tile-v', value));
  }

  // ---------- loading and unlocking ----------
  async function init() {
    const msg = $('login-msg');
    id = decodeURIComponent((location.hash || '').slice(1));
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
      msg.textContent = 'Open this page with the personal link Investigator sent you.';
      return;
    }
    try {
      const res = await fetch('data/' + id + '.json', { cache: 'no-store', credentials: 'omit' });
      if (!res.ok) throw new Error(res.status === 404 ? 'not-found' : 'http-' + res.status);
      fileData = await res.json();
      if (!fileData || fileData.v !== 1 || fileData.id !== id || !fileData.key || !fileData.box) throw new Error('bad-file');
      msg.textContent = 'Enter your password to open your entity.';
      $('login-form').hidden = false;
      $('pw').focus();
    } catch (e) {
      msg.textContent = e.message === 'not-found'
        ? 'This link has no published data yet. Ask Investigator to publish after you register.'
        : 'Could not load your data (' + e.message + '). Try again later.';
    }
  }

  $('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('unlock');
    const st = $('login-status');
    const pw = $('pw');
    btn.disabled = true;
    st.textContent = 'Unlocking… this takes a second or two.';
    try {
      const priv = await Portal.unlockPrivateKey(pw.value, fileData.key);
      pw.value = '';
      const data = await Portal.openBox(priv, fileData.box, id);
      render(data);
    } catch (e) {
      st.textContent = e.code === 'wrong-password' ? 'Wrong password.' : 'Could not open the data (' + (e.message || 'error') + ').';
      btn.disabled = false;
      pw.select();
    }
  });

  window.addEventListener('hashchange', () => location.reload());
  init();
})();
