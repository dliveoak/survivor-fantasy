/* Castaway photos via the Survivor Wiki (Fandom MediaWiki) API.
 * Cast portraits are uploaded as "S51_First_Last.jpg"; we list every file with the season prefix
 * and match them to castaways by name. Falls back to the survivoR image host, then to initials. */
SF.photos = (() => {
  const { store, avatarSVG } = SF.util;
  const API = 'https://survivor.fandom.com/api.php';
  const TTL = 7 * 24 * 3600 * 1000;
  let map = {};
  let tribeColour = {};

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

  async function listSeasonImages(season) {
    const files = [];
    let cont = null;
    for (let page = 0; page < 6; page++) {
      const params = new URLSearchParams({
        action: 'query', format: 'json', origin: '*', list: 'allimages',
        aiprefix: `S${season}_`, ailimit: '500', aiprop: 'url|size',
      });
      if (cont) params.set('aicontinue', cont);
      const res = await fetch(`${API}?${params}`);
      if (!res.ok) break;
      const j = await res.json();
      files.push(...(j.query?.allimages || []));
      cont = j.continue?.aicontinue;
      if (!cont) break;
    }
    return files;
  }

  function thumb(url, w = 400) {
    return url.replace(/\/revision\/latest(\?|$)/, `/revision/latest/scale-to-width-down/${w}$1`);
  }

  function match(castaways, files) {
    const portraits = files.filter((f) =>
      f.height > f.width && /\.(jpe?g|png)$/i.test(f.name) && !/_alt|_bw\.|_t\./i.test(f.name));
    const cands = portraits.map((f) => ({
      f, base: norm(f.name.replace(/^S\d+_/, '').replace(/\.[a-z]+$/i, '').replace(/_/g, ' ')),
    }));
    const out = {};
    const used = new Set();
    const scored = [];
    for (const c of castaways) {
      const full = norm(c.full), nick = norm(c.name), last = norm(c.last);
      for (const k of cands) {
        const toks = k.base.split(' ');
        let s = 0;
        if (k.base === full) s = 100;
        else if (k.base === `${nick} ${last}`) s = 95;
        else if (toks.includes(nick) && toks.includes(last)) s = 90;
        else if (nick.split(' ').every((t) => toks.includes(t))) s = 60;
        else if (last && toks.includes(last)) s = 40;
        if (s) scored.push({ id: c.id, k, s });
      }
    }
    scored.sort((a, b) => b.s - a.s);
    for (const { id, k } of scored) {
      if (out[id] || used.has(k.f.name)) continue;
      out[id] = thumb(k.f.url);
      used.add(k.f.name);
    }
    return out;
  }

  async function load(S) {
    tribeColour = {};
    for (const c of S.castaways) tribeColour[c.id] = S.tribeColours[c.tribe] || '#555';
    const key = `sf-photos-v2-${S.vs}`;
    const cached = store.get(key);
    if (cached && Date.now() - cached.at < TTL && Object.keys(cached.map).length >= S.castaways.length * 0.8) {
      map = cached.map;
      return map;
    }
    try {
      const files = await listSeasonImages(S.season);
      map = match(S.castaways, files);
      store.set(key, { at: Date.now(), map });
    } catch (e) {
      console.warn('Photo lookup failed', e);
      map = cached?.map || {};
    }
    return map;
  }

  function fallbackUrl(S, id) {
    return `https://gradientdescending.com/survivor/castaways/colour/${S.vs}${id}.png`;
  }

  /* <img> markup with an automatic fallback chain */
  function img(S, c, cls = '') {
    if (!c) return `<img class="${cls}" src="${avatarSVG('?')}" alt="">`;
    const initialsUrl = avatarSVG(c.name, tribeColour[c.id] || '#555');
    const primary = map[c.id] || fallbackUrl(S, c.id);
    const second = map[c.id] ? fallbackUrl(S, c.id) : initialsUrl;
    return `<img class="${cls}" loading="lazy" referrerpolicy="no-referrer" src="${primary}" alt="${SF.util.esc(c.name)}" data-fb1="${second}" data-fb2="${initialsUrl}" onerror="SF.photos.onError(this)">`;
  }

  function onError(el) {
    const next = el.dataset.fb1 || el.dataset.fb2;
    if (!next) return;
    if (el.dataset.fb1) delete el.dataset.fb1; else delete el.dataset.fb2;
    el.src = next;
  }

  return { load, img, onError, get map() { return map; } };
})();
