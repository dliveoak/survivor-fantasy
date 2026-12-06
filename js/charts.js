/* Lightweight SVG charts (no dependencies). Dark-surface palette from the validated reference set. */
SF.charts = (() => {
  const { esc } = SF.util;
  const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
  const seriesColor = (i) => SERIES[i % SERIES.length];
  const seriesDash = (i) => (i >= SERIES.length ? '6 4' : null);

  /* ---------- tooltip ---------- */
  const tip = () => document.getElementById('tooltip');
  function showTip(html, x, y) {
    const t = tip();
    t.innerHTML = html;
    t.hidden = false;
    const r = t.getBoundingClientRect();
    let left = x + 14, top = y + 14;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
    if (top + r.height > window.innerHeight - 8) top = y - r.height - 14;
    t.style.left = Math.max(8, left) + 'px';
    t.style.top = Math.max(8, top) + 'px';
  }
  function hideTip() { tip().hidden = true; }

  function niceTicks(min, max, count = 5) {
    if (max === min) max = min + 1;
    const span = max - min;
    const step0 = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const norm = step0 / mag;
    const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
    return ticks;
  }

  function legend(items) {
    return `<div class="legend">${items.map((it) => `
      <span class="legend-item"><span class="swatch ${it.dash ? 'dash' : ''}" style="--c:${it.color}"></span>${esc(it.label)}</span>`).join('')}</div>`;
  }

  /* ---------- line chart: cumulative points ---------- */
  function line(el, { series, xLabels, yLabel = '', xTitle = '' }) {
    const W = Math.max(320, el.clientWidth || 640);
    const H = 320;
    const m = { t: 16, r: 110, b: 40, l: 48 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const n = xLabels.length;
    const all = series.flatMap((s) => s.values);
    const ticks = niceTicks(Math.min(0, ...all), Math.max(1, ...all));
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const X = (i) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
    const Y = (v) => m.t + ih - ((v - y0) / (y1 - y0)) * ih;

    let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(yLabel)}">`;
    for (const t of ticks) {
      svg += `<line class="grid" x1="${m.l}" x2="${m.l + iw}" y1="${Y(t)}" y2="${Y(t)}"/>`;
      svg += `<text class="axis" x="${m.l - 8}" y="${Y(t) + 4}" text-anchor="end">${t}</text>`;
    }
    const every = Math.ceil(n / Math.max(1, Math.floor(iw / 48)));
    xLabels.forEach((l, i) => {
      if (i % every === 0 || i === n - 1) svg += `<text class="axis" x="${X(i)}" y="${m.t + ih + 18}" text-anchor="middle">${esc(l)}</text>`;
    });
    if (xTitle) svg += `<text class="axis-title" x="${m.l + iw / 2}" y="${H - 4}" text-anchor="middle">${esc(xTitle)}</text>`;

    series.forEach((s, si) => {
      const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
      const dash = seriesDash(si);
      svg += `<path class="series-line" d="${d}" stroke="${s.color}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;
    });
    // direct end labels with simple collision avoidance
    const ends = series.map((s, si) => ({ s, si, y: Y(s.values[s.values.length - 1]) })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
    for (const e of ends) {
      const last = e.s.values[e.s.values.length - 1];
      svg += `<circle cx="${X(n - 1)}" cy="${Y(last)}" r="4" fill="${e.s.color}" stroke="var(--surface)" stroke-width="2"/>`;
      svg += `<text class="end-label" x="${X(n - 1) + 10}" y="${e.y + 4}">${esc(trunc(e.s.name, 12))} · ${last}</text>`;
    }
    svg += `<line class="crosshair" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>`;
    svg += `<g class="hover-dots"></g>`;
    svg += `<rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" fill="transparent"/>`;
    svg += `</svg>`;
    el.innerHTML = legend(series.map((s, i) => ({ label: s.name, color: s.color, dash: !!seriesDash(i) }))) + `<div class="chart-svg">${svg}</div>`;

    const svgEl = el.querySelector('svg');
    const cross = svgEl.querySelector('.crosshair');
    const dots = svgEl.querySelector('.hover-dots');
    svgEl.querySelector('.hit').addEventListener('mousemove', (ev) => {
      const pt = svgEl.getBoundingClientRect();
      const scale = W / pt.width;
      const x = (ev.clientX - pt.left) * scale;
      const i = Math.max(0, Math.min(n - 1, Math.round(((x - m.l) / iw) * (n - 1))));
      cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible');
      dots.innerHTML = series.map((s) => `<circle cx="${X(i)}" cy="${Y(s.values[i])}" r="4.5" fill="${s.color}" stroke="var(--surface)" stroke-width="2"/>`).join('');
      const rows = series.map((s, si) => ({ s, si, v: s.values[i] })).sort((a, b) => b.v - a.v);
      showTip(`<div class="tt-title">${esc(xLabels[i])}</div>` + rows.map((r) =>
        `<div class="tt-row"><span class="swatch" style="--c:${r.s.color}"></span>${esc(r.s.name)}<b>${r.v}</b></div>`).join(''), ev.clientX, ev.clientY);
    });
    svgEl.querySelector('.hit').addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); dots.innerHTML = ''; hideTip(); });
  }

  function trunc(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  /* ---------- horizontal stacked bars (positive stack right, negatives left of zero) ---------- */
  function stackedBars(el, { rows, keys }) {
    const W = Math.max(320, el.clientWidth || 640);
    const rowH = 30, gap = 12;
    const m = { t: 8, r: 56, b: 28, l: 120 };
    const H = m.t + m.b + rows.length * (rowH + gap);
    const iw = W - m.l - m.r;
    const maxPos = Math.max(1, ...rows.map((r) => r.segments.filter((s) => s.value > 0).reduce((a, s) => a + s.value, 0)));
    const minNeg = Math.min(0, ...rows.map((r) => r.segments.filter((s) => s.value < 0).reduce((a, s) => a + s.value, 0)));
    const ticks = niceTicks(minNeg, maxPos, 6);
    const x0 = ticks[0], x1 = ticks[ticks.length - 1];
    const X = (v) => m.l + ((v - x0) / (x1 - x0)) * iw;
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
    for (const t of ticks) {
      svg += `<line class="grid ${t === 0 ? 'zero' : ''}" x1="${X(t)}" x2="${X(t)}" y1="${m.t}" y2="${H - m.b}"/>`;
      svg += `<text class="axis" x="${X(t)}" y="${H - m.b + 16}" text-anchor="middle">${t}</text>`;
    }
    rows.forEach((r, ri) => {
      const y = m.t + ri * (rowH + gap);
      svg += `<text class="row-label" x="${m.l - 10}" y="${y + rowH / 2 + 4}" text-anchor="end">${esc(trunc(r.label, 16))}</text>`;
      let pos = 0, neg = 0;
      for (const s of r.segments) {
        if (!s.value) continue;
        const key = keys.find((k) => k.key === s.key);
        let a, b;
        if (s.value > 0) { a = pos; b = pos + s.value; pos = b; } else { b = neg; a = neg + s.value; neg = a; }
        const xa = X(a), xb = X(b);
        const w = Math.max(1, xb - xa - 2);
        svg += `<rect class="seg" x="${xa + 1}" y="${y}" width="${w}" height="${rowH}" rx="3" fill="${key.color}"
          data-tip="${esc(`<div class='tt-title'>${esc(r.label)}</div><div class='tt-row'><span class='swatch' style='--c:${key.color}'></span>${esc(key.label)}<b>${s.value}</b></div>`)}"/>`;
      }
      const total = r.segments.reduce((a, s) => a + s.value, 0);
      svg += `<text class="bar-value" x="${X(pos) + 6}" y="${y + rowH / 2 + 4}">${total}</text>`;
    });
    svg += `</svg>`;
    el.innerHTML = legend(keys) + `<div class="chart-svg">${svg}</div>`;
    bindTips(el);
  }

  /* ---------- simple horizontal bars with optional avatar ---------- */
  function bars(el, { rows, color = SERIES[0], valueFmt = (v) => v }) {
    const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
    el.innerHTML = `<div class="hbars">${rows.map((r) => `
      <div class="hbar" ${r.tip ? `data-tip="${esc(r.tip)}"` : ''} ${r.onclick ? `data-click="${esc(r.onclick)}"` : ''}>
        <div class="hbar-label">${r.img || ''}<span>${esc(r.label)}</span>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</div>
        <div class="hbar-track"><div class="hbar-fill" style="width:${(Math.abs(r.value) / max) * 100}%;background:${r.color || color}"></div></div>
        <div class="hbar-value">${valueFmt(r.value)}</div>
      </div>`).join('')}</div>`;
    bindTips(el);
  }

  function bindTips(el) {
    el.querySelectorAll('[data-tip]').forEach((n) => {
      n.addEventListener('mousemove', (ev) => showTip(n.getAttribute('data-tip'), ev.clientX, ev.clientY));
      n.addEventListener('mouseleave', hideTip);
    });
  }

  /* Sequential (dark-mode) fill for heatmap cells: near-surface → bright blue. */
  function seqColor(t) {
    t = Math.max(0, Math.min(1, t));
    const a = [0x22, 0x27, 0x2e], b = [0x33, 0x8c, 0xed];
    const c = a.map((v, i) => Math.round(v + (b[i] - v) * Math.pow(t, 0.8)));
    return `rgb(${c.join(',')})`;
  }

  return { SERIES, seriesColor, seriesDash, line, stackedBars, bars, bindTips, showTip, hideTip, seqColor, legend };
})();
