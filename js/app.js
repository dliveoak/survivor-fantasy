/* Survivor Fantasy League — UI */
(() => {
  const { esc, $, $$, sum, fmtPct, fmtDate, ordinal, signed, store, b64e, b64d, debounce } = SF.util;
  const { RULES, RULE, CATEGORIES } = SF.scoring;
  const LEAGUE_KEY = 'sf-league-v1';
  const CAT_COLORS = {
    challenges: SF.charts.SERIES[0], advantages: SF.charts.SERIES[1], survival: SF.charts.SERIES[2],
    journeys: SF.charts.SERIES[3], endgame: SF.charts.SERIES[4], adjustments: SF.charts.SERIES[5], penalties: SF.charts.SERIES[7],
  };

  const App = {
    S: null, ctx: null, league: null, events: [], evByC: {}, castPts: {}, teams: [], sim: null, simRunning: false,
    tab: 'standings', castFilter: 'all', castSort: 'points', seasons: [], meta: {}, error: null,
    // accounts: 'local' = saved in this browser, 'owner' = signed-in commissioner of a cloud league,
    // 'viewer' = anyone opening a cloud league link (read-only)
    mode: 'local', code: null, user: null, myLeagues: [], saveState: '', saveMsg: '', recovery: false, loadError: null, authMsg: '',
  };
  window.SFApp = App;

  /* ================= league persistence ================= */
  function blankPlayer(i) { return { name: `Player ${i + 1}`, picks: [null, null, null], backup: null }; }

  function demoLeague(S) {
    const names = ['Alex', 'Jordan', 'Sam', 'Taylor'];
    const ids = [...S.castaways].sort((a, b) => a.name.localeCompare(b.name)).map((c) => c.id);
    const n = names.length;
    const players = names.map((name, i) => ({
      name,
      picks: [ids[i], ids[i + n], ids[i + 2 * n]].map((x) => x || null),
      backup: ids[i + 3 * n] || null,
    }));
    return normalizeLeague({ name: 'Survivor Fantasy League', season: 'auto', players, demo: true });
  }

  function normalizeLeague(L) {
    L = L || {};
    return {
      version: 1,
      name: L.name || 'Survivor Fantasy League',
      season: L.season || 'auto',
      demo: !!L.demo,
      players: (L.players || []).map((p, i) => ({
        name: p.name || `Player ${i + 1}`,
        picks: [0, 1, 2].map((k) => (p.picks || [])[k] || null),
        backup: p.backup || null,
      })),
      scoring: { ...SF.scoring.defaults(), ...(L.scoring || {}) },
      settings: { totalEpisodes: null, mergeAt: null, sims: 20000, useEdit: true, useThreat: true, ...(L.settings || {}) },
      adjustments: (L.adjustments || []).filter(Boolean).map((a) => ({
        cid: a.cid || null, team: Number.isInteger(a.team) ? a.team : null,
        ep: Number(a.ep) || null, pts: Number(a.pts) || 0, note: a.note || '',
      })),
    };
  }

  function leagueFromHash() {
    const m = location.hash.match(/league=([^&]+)/);
    if (!m) return null;
    try { return normalizeLeague(JSON.parse(b64d(m[1]))); } catch (e) { console.warn('Bad share link', e); return null; }
  }

  async function leagueFromFile() {
    try {
      const r = await fetch('league.json', { cache: 'no-cache' });
      if (!r.ok) return null;
      return normalizeLeague(await r.json());
    } catch { return null; }
  }

  const canEdit = () => App.mode !== 'viewer';
  function saveLeague() {
    if (App.mode === 'local') store.set(LEAGUE_KEY, App.league);
    else if (App.mode === 'owner') { setSave('pending'); cloudSave(); }
  }
  const cloudSave = debounce(async () => {
    setSave('saving');
    try {
      await SF.cloud.saveLeague(App.code, App.league);
      const mine = App.myLeagues.find((l) => l.code === App.code);
      if (mine && mine.name !== App.league.name) {
        mine.name = App.league.name;
        const cur = document.querySelector('.league-item.current b');
        if (cur) cur.textContent = App.league.name;
      }
      setSave('saved');
    }
    catch (e) { setSave('error', e.message); }
  }, 900);
  function saveStateHTML() {
    const m = { pending: 'Unsaved changes…', saving: 'Saving…', saved: '✓ All changes saved', error: `⚠ Not saved: ${esc(App.saveMsg)}` };
    return m[App.saveState] ? `<span class="save-state ${App.saveState}">${m[App.saveState]}</span>` : '';
  }
  function setSave(state, msg = '') {
    App.saveState = state; App.saveMsg = msg;
    const el = document.getElementById('save-state');
    if (el) el.innerHTML = saveStateHTML();
  }

  /* ================= derived state ================= */
  const byId = (id) => App.ctx?.byId[id];
  function tribeColor(c) {
    if (!c) return '#555';
    const t = App.S.latestTribe[c.id]?.tribe;
    return App.S.tribeColours[t] || App.S.tribeColours[c.tribe] || '#666';
  }
  const photo = (c, cls = '') => SF.photos.img(App.S, c, cls);

  function totalEpisodes() {
    const S = App.S;
    if (S.finished) return S.lastEp;
    return Math.max(App.league.settings.totalEpisodes || S.priors?.episodes || 13, S.lastEp + 1);
  }

  function recompute() {
    const S = App.S, L = App.league;
    App.ctx = SF.scoring.context(S);
    App.events = SF.scoring.events(S, App.ctx, L.scoring, L.adjustments);
    App.evByC = SF.scoring.byCastaway(App.events);
    App.castPts = {};
    for (const c of S.castaways) App.castPts[c.id] = SF.scoring.castawayTotal(App.evByC[c.id]);
    App.teams = L.players.map((p, i) => {
      const nEps = Math.max(1, S.lastEp);
      const result = SF.scoring.scoreTeam(p, App.ctx, App.evByC, nEps);
      // commissioner adjustments aimed straight at this player
      result.teamAdj = [];
      for (const a of L.adjustments) {
        if (a.team !== i || !Number(a.pts)) continue;
        const pts = Number(a.pts), ep = Math.min(Math.max(1, Number(a.ep) || nEps), nEps);
        result.total += pts;
        result.byEp[ep] += pts;
        const cat = pts < 0 ? 'penalties' : 'adjustments';
        result.byCat[cat] = (result.byCat[cat] || 0) + pts;
        result.teamAdj.push({ ...a, pts, ep });
      }
      return { ...p, idx: i, color: SF.charts.seriesColor(i), result };
    });
    const totals = App.teams.map((t) => t.result.total);
    const prev = App.teams.map((t) => t.result.total - (t.result.byEp[S.lastEp] || 0));
    App.teams.forEach((t, i) => {
      t.rank = 1 + totals.filter((x) => x > totals[i]).length;
      t.prevRank = 1 + prev.filter((x) => x > prev[i]).length;
      t.lastDelta = t.result.byEp[S.lastEp] || 0;
    });
    App.sim = null;
  }

  function runSim() {
    if (!App.teams.length) return;
    App.simRunning = true;
    renderActive();
    setTimeout(() => {
      const t0 = performance.now();
      try {
        App.sim = SF.sim.run(App.S, App.ctx, App.teams, App.league.scoring, {
          sims: App.league.settings.sims || 20000,
          totalEpisodes: totalEpisodes(),
          mergeAt: App.league.settings.mergeAt || null,
          useEdit: App.league.settings.useEdit !== false,
          useThreat: App.league.settings.useThreat !== false,
        });
        App.sim.ms = performance.now() - t0;
      } catch (e) { console.error(e); App.sim = null; }
      App.simRunning = false;
      renderActive();
    }, 30);
  }

  const owners = (cid) => {
    const out = [];
    for (const t of App.teams) {
      if ((t.picks || []).includes(cid)) out.push({ t, role: 'starter' });
      if (t.backup === cid) out.push({ t, role: 'backup' });
    }
    return out;
  };

  function castStatus(c) {
    if (!c) return { cls: '', text: '' };
    if (c.winner) return { cls: 'win', text: 'Sole Survivor' };
    if (c.finalist) return { cls: 'win', text: c.result || 'Finalist' };
    if (c.elimEp != null) return { cls: 'out', text: `${c.result || 'Out'} · Ep ${c.elimEp}` };
    return { cls: 'in', text: 'Still in the game' };
  }

  function ruleSummary(evs) {
    const m = new Map();
    for (const e of evs) {
      const k = e.key === 'idolVote' ? 'playIdol' : e.key;
      const r = m.get(k) || { key: k, count: 0, pts: 0 };
      if (e.key !== 'idolVote') r.count += 1;
      r.pts += e.pts;
      m.set(k, r);
    }
    return [...m.values()].sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts));
  }
  const shortLabel = {
    tribeImmunity: 'Tribe imm.', indivImmunity: 'Immunity', tribeReward: 'Tribe reward', indivReward: 'Reward',
    findAdvantage: 'Adv. found', findIdol: 'Idol found', playIdol: 'Idol played', playAdvantage: 'Adv. played',
    makesMerge: 'Merge', episodeSurvived: 'Episodes', journey: 'Journey', winsFire: 'Fire', place1: 'Winner',
    place2: 'Runner-up', place3: '3rd place', votedOutIdol: 'Out w/ idol', votedOutAdvantage: 'Out w/ adv.',
    quit: 'Quit', lostVote: 'Lost vote', manual: 'Adjustment',
  };
  const chips = (evs) => ruleSummary(evs).map((r) =>
    `<span class="chip ${r.pts < 0 ? 'neg' : 'pos'}">${esc(shortLabel[r.key] || r.key)}${r.count > 1 ? ' ×' + r.count : ''} <b>${signed(r.pts)}</b></span>`).join('');

  /* ================= header ================= */
  function renderHeader() {
    const S = App.S, L = App.league;
    $('#league-title').textContent = L.name;
    document.title = `${L.name} · ${S.name}`;
    $('#season-eyebrow').textContent = `${S.name}${S.location ? ' · ' + S.location : ''}`;
    const ep = S.episodes.find((e) => e.ep === S.lastEp);
    const left = App.ctx.alive.size;
    $('#season-sub').innerHTML = S.finished
      ? `Season complete · ${esc(S.castaways.find((c) => c.winner)?.full || '')} is the Sole Survivor`
      : `Through Episode ${S.lastEp}${ep?.title ? ` · “${esc(ep.title)}”` : ''}${ep?.date ? ' · ' + fmtDate(ep.date) : ''} · <b>${left}</b> of ${S.castaways.length} castaways remain`;
    const m = App.meta;
    const upd = m.commit ? `updated ${fmtDate(m.commit.date)}${m.commit.message ? ' (' + esc(m.commit.message.slice(0, 40)) + ')' : ''}` : `fetched ${new Date(m.fetchedAt).toLocaleString()}`;
    const B = m.source;
    const onBackup = B?.used && B.seasons?.includes(S.vs);
    $('#data-badge').className = 'badge' + (m.stale ? ' warn' : onBackup ? ' backup' : '');
    $('#data-badge').innerHTML = onBackup
      ? `<span class="dot"></span>Backup data: <a href="${esc(B.url || 'https://survivorstatsdb.com/download')}" target="_blank" rel="noopener">${esc(B.name)}</a> · through Ep ${B.through[S.vs]} · survivoR stuck at Ep ${B.survivorThrough[S.vs]} (last updated ${m.commit ? fmtDate(m.commit.date) : Math.floor(B.ageDays) + ' days ago'})`
      : `<span class="dot"></span>${m.stale ? 'Offline — cached data' : 'Live survivoR data'} · ${upd}`;
    $('#data-badge').title = onBackup ? `survivoR hasn't been updated in ${Math.floor(B.ageDays)} days, so this season's data comes from the Survivor Stats DB spreadsheet until survivoR catches up.` : '';
    const acct = $('#account-chip');
    if (acct) {
      acct.hidden = !SF.cloud.enabled;
      acct.innerHTML = App.mode === 'owner' ? '👑 Commissioner' : App.user ? esc(App.user.email || 'Signed in') : 'Commissioner sign in';
    }
    const inner = $('.hero-inner');
    $('.hero').style.top = -(inner.offsetHeight) + 'px';
  }

  /* ================= standings ================= */
  function pickHTML(t, cid, role) {
    const c = byId(cid);
    if (!c) return `<div class="pick ${role === 'backup' ? 'backup' : ''}"><div class="ph"></div><div class="nm">${role === 'backup' ? 'Backup' : 'Empty'}</div></div>`;
    const out = c.elimEp != null;
    const contrib = t.result.contrib.find((x) => x.cid === cid && x.role === role);
    let tag = '';
    let cls = role === 'backup' ? 'backup' : '';
    if (role === 'backup') {
      if (t.result.activeFrom != null) tag = `<span class="tag live" title="Active since episode ${t.result.activeFrom}">LIVE</span>`;
      else if (t.result.voided) { tag = `<span class="tag void" title="Void — all three starters made the merge">VOID</span>`; cls += ' bench void'; }
      else { tag = `<span class="tag" title="Backup — joins at the merge if a starter is already gone; void if all three make the merge">BK</span>`; cls += ' bench'; }
    }
    return `<div class="pick ${cls} ${out ? 'out' : ''}" style="--tc:${tribeColor(c)}" title="${esc(c.full)} — ${esc(castStatus(c).text)}">
      <div class="ph">${photo(c)}</div>${tag}
      <div class="nm">${esc(c.name)}</div><div class="pp">${contrib ? contrib.pts : 0}</div></div>`;
  }

  function oddsChip(t) {
    const sim = App.sim?.teams[t.idx];
    if (!sim) return `<div class="odds-chip">${App.simRunning ? 'simulating…' : ''}</div>`;
    const p1 = sim.probs[0];
    let lock = '';
    if (sim.clinched === 1) lock = `<span class="lock win">🔒 CLINCHED</span>`;
    else if (sim.clinched) lock = `<span class="lock alive">Locked ${ordinal(sim.clinched)}</span>`;
    else if (sim.eliminatedFromFirst) lock = `<span class="lock out">Out of title race</span>`;
    return `<div class="odds-chip"><b>${sim.exact[0] ? fmtPct(p1, { exact: true }) : fmtPct(p1)}</b>to win ${lock}</div>`;
  }

  function teamBody(t) {
    const S = App.S;
    const rows = t.result.contrib.map((x) => {
      const c = byId(x.cid);
      if (!c) return '';
      const st = castStatus(c);
      let roleTxt = 'Starter';
      if (x.role === 'backup') {
        if (t.result.activeFrom != null) {
          const trig = byId(t.result.trigger);
          roleTxt = `Backup · live from Ep ${t.result.activeFrom}${trig ? ` (for ${esc(trig.name)})` : ''}`;
        } else if (t.result.voided) roleTxt = 'Backup · void (all 3 starters made the merge)';
        else roleTxt = 'Backup · decided at the merge';
      }
      const bench = x.role === 'backup' && x.benchPts ? `<div class="muted">${x.benchPts} pts ${t.result.voided ? 'earned, but the backup is void' : 'earned on the bench'} (not counted)</div>` : '';
      return `<tr>
        <td><div class="who" style="--tc:${tribeColor(c)}">${photo(c)}<div><b>${esc(c.name)}</b><div class="muted">${roleTxt}</div></div></div></td>
        <td><span class="status ${st.cls}">${esc(st.text)}</span></td>
        <td>${chips(x.events) || '<span class="muted">No points yet</span>'}${bench}</td>
        <td class="num"><b>${x.pts}</b></td></tr>`;
    }).join('');
    const cats = CATEGORIES.filter((k) => t.result.byCat[k.key]).map((k) =>
      `<span class="chip ${t.result.byCat[k.key] < 0 ? 'neg' : 'pos'}"><span class="swatch" style="--c:${CAT_COLORS[k.key]};display:inline-block;width:8px;height:8px;margin-right:4px"></span>${k.label} <b>${signed(t.result.byCat[k.key])}</b></span>`).join('');
    const adjRow = t.result.teamAdj?.length ? `<tr><td><b>Commissioner adjustments</b></td><td></td>
        <td>${t.result.teamAdj.map((a) => `<span class="chip ${a.pts < 0 ? 'neg' : 'pos'}">Ep ${a.ep}${a.note ? ' · ' + esc(a.note) : ''} <b>${signed(a.pts)}</b></span>`).join('')}</td>
        <td class="num"><b>${sum(t.result.teamAdj.map((a) => a.pts))}</b></td></tr>` : '';
    return `<div style="margin-top:12px">${cats}</div>
      <table class="tbl" style="margin-top:10px"><thead><tr><th>Castaway</th><th>Status</th><th>Scoring</th><th class="num">Pts</th></tr></thead><tbody>${rows}${adjRow}</tbody></table>`;
  }

  function renderStandings() {
    const S = App.S, el = $('#view-standings');
    const teams = [...App.teams].sort((a, b) => b.result.total - a.result.total || a.name.localeCompare(b.name));
    const banner = (App.loadError ? `<div class="banner error">${esc(App.loadError)}</div>` : '') + (App.mode === 'local' && App.league.demo
      ? `<div class="banner">🔥 <span>You're looking at a <b>demo league</b> with placeholder picks. Add your players and their castaways in League Setup.</span><span class="spacer"></span><button class="btn small" data-goto="setup">Set up my league</button></div>` : '');
    if (!teams.length) {
      el.innerHTML = banner + `<div class="empty">No players yet. <button class="btn small" data-goto="setup">Add players</button></div>`;
      return;
    }
    const leader = teams[0], second = teams[1];
    const castRank = [...S.castaways].sort((a, b) => App.castPts[b.id] - App.castPts[a.id]);
    const mvp = castRank[0];
    const merge = App.ctx.mergeEp;
    const mergeTribe = merge ? S.challenges.find((x) => x.status === 'Merged')?.tribe : null;
    const fav = App.sim ? [...App.teams].sort((a, b) => App.sim.teams[b.idx].probs[0] - App.sim.teams[a.idx].probs[0])[0] : null;
    const favSim = fav && App.sim.teams[fav.idx];
    el.innerHTML = `${banner}
      <div class="kpis">
        <div class="kpi"><div class="label">League leader</div><div class="value">${esc(leader.name)}</div>
          <div class="note">${leader.result.total} pts${second ? ` · ${leader.result.total - second.result.total >= 0 ? '+' : ''}${leader.result.total - second.result.total} over ${esc(second.name)}` : ''}</div></div>
        <div class="kpi"><div class="label">Castaways left</div><div class="value">${App.ctx.alive.size}<span style="font-size:22px;color:var(--text-2)"> / ${S.castaways.length}</span></div>
          <div class="note">${merge ? `Merged in Ep ${merge}${mergeTribe ? ' · ' + esc(mergeTribe) : ''}` : 'Pre-merge — backups decided at the merge'}</div></div>
        <div class="kpi"><div class="label">Top fantasy castaway</div><div class="value">${esc(mvp?.name || '—')}</div>
          <div class="note">${mvp ? App.castPts[mvp.id] + ' pts' : ''}</div>${mvp ? photo(mvp, 'kpi-photo') : ''}</div>
        <div class="kpi"><div class="label">Title favorite</div><div class="value">${fav ? esc(fav.name) : App.simRunning ? '…' : '—'}</div>
          <div class="note">${favSim ? `${favSim.exact[0] ? fmtPct(favSim.probs[0], { exact: true }) : fmtPct(favSim.probs[0])} to finish 1st` : 'Running simulations'}</div></div>
      </div>
      <div class="section-head"><h2 class="section-title">Leaderboard</h2><span class="muted">Through Episode ${S.lastEp} · click a team for its breakdown</span></div>
      <div class="leaderboard">
        ${teams.map((t) => {
          const mv = t.prevRank - t.rank;
          const move = S.lastEp > 1 && mv ? `<span style="color:${mv > 0 ? '#4ddc63' : '#ff8b8b'}">${mv > 0 ? '▲' : '▼'}${Math.abs(mv)}</span>` : '';
          return `<div class="team r${t.rank}" data-team="${t.idx}">
            <div class="team-head">
              <div class="rank">${t.rank}</div>
              <div class="team-name">${esc(t.name)}<span class="delta">${signed(t.lastDelta)} in Ep ${S.lastEp} ${move}</span></div>
              <div class="picks">${t.picks.map((c) => pickHTML(t, c, 'starter')).join('')}${pickHTML(t, t.backup, 'backup')}</div>
              <div class="odds-chip-wrap">${oddsChip(t)}</div>
              <div class="score">${t.result.total}<small>points</small></div>
              <div class="chev">›</div>
            </div>
            <div class="team-body">${teamBody(t)}</div>
          </div>`;
        }).join('')}
      </div>`;
    $$('.team-head', el).forEach((h) => h.addEventListener('click', () => h.parentElement.classList.toggle('open')));
  }

  /* ================= castaways ================= */
  function renderCastaways() {
    const S = App.S, el = $('#view-castaways');
    let list = [...S.castaways];
    if (App.castFilter === 'in') list = list.filter((c) => c.elimEp == null);
    if (App.castFilter === 'out') list = list.filter((c) => c.elimEp != null);
    if (App.castFilter === 'drafted') list = list.filter((c) => owners(c.id).length);
    if (App.castSort === 'points') list.sort((a, b) => App.castPts[b.id] - App.castPts[a.id] || a.name.localeCompare(b.name));
    if (App.castSort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
    if (App.castSort === 'boot') list.sort((a, b) => (b.place ? 0 : 1) - (a.place ? 0 : 1) || (a.place ?? 0) - (b.place ?? 0) || App.castPts[b.id] - App.castPts[a.id]);
    if (App.castSort === 'odds' && App.sim) list.sort((a, b) => (App.sim.castWin[b.id] || 0) - (App.sim.castWin[a.id] || 0) || App.castPts[b.id] - App.castPts[a.id]);
    const seg = (k, v, label) => `<button class="${App[k] === v ? 'active' : ''}" data-${k}="${v}">${label}</button>`;
    el.innerHTML = `
      <div class="section-head"><div><h2 class="section-title">The Castaways</h2><div class="muted">Fantasy points under your league's scoring. Click anyone for their full log.</div></div>
        <div class="filters">
          <div class="seg-btns">${seg('castFilter', 'all', 'All')}${seg('castFilter', 'in', 'In the game')}${seg('castFilter', 'out', 'Voted out')}${seg('castFilter', 'drafted', 'Drafted')}</div>
          <div class="seg-btns">${seg('castSort', 'points', 'Points')}${seg('castSort', 'boot', 'Finish')}${seg('castSort', 'odds', 'Win odds')}${seg('castSort', 'name', 'A–Z')}</div>
        </div></div>
      <div class="cast-grid">${list.map((c) => {
        const st = castStatus(c);
        const own = owners(c.id);
        const stamp = c.winner ? `<div class="stamp win">SOLE SURVIVOR</div>` : c.finalist ? `<div class="stamp win">${esc(c.result || 'FINALIST').toUpperCase()}</div>`
          : c.elimEp != null ? `<div class="stamp">OUT · EP ${c.elimEp}</div>` : '';
        const win = App.sim?.castWin && c.elimEp == null && !S.finished ? ` · ${fmtPct(App.sim.castWin[c.id] || 0)} to win` : '';
        return `<div class="cast-card ${c.elimEp != null ? 'out' : ''}" data-cast="${c.id}" style="--tc:${tribeColor(c)}">
          <div class="photo">${photo(c)}${stamp}<div class="pts">${App.castPts[c.id]}<small>PTS</small></div></div>
          <div class="tribe-bar"></div>
          <div class="meta"><div class="nm">${esc(c.name)}</div>
            <div class="ln">${esc(c.tribe || '')}${c.age ? ' · ' + c.age : ''}${c.occupation ? ' · ' + esc(c.occupation) : ''}</div>
            <div class="ln"><span class="status ${st.cls}">${esc(st.text)}</span>${win}</div>
            <div class="owners">${own.map((o) => `<span class="chip" style="border-left:3px solid ${o.t.color}">${esc(o.t.name)}${o.role === 'backup' ? ' (BK)' : ''}</span>`).join('') || '<span class="muted">Undrafted</span>'}</div>
          </div></div>`;
      }).join('')}</div>`;
    $$('[data-castFilter]', el).forEach((b) => b.addEventListener('click', () => { App.castFilter = b.dataset.castfilter; renderCastaways(); }));
    $$('[data-castSort]', el).forEach((b) => b.addEventListener('click', () => { App.castSort = b.dataset.castsort; renderCastaways(); }));
  }

  function openCastaway(id) {
    const c = byId(id), S = App.S;
    if (!c) return;
    const evs = (App.evByC[id] || []).slice().sort((a, b) => a.ep - b.ep);
    const byEp = SF.util.groupBy(evs.filter((e) => e.key !== 'episodeSurvived'), (e) => e.ep);
    const st = castStatus(c);
    const own = owners(id);
    const simLine = App.sim && c.elimEp == null && !S.finished
      ? `<div class="row" style="margin-top:8px"><span class="chip">Win odds <b>${fmtPct(App.sim.castWin[id] || 0)}</b></span><span class="chip">Reaches final tribal <b>${fmtPct(App.sim.castFinal[id] || 0)}</b></span><span class="chip">Projected pts still to come <b>+${(App.sim.castPts[id] || 0).toFixed(1)}</b></span></div>` : '';
    const confs = (App.S.confessionals || []).filter((x) => x.id === id);
    const confHTML = confs.length ? `<div class="row" style="margin-top:8px"><span class="chip">Confessionals <b>${sum(confs.map((x) => x.n))}</b></span><span class="chip">Confessional time <b>${fmtSecs(sum(confs.map((x) => x.secs)))}</b></span>${App.S.edit?.[id] != null ? `<span class="chip">Edit <b>${App.S.edit[id].toFixed(2)}×</b> average</span>` : ''}</div>` : '';
    const vst = App.S.voteStats?.[id];
    const thr = threatLevels()[id];
    const voteHTML = vst && (vst.cast || vst.received) ? `<div class="row" style="margin-top:8px"><span class="chip">Votes received <b>${vst.received}</b></span><span class="chip">Voted with the majority <b>${vst.withMajority}/${vst.cast}</b></span>${c.elimEp == null && vst.wrongLast ? '<span class="chip">Wrong side of the last vote</span>' : ''}${thr != null ? `<span class="chip">Threat <b>${thr.toFixed(2)}×</b> average</span>` : ''}</div>` : '';
    const survived = evs.filter((e) => e.key === 'episodeSurvived').length;
    $('#modal-body').innerHTML = `<div class="profile" style="--tc:${tribeColor(c)}">
      <div class="ph">${photo(c)}</div>
      <div class="info">
        <div class="eyebrow" style="color:${tribeColor(c)}">${esc(c.tribe || '')} tribe</div>
        <h3>${esc(c.full || c.name)}</h3>
        <div class="muted">${[c.age, [c.city, c.state].filter(Boolean).join(', '), c.occupation].filter(Boolean).map(esc).join(' · ')}</div>
        <div style="margin-top:8px"><span class="status ${st.cls}">${esc(st.text)}</span>${c.juryStatus ? ` <span class="muted">· ${esc(c.juryStatus)}</span>` : ''}</div>
        <div class="row" style="margin-top:14px;align-items:baseline"><span style="font-family:var(--display);font-size:52px;line-height:1">${App.castPts[id]}</span><span class="muted">fantasy points</span></div>
        ${simLine}
        ${confHTML}
        ${voteHTML}
        <div style="margin-top:10px">${chips(evs)}</div>
        <div class="muted" style="margin-top:8px">Drafted by: ${own.map((o) => `<b style="color:var(--text)">${esc(o.t.name)}</b>${o.role === 'backup' ? ' (backup)' : ''}`).join(', ') || 'nobody'}</div>
        <h4 style="margin:18px 0 6px;font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:var(--text-2)">Episode log</h4>
        <table class="tbl"><tbody>
          ${[...byEp.entries()].map(([ep, list]) => `<tr><td style="width:60px"><b>Ep ${ep}</b></td><td>${list.map((e) => `<div>${esc(RULE[e.key]?.label || e.key)}${e.note ? ` <span class="muted">— ${esc(e.note)}</span>` : ''}</div>`).join('')}</td><td class="num">${signed(sum(list.map((e) => e.pts)))}</td></tr>`).join('')}
          ${survived ? `<tr><td></td><td>Episodes survived <span class="muted">× ${survived}</span></td><td class="num">${signed(survived * (App.league.scoring.episodeSurvived || 0))}</td></tr>` : ''}
        </tbody></table>
      </div></div>`;
    $('#modal').hidden = false;
  }

  const fmtSecs = (t) => (t >= 60 ? `${Math.floor(t / 60)}m ${String(Math.round(t % 60)).padStart(2, '0')}s` : `${Math.round(t)}s`);

  /* ================= odds ================= */
  function renderOdds() {
    const S = App.S, el = $('#view-odds');
    const teams = [...App.teams].sort((a, b) => b.result.total - a.result.total);
    const n = teams.length;
    const sim = App.sim;
    const L = App.league;
    const head = `<div class="section-head"><div><h2 class="section-title">Finish-Place Probabilities</h2>
      <div class="muted">${S.finished ? 'The season is over — every place is locked in.' : `Each cell is the chance a player finishes in that place, from ${sim ? sim.nSims.toLocaleString() : '…'} simulated endings of the season plus hard math on what is still possible.`}</div></div>
      ${S.finished ? '' : `<div class="row">
        <label class="field" style="flex-direction:row;align-items:center">Simulations <select id="sim-n" style="width:auto">${[5000, 20000, 50000].map((v) => `<option ${v === (L.settings.sims || 20000) ? 'selected' : ''} value="${v}">${v.toLocaleString()}</option>`).join('')}</select></label>
        <label class="field" style="flex-direction:row;align-items:center">Season length <input id="sim-eps" type="number" min="${S.lastEp + 1}" max="20" value="${totalEpisodes()}"> eps</label>
        ${S.priors?.edit?.beta ? `<label class="check" title="Finalists with a bigger edit win more often, fitted on past seasons"><input type="checkbox" id="sim-edit" ${L.settings.useEdit !== false ? 'checked' : ''}> Factor in the edit</label>` : ''}
        ${S.priors?.threat?.coef ? `<label class="check" title="After the merge, castaways who've drawn votes or been on the wrong side of a vote go home more often, fitted on past seasons"><input type="checkbox" id="sim-threat" ${L.settings.useThreat !== false ? 'checked' : ''}> Factor in the votes</label>` : ''}
        <button class="btn small" id="sim-run">${App.simRunning ? 'Simulating…' : 'Re-run'}</button></div>`}</div>`;
    if (!sim) {
      el.innerHTML = head + `<div class="card empty"><svg class="flame big pulse" viewBox="0 0 32 32"><path d="M16 2c2 6 9 9 9 17a9 9 0 0 1-18 0c0-5 3-7 4-11 1 3 2 4 3 5 1-4 0-7 2-11z"/></svg><div>Simulating the rest of the season…</div></div>`;
      bindOddsControls();
      return;
    }
    const lo = Math.min(...teams.map((t) => sim.teams[t.idx].min)), hi = Math.max(...teams.map((t) => sim.teams[t.idx].max));
    const pos = (v) => ((v - lo) / Math.max(1, hi - lo)) * 100;
    const rows = teams.map((t) => {
      const r = sim.teams[t.idx];
      const cells = r.probs.map((p, k) => {
        const txt = r.exact[k] ? fmtPct(p, { exact: true }) : fmtPct(p);
        const bg = SF.charts.seqColor(p);
        const fg = p > 0.45 ? '#fff' : p < 0.02 ? 'var(--text-3)' : 'var(--text)';
        const why = r.exact[k] ? (p === 1 ? 'Mathematically locked' : p === 0 ? 'Mathematically impossible' : 'Exact') : 'Simulated';
        return `<td class="cell ${r.exact[k] && !S.finished ? 'exact' : ''}" style="background:${bg};color:${fg}" data-tip="${esc(`<div class='tt-title'>${esc(t.name)} — ${ordinal(k + 1)} place</div><div class='tt-row'>${why}<b>${txt}</b></div>`)}">${txt}</td>`;
      }).join('');
      let status = `<span class="lock alive">Places ${r.best}–${r.worst} possible</span>`;
      if (r.clinched === 1) status = `<span class="lock win">🔒 Clinched 1st</span>`;
      else if (r.clinched) status = `<span class="lock alive">🔒 Locked in ${ordinal(r.clinched)}</span>`;
      else if (r.eliminatedFromFirst) status = `<span class="lock out">Can't finish 1st</span>`;
      const range = S.finished ? '' : `<div class="range-bar" title="Possible: ${Math.round(r.min)}–${Math.round(r.max)} · likely (80%): ${Math.round(r.p10)}–${Math.round(r.p90)}">
          <div class="r" style="left:${pos(r.min)}%;width:${pos(r.max) - pos(r.min)}%"></div>
          <div class="q" style="left:${pos(r.p10)}%;width:${Math.max(1, pos(r.p90) - pos(r.p10))}%"></div>
          <div class="now" style="left:${pos(t.result.total)}%"></div></div>
          <div class="muted" style="font-size:11px;margin-top:3px">likely ${Math.round(r.p10)}–${Math.round(r.p90)} · max ${Math.round(r.max)}</div>`;
      return `<tr><td class="name left"><span class="swatch" style="--c:${t.color};margin-right:8px"></span>${esc(t.name)}</td>
        <td><b>${t.result.total}</b></td>${cells}
        <td><b>${S.finished ? t.result.total : r.expected.toFixed(1)}</b></td>
        ${S.finished ? '' : `<td class="left">${range}</td>`}<td class="left">${status}</td></tr>`;
    }).join('');
    const alive = S.castaways.filter((c) => App.ctx.alive.has(c.id)).sort((a, b) => (sim.castWin[b.id] || 0) - (sim.castWin[a.id] || 0));
    el.innerHTML = head + `
      <div class="card scroll-x">
        <table class="matrix"><thead><tr><th class="left">Player</th><th>Now</th>${teams.map((_, k) => `<th>${ordinal(k + 1)}</th>`).join('')}<th>Proj. final</th>${S.finished ? '' : '<th class="left">Score range</th>'}<th class="left">Status</th></tr></thead>
        <tbody>${rows}</tbody></table>
        <details class="method"><summary>How the odds are calculated</summary>
          <ul>
            <li><b>Hard math first.</b> For each player we compute the most points they could still score (every remaining castaway they own wins every challenge, goes on a journey, and finds and plays an idol and an advantage every episode; one fire win and the finalist places are shared across their roster) and the fewest (every one of them quits or is voted out holding an idol and an advantage). If a player's floor beats everyone else's ceiling they've <b>clinched</b> — shown as exactly 100%. Places that are out of reach show exactly 0%. Outlined cells are mathematically certain.</li>
            <li><b>Then Monte Carlo.</b> The rest of the season is played out ${sim.nSims.toLocaleString()} times: ${sim.sched.length} more episode${sim.sched.length === 1 ? '' : 's'} (${sim.sched.map((e) => `Ep ${e.ep}: ${e.boots} boot${e.boots === 1 ? '' : 's'}`).join(', ')}), individual immunity weighted by each castaway's challenge record this season, ${sim.threat ? 'boots among non-immune players weighted by voting threat after the merge (random before it)' : 'random boots among non-immune players'}, idols that may be played to negate votes, fire-making at final four, and ${sim.editBeta ? '<b>a final tribal vote weighted by the edit</b>' : 'a random winner at final tribal'}.</li>
            ${editMethodNote(sim)}
            ${threatMethodNote(sim)}
            <li>Idol/advantage find rates, journey frequency, and reward frequency blend this season's numbers with the previous ${S.priors?.seasonsUsed || 'few'} seasons in the survivoR dataset. Backups are activated inside each simulated world exactly as the league rules say.</li>
            <li>Ties split the places they span, so every row and column sums to 100%.</li>
          </ul></details>
      </div>
      ${S.finished ? '' : `<div class="grid-2" style="margin-top:20px">
        <div class="card"><h2>Sole Survivor Odds</h2><div class="sub">Chance each remaining castaway wins the season, in the simulation</div><div class="chart" id="ch-win" style="margin-top:12px"></div></div>
        <div class="card"><h2>Projected Points Still to Come</h2><div class="sub">Average fantasy points each remaining castaway adds from here</div><div class="chart" id="ch-rem" style="margin-top:12px"></div></div>
      </div>`}`;
    SF.charts.bindTips(el);
    if (!S.finished) {
      SF.charts.bars($('#ch-win'), {
        rows: alive.map((c) => ({ label: c.name, img: photo(c), value: sim.castWin[c.id] || 0, sub: owners(c.id).map((o) => o.t.name).join(', '), onclick: c.id })),
        valueFmt: (v) => fmtPct(v),
      });
      SF.charts.bars($('#ch-rem'), {
        rows: [...alive].sort((a, b) => (sim.castPts[b.id] || 0) - (sim.castPts[a.id] || 0)).map((c) => ({ label: c.name, img: photo(c), value: sim.castPts[c.id] || 0, onclick: c.id })),
        valueFmt: (v) => '+' + v.toFixed(1), color: SF.charts.SERIES[2],
      });
    }
    bindOddsControls();
  }

  function bindOddsControls() {
    const n = $('#sim-n'), eps = $('#sim-eps'), run = $('#sim-run');
    if (n) n.addEventListener('change', () => { App.league.settings.sims = Number(n.value); saveLeague(); runSim(); });
    if (eps) eps.addEventListener('change', () => { App.league.settings.totalEpisodes = Number(eps.value) || null; saveLeague(); runSim(); });
    if (run) run.addEventListener('click', () => runSim());
    const ed = $('#sim-edit');
    if (ed) ed.addEventListener('change', () => { App.league.settings.useEdit = ed.checked; saveLeague(); runSim(); });
    const th = $('#sim-threat');
    if (th) th.addEventListener('change', () => { App.league.settings.useThreat = th.checked; saveLeague(); runSim(); });
  }

  function threatMethodNote(sim) {
    const T = App.S.priors?.threat;
    if (!T?.coef) return '';
    if (!sim.threat) return `<li><b>The voting model is switched off.</b> Tick "Factor in the votes" to weight post-merge boots by voting threat.</li>`;
    const x = (v) => Math.exp(v).toFixed(1);
    return `<li><b>Votes.</b> After the merge, who goes home is weighted by three things known before each tribal, fitted on ${T.tribals} post-merge tribals from past seasons: being on the <b>wrong side of the last vote</b> (×${x(T.coef[1])} risk), <b>votes received so far</b> (×${x(T.coef[0])} per vote), and how much of the game is from your <b>original tribe</b> (a castaway whose original tribe makes up half the game is ×${x(T.coef[2] * 0.5)} as likely to go as one with no tribemates left). In those seasons the model's top pick went home ${T.hits} times out of ${T.tribals}, against ${T.chance} by chance, so it's a real edge but a modest one. Before the merge these signals didn't help, so pre-merge boots stay random within the losing tribe.</li>`;
  }

  function editMethodNote(sim) {
    const E = App.S.priors?.edit;
    if (!E?.beta) return '';
    if (!sim.editBeta) return `<li><b>The edit is switched off.</b> Tick "Factor in the edit" to weight final tribal by confessionals.</li>`;
    return `<li><b>The edit.</b> Each castaway's edit is their confessional count each episode divided by the episode's average (1.0× = an average edit), averaged over the season so far. Across the last ${E.seasons} seasons, finalists with a bigger edit won far more often, while the edit said nothing about who'd be voted out next. So the edit is used only at final tribal: a finalist's chance of winning is proportional to edit<sup>${E.beta.toFixed(1)}</sup> (the power is fitted on those past seasons). A finalist with a 2× edit beats one with a 1× edit about ${Math.round(100 * Math.pow(2, E.beta) / (1 + Math.pow(2, E.beta)))}% of the time.</li>`;
  }

  /* ================= analytics ================= */
  function renderAnalytics() {
    const S = App.S, el = $('#view-analytics');
    if (!App.teams.length) { el.innerHTML = `<div class="empty">Add players in League Setup to see analytics.</div>`; return; }
    const castRank = [...S.castaways].sort((a, b) => App.castPts[b.id] - App.castPts[a.id]);
    el.innerHTML = `
      <div class="card"><h2>The Points Race</h2><div class="sub">Cumulative fantasy points after each episode</div><div class="chart" id="ch-race"></div></div>
      <div class="grid-2" style="margin-top:20px">
        <div class="card"><h2>Where the Points Come From</h2><div class="sub">Each player's total split by scoring category (penalties left of zero)</div><div class="chart" id="ch-cats"></div></div>
        <div class="card"><h2>Fantasy MVPs</h2><div class="sub">Top castaways by fantasy points, regardless of who drafted them</div><div class="chart" id="ch-top" style="margin-top:8px"></div></div>
      </div>
      <div class="card" style="margin-top:20px"><h2>Episode by Episode</h2><div class="sub">Points each player scored in each episode — brighter blue is a bigger week</div><div class="scroll-x" id="ch-heat" style="margin-top:10px"></div></div>
      <div class="grid-2" style="margin-top:20px">
        <div class="card"><h2>Season Superlatives</h2><div class="sub">Category leaders among all castaways</div><div id="superlatives" class="scroll-x" style="margin-top:10px"></div></div>
        <div class="card"><h2>Draft Report Card</h2><div class="sub">How each player's picks have paid off</div><div id="draft" class="scroll-x" style="margin-top:10px"></div></div>
      </div>
      <div id="edit-section"></div>
      <div id="vote-section"></div>`;

    const eps = Array.from({ length: S.lastEp + 1 }, (_, i) => i);
    SF.charts.line($('#ch-race'), {
      xLabels: eps.map((e) => (e === 0 ? 'Start' : `Ep ${e}`)),
      series: App.teams.map((t) => {
        let acc = 0;
        return { name: t.name, color: t.color, values: eps.map((e) => (e === 0 ? 0 : (acc += t.result.byEp[e] || 0))) };
      }),
      xTitle: 'Episode',
    });
    const catKeys = CATEGORIES.map((k) => ({ key: k.key, label: k.label, color: CAT_COLORS[k.key] }))
      .filter((k) => App.teams.some((t) => t.result.byCat[k.key]));
    SF.charts.stackedBars($('#ch-cats'), {
      keys: catKeys,
      rows: [...App.teams].sort((a, b) => b.result.total - a.result.total).map((t) => ({
        label: t.name, segments: catKeys.map((k) => ({ key: k.key, value: t.result.byCat[k.key] || 0 })),
      })),
    });
    SF.charts.bars($('#ch-top'), {
      rows: castRank.slice(0, 12).map((c) => ({
        label: c.name, img: photo(c), value: App.castPts[c.id], onclick: c.id,
        sub: c.elimEp != null ? `out Ep ${c.elimEp}` : '',
        tip: `<div class='tt-title'>${esc(c.name)}</div>${ruleSummary(App.evByC[c.id] || []).slice(0, 6).map((r) => `<div class='tt-row'>${esc(RULE[r.key]?.label || r.key)}<b>${signed(r.pts)}</b></div>`).join('')}`,
      })),
      color: SF.charts.SERIES[0],
    });
    // heatmap
    const maxEp = Math.max(1, ...App.teams.flatMap((t) => t.result.byEp.slice(1)));
    $('#ch-heat').innerHTML = `<table class="heat"><thead><tr><th></th>${eps.slice(1).map((e) => `<th>E${e}</th>`).join('')}<th>Total</th></tr></thead><tbody>
      ${[...App.teams].sort((a, b) => b.result.total - a.result.total).map((t) => `<tr><td class="left"><span class="swatch" style="--c:${t.color};margin-right:6px"></span>${esc(t.name)}</td>
        ${eps.slice(1).map((e) => { const v = t.result.byEp[e] || 0; const p = Math.max(0, v) / maxEp;
          return `<td style="background:${SF.charts.seqColor(p)};color:${p > 0.5 ? '#fff' : 'var(--text)'}" data-tip="${esc(`<div class='tt-title'>${esc(t.name)} · Episode ${e}</div><div class='tt-row'>Points<b>${signed(v)}</b></div>`)}">${v}</td>`; }).join('')}
        <td><b>${t.result.total}</b></td></tr>`).join('')}</tbody></table>`;
    SF.charts.bindTips($('#ch-heat'));

    // superlatives
    const countBy = (keys) => {
      const m = {};
      for (const e of App.events) if (keys.includes(e.key)) m[e.cid] = (m[e.cid] || 0) + (e.key === 'idolVote' ? 0 : 1);
      return Object.entries(m).sort((a, b) => b[1] - a[1]);
    };
    const sup = [
      ['Immunity king/queen', ['indivImmunity'], 'individual immunity wins'],
      ['Reward hog', ['indivReward', 'tribeReward'], 'reward wins'],
      ['Idol hunter', ['findIdol', 'findAdvantage'], 'idols & advantages found'],
      ['Frequent flyer', ['journey'], 'journeys'],
      ['Tribe carrier', ['tribeImmunity'], 'tribe immunity wins'],
    ];
    $('#superlatives').innerHTML = `<table class="tbl"><tbody>${sup.map(([title, keys, unit]) => {
      const r = countBy(keys);
      if (!r.length || !r[0][1]) return '';
      const top = r.filter((x) => x[1] === r[0][1]).map((x) => byId(x[0])).filter(Boolean);
      return `<tr><td><b>${title}</b><div class="muted">${r[0][1]} ${unit}</div></td><td>${top.map((c) => `<span class="mini-face">${photo(c)}${esc(c.name)}</span>`).join('')}</td></tr>`;
    }).join('')}
      ${(() => {
        const pen = S.castaways.map((c) => [c, sum((App.evByC[c.id] || []).filter((e) => e.pts < 0).map((e) => e.pts))]).filter((x) => x[1] < 0).sort((a, b) => a[1] - b[1]);
        return pen.length ? `<tr><td><b>Costliest blunder</b><div class="muted">${pen[0][1]} pts in penalties</div></td><td><span class="mini-face">${photo(pen[0][0])}${esc(pen[0][0].name)}</span></td></tr>` : '';
      })()}</tbody></table>`;

    renderEdit();
    renderVotes();

    // draft report card
    $('#draft').innerHTML = `<table class="tbl"><thead><tr><th>Player</th><th>Best pick</th><th>Worst pick</th><th class="num">Alive</th></tr></thead><tbody>
      ${[...App.teams].sort((a, b) => b.result.total - a.result.total).map((t) => {
        const cs = t.result.contrib.filter((x) => byId(x.cid));
        const best = [...cs].sort((a, b) => b.pts - a.pts)[0];
        const worst = [...cs].filter((x) => x.role === 'starter').sort((a, b) => a.pts - b.pts)[0];
        const alive = [...t.picks, t.backup].filter((c) => App.ctx.alive.has(c)).length;
        const face = (x) => x ? `<span class="mini-face">${photo(byId(x.cid))}${esc(byId(x.cid).name)} <span class="muted">${x.pts}</span></span>` : '—';
        return `<tr><td><span class="swatch" style="--c:${t.color};margin-right:6px"></span><b>${esc(t.name)}</b></td><td>${face(best)}</td><td>${face(worst)}</td><td class="num">${alive}/4</td></tr>`;
      }).join('')}</tbody></table>`;
  }

  /* Votes: threat board, voting records, and who votes together. */
  function renderVotes() {
    const S = App.S, box = $('#vote-section');
    if (!box || !S.voteStats) return;
    const stats = S.voteStats;
    const alive = S.castaways.filter((c) => App.ctx.alive.has(c.id));
    const thr = threatLevels();
    // pairwise agreement: share of tribals both voted at where they wrote down the same name
    const ballots = new Map(); // tribal -> {voter: target}
    for (const v of S.votes) {
      if (!v.id || !v.target) continue;
      const k = `${v.order}|${v.voteOrder}`;
      if (!ballots.has(k)) ballots.set(k, {});
      ballots.get(k)[v.id] = v.target;
    }
    const agree = (a, b) => {
      let both = 0, same = 0;
      for (const m of ballots.values()) if (m[a] && m[b]) { both++; if (m[a] === m[b]) same++; }
      return { both, same };
    };
    const order = [...alive].sort((a, b) => (a.tribe || '').localeCompare(b.tribe || '') || a.name.localeCompare(b.name));
    const rec = [...S.castaways].filter((c) => stats[c.id].cast || stats[c.id].received)
      .sort((a, b) => (App.ctx.alive.has(b.id) - App.ctx.alive.has(a.id)) || stats[b.id].received - stats[a.id].received);
    box.innerHTML = `
      <div class="grid-2" style="margin-top:20px">
        <div class="card"><h2>Threat Board</h2><div class="sub">${S.priors?.threat?.coef ? 'How likely each remaining castaway is to be voted out at the next tribal, compared with an average castaway, from their voting record and tribe numbers (before anyone wins immunity)' : 'Not enough past-season voting data to fit the threat model'}</div><div class="chart" id="ch-threat" style="margin-top:12px"></div></div>
        <div class="card"><h2>Who Votes Together</h2><div class="sub">How often two remaining castaways wrote down the same name at tribals they both voted at. Brighter = tighter.</div><div class="scroll-x" id="ch-blocs" style="margin-top:10px"></div></div>
      </div>
      <div class="card" style="margin-top:20px"><h2>Voting Records</h2><div class="sub">Every vote cast and received this season</div>
        <div class="scroll-x" style="margin-top:10px"><table class="tbl"><thead><tr><th>Castaway</th><th class="num">Votes received</th><th class="num">Votes cast</th><th class="num">With majority</th><th>Last vote</th></tr></thead><tbody>
        ${rec.map((c) => { const st = stats[c.id]; const out = !App.ctx.alive.has(c.id);
          return `<tr style="${out ? 'opacity:.55' : ''}"><td><span class="mini-face" data-cast="${c.id}" style="cursor:pointer">${photo(c)}${esc(c.name)}</span></td><td class="num"><b>${st.received}</b></td><td class="num">${st.cast}</td><td class="num">${st.cast ? Math.round((100 * st.withMajority) / st.cast) + '%' : '—'}</td><td>${out ? '<span class="muted">out</span>' : st.cast ? (st.wrongLast ? '<span class="lock out">Wrong side</span>' : '<span class="lock alive">With majority</span>') : '—'}</td></tr>`; }).join('')}
        </tbody></table></div></div>`;
    if (S.priors?.threat?.coef) {
      SF.charts.bars($('#ch-threat'), {
        rows: [...alive].sort((a, b) => (thr[b.id] || 0) - (thr[a.id] || 0)).map((c) => ({
          label: c.name, img: photo(c), value: thr[c.id] || 0, onclick: c.id,
          sub: stats[c.id].wrongLast ? 'wrong side' : '',
          tip: `<div class='tt-title'>${esc(c.name)}</div><div class='tt-row'>Boot risk vs. average<b>${(thr[c.id] || 0).toFixed(2)}×</b></div><div class='tt-row'>Votes received<b>${stats[c.id].received}</b></div><div class='tt-row'>Last vote<b>${stats[c.id].cast ? (stats[c.id].wrongLast ? 'Wrong side' : 'With majority') : '—'}</b></div><div class='tt-row'>Original tribe still in<b>${alive.filter((x) => x.tribe === c.tribe).length} of ${alive.length}</b></div>`,
        })),
        valueFmt: (v) => v.toFixed(2) + '×', color: SF.charts.SERIES[1],
      });
    }
    $('#ch-blocs').innerHTML = `<table class="heat"><thead><tr><th></th>${order.map((c) => `<th title="${esc(c.name)}">${esc(c.name.slice(0, 3))}</th>`).join('')}</tr></thead><tbody>
      ${order.map((a) => `<tr><td class="left"><span class="mini-face">${photo(a)}${esc(a.name)}</span></td>${order.map((b) => {
        if (a.id === b.id) return '<td class="blank"></td>';
        const { both, same } = agree(a.id, b.id);
        if (!both) return `<td class="blank muted" data-tip="${esc(`<div class='tt-title'>${esc(a.name)} &amp; ${esc(b.name)}</div><div class='tt-row'>Never voted at the same tribal</div>`)}">–</td>`;
        const p = same / both;
        return `<td style="background:${SF.charts.seqColor(p)};color:${p > 0.5 ? '#fff' : 'var(--text)'}" data-tip="${esc(`<div class='tt-title'>${esc(a.name)} &amp; ${esc(b.name)}</div><div class='tt-row'>Same vote<b>${same} of ${both}</b></div>`)}">${Math.round(p * 100)}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table>`;
    SF.charts.bindTips(box);
  }

  /* The edit: who the show gives confessionals to. */
  function renderEdit() {
    const S = App.S, box = $('#edit-section');
    if (!box) return;
    if (!S.confessionals?.length) {
      box.innerHTML = `<div class="card" style="margin-top:20px"><h2>The Edit</h2><div class="sub">No confessional counts for this season in the survivoR dataset yet.</div></div>`;
      return;
    }
    const eps = Array.from({ length: S.confThrough }, (_, i) => i + 1);
    const conf = new Map(S.confessionals.map((x) => [`${x.id}|${x.ep}`, x]));
    const total = (id) => sum(S.confessionals.filter((x) => x.id === id).map((x) => x.n));
    const alive = (c) => App.ctx.alive.has(c.id) || c.finalist;
    const rows = [...S.castaways].sort((a, b) =>
      (alive(b) - alive(a)) || (alive(a) ? (S.edit[b.id] || 0) - (S.edit[a.id] || 0) : (b.elimEp || 0) - (a.elimEp || 0)));
    const lag = S.confThrough < S.lastEp ? ` Episode ${S.confThrough + 1}${S.lastEp > S.confThrough + 1 ? `–${S.lastEp}` : ''} isn't in the confessional data yet.` : '';
    box.innerHTML = `
      <div class="card" style="margin-top:20px"><h2>The Edit</h2>
        <div class="sub">Confessionals per episode. Brighter blue = a bigger share of that episode's confessionals than the average castaway. "Edit" is that share averaged over the season (1.0× = average).${lag}</div>
        <div class="scroll-x" id="ch-edit" style="margin-top:10px"><table class="heat"><thead><tr><th></th>${eps.map((e) => `<th>E${e}</th>`).join('')}<th>Total</th><th>Edit</th></tr></thead><tbody>
        ${rows.map((c) => {
          const own = owners(c.id).map((o) => o.t.name).join(', ');
          return `<tr class="${alive(c) ? '' : 'gone'}"><td class="left"><span class="mini-face" data-cast="${c.id}" style="cursor:pointer">${photo(c)}${esc(c.name)}</span>${own ? ` <span class="muted" style="font-weight:500">${esc(own)}</span>` : ''}</td>
          ${eps.map((e) => {
            const x = conf.get(`${c.id}|${e}`);
            if (!x) return `<td class="blank"></td>`;
            const sh = S.editShare[`${c.id}|${e}`] ?? 0;
            const p = Math.min(1, sh / 2.5);
            return `<td style="background:${SF.charts.seqColor(p)};color:${p > 0.5 ? '#fff' : 'var(--text)'}" data-tip="${esc(`<div class='tt-title'>${esc(c.name)} · Episode ${e}</div><div class='tt-row'>Confessionals<b>${x.n}</b></div><div class='tt-row'>Time on camera${x.modeled ? ' (est.)' : ''}<b>${fmtSecs(x.secs)}</b></div><div class='tt-row'>vs. average castaway<b>${sh.toFixed(2)}×</b></div>`)}">${x.n}</td>`;
          }).join('')}
          <td class="tot"><b>${total(c.id)}</b></td><td class="tot"><b>${(S.edit[c.id] ?? 1).toFixed(2)}×</b></td></tr>`;
        }).join('')}</tbody></table></div>
      </div>
      <div class="grid-2" style="margin-top:20px">
        <div class="card"><h2>Edit by Team</h2><div class="sub">Confessionals by the castaways each player owns (starters, plus the backup once active)</div><div class="chart" id="ch-edit-team" style="margin-top:12px"></div></div>
        <div class="card"><h2>The Winner's Edit</h2><div class="sub">Remaining castaways by edit. Past winners usually had one of the biggest edits${App.sim?.editBeta ? ', so it feeds the win odds' : ''}.</div><div class="chart" id="ch-edit-alive" style="margin-top:12px"></div></div>
      </div>`;
    SF.charts.bindTips($('#ch-edit'));
    const teamConf = App.teams.map((t) => {
      let n = 0;
      for (const x of S.confessionals) {
        if ((t.picks || []).includes(x.id)) n += x.n;
        else if (x.id === t.backup && t.result.activeFrom != null && x.ep >= t.result.activeFrom) n += x.n;
      }
      return { t, n };
    }).sort((a, b) => b.n - a.n);
    SF.charts.bars($('#ch-edit-team'), {
      rows: teamConf.map(({ t, n }) => ({ label: t.name, value: n, color: t.color })),
      valueFmt: (v) => String(v),
    });
    const remaining = S.castaways.filter((c) => App.ctx.alive.has(c.id)).sort((a, b) => (S.edit[b.id] || 0) - (S.edit[a.id] || 0));
    SF.charts.bars($('#ch-edit-alive'), {
      rows: remaining.map((c) => ({
        label: c.name, img: photo(c), value: S.edit[c.id] || 0, onclick: c.id,
        sub: App.sim ? `${fmtPct(App.sim.castWin[c.id] || 0)} to win` : '',
      })),
      valueFmt: (v) => v.toFixed(2) + '×', color: SF.charts.SERIES[3],
    });
  }

  /* ================= episode log ================= */
  /* "Maggie 7 · Jelly 1 · Devin 1" for each vote that episode (revotes listed separately). */
  function voteTally(ep) {
    const groups = new Map();
    for (const v of App.S.votes) {
      if (v.ep !== ep || !v.target) continue;
      const k = `${v.order}|${v.voteOrder}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(v);
    }
    return [...groups.entries()].sort().map(([k, list]) => {
      const n = {};
      for (const v of list) n[v.target] = (n[v.target] || 0) + 1;
      const parts = Object.entries(n).sort((a, b) => b[1] - a[1]).map(([id, c]) => {
        const voters = list.filter((v) => v.target === id).map((v) => byId(v.id)?.name).filter(Boolean).join(', ');
        return `<span class="chip" title="${esc('Voted by ' + voters)}">${esc(byId(id)?.name || '?')} <b>${c}</b>${list.some((v) => v.target === id && v.nullified) ? ' (nullified)' : ''}</span>`;
      }).join('');
      return `<div>${k.endsWith('|1') ? '' : '<span class="muted">Revote: </span>'}${parts}</div>`;
    }).join('');
  }

  /* Relative boot risk at the next post-merge tribal for each castaway still in, from the fitted vote model
   * (1.0× = average). Ignores who'll win immunity. */
  function threatLevels() {
    const S = App.S, T = S.priors?.threat?.coef;
    if (!T || !S.voteStats) return {};
    const alive = S.castaways.filter((c) => App.ctx.alive.has(c.id));
    const n = {};
    for (const c of alive) n[c.tribe] = (n[c.tribe] || 0) + 1;
    const w = alive.map((c) => { const st = S.voteStats[c.id]; return Math.exp(T[0] * st.received + T[1] * (st.wrongLast ? 1 : 0) + T[2] * n[c.tribe] / alive.length); });
    const mean = w.reduce((a, b) => a + b, 0) / Math.max(1, w.length);
    return Object.fromEntries(alive.map((c, i) => [c.id, w[i] / mean]));
  }

  function renderEpisodes() {
    const S = App.S, el = $('#view-episodes');
    const evByEp = SF.util.groupBy(App.events, (e) => e.ep);
    const face = (c, extra = '') => c ? `<span class="mini-face">${photo(c)}${esc(c.name)}${extra}</span>` : '';
    const cards = [...S.episodes].reverse().map((E) => {
      const e = E.ep;
      const evs = evByEp.get(e) || [];
      const boots = S.castaways.filter((c) => c.elimEp === e).sort((a, b) => (a.order || 0) - (b.order || 0));
      const winners = (key) => [...new Set(evs.filter((x) => x.key === key).map((x) => x.cid))].map(byId).filter(Boolean);
      const tribeWins = (flag) => [...new Set(S.challenges.filter((x) => x.ep === e && x[flag]).map((x) => x.tribe))];
      const advLines = evs.filter((x) => ['findIdol', 'findAdvantage', 'playIdol', 'playAdvantage', 'votedOutIdol', 'votedOutAdvantage'].includes(x.key))
        .map((x) => `<div>${face(byId(x.cid))}<span class="muted">${esc(RULE[x.key].label)}${x.note ? ' — ' + esc(x.note) : ''}</span></div>`).join('');
      const journeys = winners('journey');
      const fire = winners('winsFire');
      const finale = ['place1', 'place2', 'place3'].flatMap((k) => winners(k).map((c) => face(c, ` <span class="muted">(${RULE[k].label})</span>`))).join('');
      const teamPts = [...App.teams].map((t) => ({ t, v: t.result.byEp[e] || 0 })).sort((a, b) => b.v - a.v);
      const sect = (title, body) => body ? `<div class="ep-section"><h4>${title}</h4>${body}</div>` : '';
      const tribeImm = tribeWins('wTI'), tribeRew = tribeWins('wTR');
      return `<div class="ep-card">
        <div class="ep-num"><small>Episode</small>${e}<small style="margin-top:6px">${fmtDate(E.date)}</small></div>
        <div>
          <div class="ep-title">${esc(E.title || '')}${e === App.ctx.mergeEp ? ' <span class="lock win">MERGE</span>' : ''}</div>
          <div class="muted">${E.viewers ? (E.viewers / 1e6).toFixed(2) + 'M viewers' : ''}${E.imdb ? ' · IMDb ' + E.imdb : ''}</div>
          ${sect('Left the game', boots.map((c) => `<span class="boot">${photo(c)}<span><b>${esc(c.name)}</b><small>${esc(c.result || '')}</small></span></span>`).join(''))}
          ${sect('Immunity', [tribeImm.length ? `<span class="chip">Tribe: ${tribeImm.map(esc).join(', ')}</span>` : '', winners('indivImmunity').map((c) => face(c)).join('')].join(''))}
          ${sect('Reward', [tribeRew.length ? `<span class="chip">Tribe: ${tribeRew.map(esc).join(', ')}</span>` : '', winners('indivReward').map((c) => face(c)).join('')].join(''))}
          ${sect('The vote', voteTally(e))}
          ${sect('Idols & advantages', advLines)}
          ${sect('Journeys', journeys.map((c) => face(c)).join(''))}
          ${sect('Fire-making', fire.map((c) => face(c, ' 🔥')).join(''))}
          ${sect('Final tribal council', finale)}
          ${App.teams.length ? sect('Fantasy points', teamPts.map(({ t, v }) => `<span class="chip" style="border-left:3px solid ${t.color}">${esc(t.name)} <b>${signed(v)}</b></span>`).join('')) : ''}
        </div></div>`;
    }).join('');
    el.innerHTML = `<div class="section-head"><h2 class="section-title">Episode Log</h2><span class="muted">Everything that scored, episode by episode</span></div><div class="stack">${cards || '<div class="empty">No episodes have aired yet.</div>'}</div>`;
  }

  /* ================= setup ================= */
  function castOptions(selected) {
    const list = [...App.S.castaways].sort((a, b) => a.name.localeCompare(b.name));
    return `<option value="">— choose —</option>` + list.map((c) =>
      `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}${c.last && c.last !== c.name ? ' ' + esc(c.last) : ''}${c.elimEp != null ? ` (out Ep ${c.elimEp})` : ''}</option>`).join('');
  }

  function adjTargetOptions(a) {
    const players = App.league.players.map((p, i) => `<option value="p:${i}" ${a.team === i ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    const cast = [...App.S.castaways].sort((x, y) => x.name.localeCompare(y.name)).map((c) =>
      `<option value="c:${c.id}" ${a.cid === c.id ? 'selected' : ''}>${esc(c.name)}${c.last && c.last !== c.name ? ' ' + esc(c.last) : ''}</option>`).join('');
    return `<option value="">— choose a castaway or player —</option><optgroup label="Players (adds to their total)">${players}</optgroup><optgroup label="Castaways">${cast}</optgroup>`;
  }

  /* Plain-language check of what an adjustment will do, so nothing is silently ignored. */
  function adjStatus(a) {
    const pts = Number(a.pts);
    const warn = (t) => `<span class="warnline">⚠ ${esc(t)}</span>`;
    if (a.team == null && !a.cid) return warn('Not counted yet — choose who it applies to.');
    if (!pts) return warn('Not counted yet — enter a points value.');
    const nEps = Math.max(1, App.S.lastEp);
    const ep = Number(a.ep) || nEps;
    if (a.team != null) {
      const p = App.league.players[a.team];
      return p ? `<span class="ok">✓ ${signed(pts)} to ${esc(p.name)} in Ep ${Math.min(ep, nEps)}</span>` : warn('That player is no longer in the league.');
    }
    const c = byId(a.cid);
    if (!c) return warn('That castaway is not in this season.');
    const hits = [], misses = [];
    for (const t of App.teams) {
      if ((t.picks || []).includes(a.cid)) hits.push(t.name);
      else if (t.backup === a.cid) {
        if (t.result.activeFrom != null && ep >= t.result.activeFrom) hits.push(t.name + ' (backup)');
        else misses.push(t.result.voided ? `${t.name}'s backup is void` : `${t.name}'s backup isn't active${t.result.activeFrom != null ? ` until Ep ${t.result.activeFrom}` : ' yet'}`);
      }
    }
    if (!hits.length) return warn(`${c.name}'s points change, but no player's score does: ${misses.length ? misses.join('; ') : 'nobody drafted them'}.`);
    return `<span class="ok">✓ ${signed(pts)} to ${esc(c.name)} — counts for ${esc(hits.join(', '))}</span>${misses.length ? ` <span class="muted">(${esc(misses.join('; '))})</span>` : ''}`;
  }
  function refreshAdjStatus() {
    App.league.adjustments.forEach((a, i) => {
      const el = document.querySelector(`[data-adj-status="${i}"]`);
      if (el) el.innerHTML = adjStatus(a);
    });
  }

  function renderSetup() {
    const S = App.S, L = App.league, el = $('#view-setup');
    const seasonOpts = [`<option value="auto" ${L.season === 'auto' ? 'selected' : ''}>Current season (auto) — ${esc(App.seasons[0]?.name || '')}</option>`]
      .concat(App.seasons.map((s) => `<option value="${s.vs}" ${L.season === s.vs ? 'selected' : ''}>${esc(s.name)} (${s.vs})</option>`)).join('');
    const pickCell = (pi, slot, val) => {
      const c = byId(val);
      return `<label class="field">${slot === 'backup' ? 'Backup' : `Pick ${slot + 1}`}
        <div class="pick-select" data-p="${pi}" data-slot="${slot}" style="--tc:${tribeColor(c)}">${c ? photo(c) : `<img src="${SF.util.avatarSVG('?', '#333')}" alt="">`}
        <select data-p="${pi}" data-slot="${slot}">${castOptions(val)}</select></div></label>`;
    };
    const dupWarn = (p) => {
      const all = [...p.picks, p.backup].filter(Boolean);
      return new Set(all).size !== all.length ? `<div class="warnline">⚠ The same castaway is picked twice on this team.</div>` : '';
    };
    const totalEpsAuto = S.finished ? S.lastEp : Math.max(S.priors?.episodes || 13, S.lastEp + 1);
    const ro = canEdit() ? '' : 'disabled';
    el.innerHTML = `
      <div class="stack">
      ${accountCard()}
      <fieldset class="plain" ${ro}>
      <div class="stack">
      <div class="card">
        <h2>League</h2>
        <div class="form-grid" style="margin-top:12px">
          <label class="field">League name<input id="lg-name" value="${esc(L.name)}"></label>
          <label class="field">Season<select id="lg-season">${seasonOpts}</select></label>
        </div>
        <div class="muted" style="margin-top:8px">"Current season (auto)" always follows the newest season in the survivoR dataset. Picking a past season is handy for testing — odds become exact once a season is over.</div>
      </div>

      <div class="card">
        <div class="row"><h2>Players &amp; Picks</h2><span class="spacer"></span>
          <span class="muted">Players</span>
          <div class="stepper"><button id="pl-minus" aria-label="Remove player">−</button><span>${L.players.length}</span><button id="pl-plus" aria-label="Add player">+</button></div></div>
        <div class="sub">Each player drafts three castaways plus one backup. If a starter has already left the game when the merge happens, the backup joins at the merge. If all three starters make the merge, the backup is void.</div>
        <div id="players">${L.players.map((p, i) => `
          <div class="player-row">
            <div class="pnum">${i + 1}</div>
            <label class="field">Name<input data-name="${i}" value="${esc(p.name)}"></label>
            ${[0, 1, 2].map((k) => pickCell(i, k, p.picks[k])).join('')}
            ${pickCell(i, 'backup', p.backup)}
            <button class="btn ghost small" data-del="${i}" title="Remove ${esc(p.name)}" style="align-self:end;height:38px">✕</button>
          </div>${dupWarn(p)}`).join('')}</div>
      </div>

      <div class="grid-2">
        <div class="card score-table">
          <div class="row"><h2>Scoring</h2><span class="spacer"></span><button class="btn ghost small" id="sc-reset">Reset to defaults</button></div>
          <table class="tbl" style="margin-top:8px"><tbody>${RULES.map((r) => `<tr><td>${esc(r.label)}</td><td class="num"><input type="number" step="1" data-score="${r.key}" value="${L.scoring[r.key]}"></td></tr>`).join('')}</tbody></table>
        </div>
        <div class="stack">
          <div class="card">
            <h2>Projection Settings</h2>
            <div class="form-grid" style="margin-top:10px">
              <label class="field">Episodes in the season<input type="number" id="set-eps" min="1" max="20" placeholder="${totalEpsAuto}" value="${L.settings.totalEpisodes || ''}"></label>
              <label class="field">Merge at (players left)<input type="number" id="set-merge" min="4" max="20" placeholder="${S.priors?.mergeSize || 12}" value="${L.settings.mergeAt || ''}" ${App.ctx.mergeEp != null ? 'disabled title="Already merged"' : ''}></label>
            </div>
            <div class="muted" style="margin-top:8px">Leave blank to use values learned from recent seasons (${S.priors?.episodes || 13} episodes, merge at ${S.priors?.mergeSize || 12}).</div>
          </div>
          <div class="card">
            <div class="row"><h2>Manual Adjustments</h2><span class="spacer"></span><button class="btn ghost small" id="adj-add">+ Add</button></div>
            <div class="sub">For anything the dataset misses or your league rules differently. Aim it at a castaway (it counts for whoever has them active) or straight at a player.</div>
            <div id="adjs" style="margin-top:10px">${L.adjustments.map((a, i) => `
              <div class="adj">
                <label class="field">Applies to<select data-adj="${i}" data-f="target">${adjTargetOptions(a)}</select></label>
                <div class="adj-nums">
                  <label class="field">Episode<input data-adj="${i}" data-f="ep" type="number" min="1" value="${a.ep || ''}"></label>
                  <label class="field">Points<input data-adj="${i}" data-f="pts" type="number" step="1" value="${a.pts || ''}" placeholder="e.g. 5 or -3"></label>
                  <label class="field adj-note">Note<input data-adj="${i}" data-f="note" value="${esc(a.note || '')}" placeholder="Why?"></label>
                  <button class="btn ghost small" data-adj-del="${i}" title="Remove adjustment">✕</button>
                </div>
                <div class="adj-status" data-adj-status="${i}">${adjStatus(a)}</div>
              </div>`).join('') || '<div class="muted">No adjustments.</div>'}</div>
          </div>
          ${App.mode === 'local' ? `<div class="card">
            <h2>Share &amp; Back Up</h2>
            <div class="sub">This league is saved in this browser only.${SF.cloud.enabled ? ' Sign in as commissioner above to publish it with a permanent link anyone can open.' : ''} You can also send a one-off link that carries the whole league, or save it as a file.</div>
            <div class="row" style="margin-top:12px">
              <button class="btn" id="share">Copy share link</button>
              <button class="btn ghost" id="export">Export league.json</button>
              <label class="btn ghost" style="display:inline-block">Import<input type="file" id="import" accept="application/json,.json" hidden></label>
              <button class="btn danger" id="reset">Reset league</button>
            </div>
          </div>` : ''}
        </div>
      </div></div></fieldset></div>`;
    bindSetup();
    bindAccount();
  }

  /* ================= commissioner account ================= */
  function accountCard() {
    if (!SF.cloud.enabled) {
      return `<div class="card acct"><div class="row"><h2>Commissioner Account</h2></div>
        <div class="sub">Accounts are switched off on this copy of the site, so the league below is saved in this browser only. To turn on sign-in and permanent league links, add your Supabase keys to <code>config.js</code> (see the README).</div></div>`;
    }
    const msg = App.authMsg ? `<div class="auth-msg">${esc(App.authMsg)}</div>` : '';
    if (App.recovery && App.user) {
      return `<div class="card acct"><h2>Choose a New Password</h2>
        <form id="pw-form" class="auth-form"><label class="field">New password<input type="password" id="pw-new" minlength="6" autocomplete="new-password" required></label>
        <button class="btn" type="submit">Save password</button></form>${msg}</div>`;
    }
    if (!App.user) {
      const viewing = App.mode === 'viewer' ? `<div class="sub" style="margin-bottom:10px">You're viewing <b>${esc(App.league.name)}</b>. Only its commissioner can change it — if that's you, sign in.</div>` : '';
      return `<div class="card acct"><h2>Commissioner Sign In</h2>
        ${viewing}
        <div class="sub">Only the commissioner needs an account. Everyone else just opens the league link — no sign-up.</div>
        <form id="auth-form" class="auth-form">
          <label class="field">Email<input type="email" id="auth-email" autocomplete="email" required></label>
          <label class="field">Password<input type="password" id="auth-pw" autocomplete="current-password" minlength="6" required></label>
          <button class="btn" type="submit" data-act="in">Sign in</button>
          <button class="btn ghost" type="button" data-act="up">Create account</button>
          <button class="btn ghost small linkish" type="button" data-act="reset">Forgot password?</button>
        </form>${msg}</div>`;
    }
    const leagues = App.myLeagues.length
      ? `<div class="league-list">${App.myLeagues.map((l) => `<a class="league-item ${l.code === App.code ? 'current' : ''}" href="${esc(SF.cloud.shareUrl(l.code))}">
          <b>${esc(l.name)}</b><span class="muted">${l.code === App.code ? 'open now' : 'updated ' + fmtDate(l.updated_at)}</span></a>`).join('')}</div>`
      : `<div class="muted">You haven't published a league yet.</div>`;
    let status = '';
    if (App.mode === 'owner') {
      const url = SF.cloud.shareUrl(App.code);
      status = `<div class="owner-box">
        <div class="row"><span class="lock win">👑 You're the commissioner</span><span id="save-state">${saveStateHTML()}</span></div>
        <div class="sub" style="margin-top:8px">Edits below save automatically. Send this link to your league — they can watch standings and odds but can't change anything:</div>
        <div class="row" style="margin-top:8px"><input id="share-url" readonly value="${esc(url)}" style="flex:1;min-width:220px"><button class="btn" id="copy-url">Copy link</button></div>
        <div class="row" style="margin-top:10px"><button class="btn ghost small" id="new-league">+ New league</button><button class="btn danger small" id="del-league">Delete this league</button></div></div>`;
    } else if (App.mode === 'local') {
      status = `<div class="owner-box"><div class="sub">The league below is only in this browser. Publish it to get a permanent link for your league-mates.</div>
        <div class="row" style="margin-top:10px"><button class="btn" id="publish">Publish this league</button><button class="btn ghost" id="new-league">Start a blank league</button></div></div>`;
    } else {
      status = `<div class="owner-box"><div class="sub">You're viewing <b>${esc(App.league.name)}</b>, which belongs to another commissioner, so it's read-only for you.</div>
        <div class="row" style="margin-top:10px"><button class="btn ghost" id="new-league">+ New league of my own</button></div></div>`;
    }
    return `<div class="card acct">
      <div class="row"><h2>Commissioner</h2><span class="spacer"></span><span class="muted">${esc(App.user.email || '')}</span><button class="btn ghost small" id="sign-out">Sign out</button></div>
      ${status}
      <h4 class="mini-h">Your leagues</h4>${leagues}${msg}</div>`;
  }

  function freshLeague() {
    const L = normalizeLeague({ name: 'New Survivor League', season: 'auto', players: [0, 1, 2, 3].map(blankPlayer) });
    return L;
  }

  async function publishLeague(L) {
    try {
      const code = await SF.cloud.createLeague({ ...L, demo: false });
      location.href = SF.cloud.shareUrl(code) + '#setup';
    } catch (e) { App.authMsg = e.message; renderSetup(); }
  }

  function bindAccount() {
    const say = (m) => { App.authMsg = m; renderSetup(); };
    const form = $('#auth-form');
    if (form) {
      const creds = () => ({ email: $('#auth-email').value.trim(), pw: $('#auth-pw').value });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const { email, pw } = creds();
        try { await SF.cloud.signIn(email, pw); App.authMsg = ''; } catch (err) { say(err.message); }
      });
      form.querySelector('[data-act=up]').addEventListener('click', async () => {
        const { email, pw } = creds();
        if (!email || pw.length < 6) return say('Enter an email and a password of at least 6 characters.');
        try {
          const r = await SF.cloud.signUp(email, pw);
          say(r.session ? '' : `Check ${email} for a confirmation link, then sign in here.`);
        } catch (err) { say(err.message); }
      });
      form.querySelector('[data-act=reset]').addEventListener('click', async () => {
        const { email } = creds();
        if (!email) return say('Type your email first, then click "Forgot password?".');
        try { await SF.cloud.resetPassword(email); say(`Password reset link sent to ${email}.`); } catch (err) { say(err.message); }
      });
    }
    const pwf = $('#pw-form');
    if (pwf) pwf.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await SF.cloud.setPassword($('#pw-new').value); App.recovery = false; say('Password updated.'); } catch (err) { say(err.message); }
    });
    $('#sign-out')?.addEventListener('click', async () => { await SF.cloud.signOut(); });
    $('#copy-url')?.addEventListener('click', async () => {
      const inp = $('#share-url');
      try { await navigator.clipboard.writeText(inp.value); toast('League link copied'); } catch { inp.select(); document.execCommand('copy'); toast('League link copied'); }
    });
    $('#publish')?.addEventListener('click', () => publishLeague(App.league));
    $('#new-league')?.addEventListener('click', () => {
      if (!confirm('Create a new, empty league? You can switch back to this one from "Your leagues".')) return;
      publishLeague(freshLeague());
    });
    $('#del-league')?.addEventListener('click', async () => {
      if (!confirm(`Permanently delete "${App.league.name}"? Its link will stop working for everyone. This cannot be undone.`)) return;
      try { await SF.cloud.deleteLeague(App.code); location.href = location.pathname; } catch (e) { say(e.message); }
    });
  }

  const commit = debounce(() => { saveLeague(); recompute(); renderHeader(); refreshAdjStatus(); runSimQuiet(); }, 350);
  function runSimQuiet() { App.sim = null; clearTimeout(runSimQuiet.t); runSimQuiet.t = setTimeout(runSim, 400); }
  function touched() { App.league.demo = false; commit(); }

  function bindSetup() {
    const L = App.league, el = $('#view-setup');
    if (!canEdit()) return;
    $('#lg-name').addEventListener('input', (e) => { L.name = e.target.value || 'Survivor Fantasy League'; touched(); });
    $('#lg-season').addEventListener('change', async (e) => {
      L.season = e.target.value; L.demo = false; saveLeague();
      await loadData(L.season, false);
    });
    $('#pl-plus').addEventListener('click', () => { if (L.players.length < 20) { L.players.push(blankPlayer(L.players.length)); touched(); recompute(); renderSetup(); } });
    $('#pl-minus').addEventListener('click', () => { if (L.players.length > 1) { L.players.pop(); const gone = L.players.length; L.adjustments = L.adjustments.filter((a) => a.team !== gone); touched(); recompute(); renderSetup(); } });
    $$('[data-del]', el).forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.del);
      if (L.players.length <= 1) return;
      if (!confirm(`Remove ${L.players[i].name} from the league?`)) return;
      L.players.splice(i, 1);
      L.adjustments = L.adjustments.filter((a) => a.team !== i).map((a) => (a.team > i ? { ...a, team: a.team - 1 } : a));
      touched(); recompute(); renderSetup();
    }));
    $$('[data-name]', el).forEach((inp) => inp.addEventListener('input', () => { L.players[Number(inp.dataset.name)].name = inp.value; touched(); }));
    $$('select[data-p]', el).forEach((sel) => sel.addEventListener('change', () => {
      const p = L.players[Number(sel.dataset.p)];
      const slot = sel.dataset.slot;
      if (slot === 'backup') p.backup = sel.value || null; else p.picks[Number(slot)] = sel.value || null;
      touched(); recompute(); renderSetup();
    }));
    $$('[data-score]', el).forEach((inp) => inp.addEventListener('input', () => { L.scoring[inp.dataset.score] = Number(inp.value) || 0; touched(); }));
    $('#sc-reset').addEventListener('click', () => { L.scoring = SF.scoring.defaults(); touched(); renderSetup(); });
    $('#set-eps').addEventListener('change', (e) => { L.settings.totalEpisodes = Number(e.target.value) || null; touched(); });
    $('#set-merge').addEventListener('change', (e) => { L.settings.mergeAt = Number(e.target.value) || null; touched(); });
    $('#adj-add').addEventListener('click', () => { L.adjustments.push({ cid: null, team: null, ep: App.S.lastEp || 1, pts: 0, note: '' }); saveLeague(); renderSetup(); });
    $$('[data-adj]', el).forEach((inp) => inp.addEventListener(inp.tagName === 'SELECT' ? 'change' : 'input', () => {
      const a = L.adjustments[Number(inp.dataset.adj)];
      const f = inp.dataset.f;
      if (f === 'target') {
        const [kind, val] = (inp.value || ':').split(':');
        a.cid = kind === 'c' ? val : null;
        a.team = kind === 'p' ? Number(val) : null;
        App.league.demo = false; saveLeague(); recompute(); refreshAdjStatus(); runSimQuiet();
        return;
      }
      a[f] = f === 'ep' || f === 'pts' ? Number(inp.value) || 0 : inp.value || null;
      touched();
    }));
    $$('[data-adj-del]', el).forEach((b) => b.addEventListener('click', () => { L.adjustments.splice(Number(b.dataset.adjDel), 1); touched(); renderSetup(); }));
    if (App.mode !== 'local') return;
    $('#share').addEventListener('click', async () => {
      const url = `${location.href.split('#')[0]}#league=${b64e(JSON.stringify(L))}`;
      try { await navigator.clipboard.writeText(url); toast('Share link copied to clipboard'); }
      catch { prompt('Copy this link:', url); }
    });
    $('#export').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(L, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'league.json'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('#import').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const next = normalizeLeague(JSON.parse(await f.text()));
        const seasonChanged = next.season !== App.league.season;
        App.league = next; saveLeague();
        if (seasonChanged) await loadData(next.season, false); else { recompute(); renderAll(); runSim(); }
        toast('League imported');
      } catch (err) { alert('That file is not a valid league export.'); }
    });
    $('#reset').addEventListener('click', () => {
      if (!confirm('Reset the league to the demo? Your players and picks will be cleared from this browser.')) return;
      App.league = demoLeague(App.S); saveLeague(); recompute(); renderAll(); runSim();
    });
  }

  /* ================= rules ================= */
  function renderRules() {
    const L = App.league, el = $('#view-rules');
    const cats = CATEGORIES.filter((c) => c.key !== 'adjustments');
    el.innerHTML = `<div class="grid-2">
      <div class="card"><h2>Scoring</h2><div class="sub">Current league values (edit in League Setup)</div>
        ${cats.map((cat) => `<h4 style="margin:16px 0 4px;font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:var(--text-2)"><span class="swatch" style="--c:${CAT_COLORS[cat.key]};margin-right:6px"></span>${cat.label}</h4>
          <table class="tbl"><tbody>${RULES.filter((r) => r.cat === cat.key).map((r) => `<tr><td>${esc(r.label)}</td><td class="num"><b>${signed(L.scoring[r.key])}</b></td></tr>`).join('')}</tbody></table>`).join('')}
      </div>
      <div class="stack">
        <div class="card"><h2>Rosters &amp; the Backup</h2>
          <ul>
            <li>Every player drafts <b>three castaways</b> and <b>one backup</b>. The number of players is adjustable in League Setup.</li>
            <li>Starters score from day one until they leave the game. Points they banked before leaving stay on the board.</li>
            <li>The backup is decided <b>at the merge</b>:
              <ul><li>If one of the three starters has already been voted off (or left) before the merge, the backup joins at the merge episode and counts from then on, including the Makes Merge bonus if they made it.</li>
              <li>If <b>all three starters are still in the game at the merge</b>, the backup is <b>void</b> for the rest of the season — later boots don't bring them in.</li></ul></li>
            <li>Only one substitution happens. Points the backup earns before joining, or while void, don't count.</li>
            <li>"Play Idol" earns the base points plus one per vote that the idol negates. The points go to the castaway who played it, even if they played it for someone else.</li>
          </ul></div>
        <div class="card"><h2>How Events Are Read from the Data</h2>
          <ul class="muted">
            <li><b>Tribe vs. individual</b> challenges come from the survivoR challenge flags. Team immunity after the merge counts as individual immunity; team rewards count as tribe rewards.</li>
            <li><b>Episode survived</b>: +1 for every aired episode a castaway is still in the game at the end of.</li>
            <li><b>Makes merge</b>: anyone who played in the merged tribe.</li>
            <li><b>Idols vs. advantages</b>: hidden immunity idols score as idols; everything else (extra votes, steal-a-vote, nullifiers…) scores as an advantage.</li>
            <li><b>Quit</b> applies when a castaway's result is a quit. <b>Lost vote</b> comes from journeys and vote records.</li>
            <li>Data lags the broadcast by a few days. If something is missing or you rule differently, use Manual Adjustments.</li>
          </ul></div>
      </div></div>`;
  }

  /* ================= plumbing ================= */
  const RENDER = { standings: renderStandings, castaways: renderCastaways, odds: renderOdds, analytics: renderAnalytics, episodes: renderEpisodes, setup: renderSetup, rules: renderRules };
  function renderActive() {
    if (!App.S) return;
    // never rebuild the setup form underneath someone typing
    if (App.tab === 'setup' && $('#view-setup').innerHTML && document.activeElement && $('#view-setup').contains(document.activeElement)) return;
    RENDER[App.tab]();
  }
  function renderAll() { renderHeader(); renderActive(); }

  function setTab(tab) {
    App.tab = tab;
    $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $$('.view').forEach((v) => (v.hidden = v.id !== `view-${tab}`));
    if (history.replaceState) history.replaceState(null, '', `#${tab}`);
    renderActive();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2600);
  }

  async function loadData(season, force) {
    const firstLoad = !App.S;
    if (firstLoad) $('#loading').hidden = false;
    else toast(force ? 'Refreshing data…' : 'Loading season…');
    try {
      const r = await SF.data.load({ season, force, onStatus: (t) => ($('#loading-text').textContent = t) });
      App.S = r.slice; App.seasons = r.seasons; App.meta = r;
      if (!App.league) { App.league = demoLeague(App.S); saveLeague(); }
      $('#loading-text').textContent = 'Finding castaway photos…';
      await Promise.race([SF.photos.load(App.S), new Promise((res) => setTimeout(res, 6000))]);
      recompute();
      $('#loading').hidden = true;
      $$('.view').forEach((v) => (v.hidden = v.id !== `view-${App.tab}`));
      renderAll();
      if (!firstLoad) toast(force ? 'Data refreshed' : `Loaded ${App.S.name}`);
      runSim();
    } catch (err) {
      console.error(err);
      $('#loading').hidden = false;
      $('#loading').innerHTML = `<div class="banner error">Couldn't reach the survivoR API (${esc(err.message)}). Check your connection and <button class="btn small" onclick="location.reload()">try again</button></div>`;
    }
  }

  async function init() {
    $$('#tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
    $('#refresh-btn').addEventListener('click', () => loadData(App.league?.season || 'auto', true));
    $('#modal-close').addEventListener('click', () => ($('#modal').hidden = true));
    $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') $('#modal').hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#modal').hidden = true; });
    document.addEventListener('click', (e) => {
      const g = e.target.closest('[data-goto]');
      if (g) return setTab(g.dataset.goto);
      const c = e.target.closest('[data-cast]') || e.target.closest('.hbar[data-click]');
      if (c) openCastaway(c.dataset.cast || c.dataset.click);
    });
    window.addEventListener('resize', debounce(() => { if (['analytics'].includes(App.tab)) renderActive(); App.S && App.ctx && renderHeader(); }, 200));

    // Keep only the tab bar pinned when scrolling: the header slides up by its own height minus the tabs.
    const pinTabs = () => { const h = document.querySelector('.hero'); if (h) h.style.top = `-${h.offsetHeight - $('#tabs').offsetHeight}px`; };
    pinTabs();
    window.addEventListener('resize', debounce(pinTabs, 100));
    if (window.ResizeObserver) new ResizeObserver(pinTabs).observe(document.querySelector('.hero-inner'));

    window.addEventListener('hashchange', () => {
      const t = location.hash.replace('#', '');
      if (RENDER[t] && t !== App.tab) setTab(t);
    });
    App.user = await SF.cloud.user().catch(() => null);
    const code = new URLSearchParams(location.search).get('league');
    if (code && SF.cloud.enabled) {
      $('#loading-text').textContent = 'Opening league…';
      try {
        const row = await SF.cloud.getLeague(code);
        if (row) {
          App.league = normalizeLeague(row.data);
          App.code = row.code;
          App.mode = (await SF.cloud.owns(row.code).catch(() => false)) ? 'owner' : 'viewer';
        } else App.loadError = `No league with the code "${code}" exists. It may have been deleted. Showing the league saved in this browser instead.`;
      } catch (e) { App.loadError = `Couldn't open league "${code}": ${e.message}`; }
    }
    if (!App.code) {
      const fromHash = leagueFromHash();
      if (fromHash) { App.league = fromHash; saveLeague(); history.replaceState(null, '', location.pathname + location.search); }
      else App.league = store.get(LEAGUE_KEY) ? normalizeLeague(store.get(LEAGUE_KEY)) : await leagueFromFile();
    }
    if (App.user) App.myLeagues = await SF.cloud.myLeagues().catch(() => []);
    SF.cloud.onAuth(async (event, user) => {
      if (event === 'INITIAL_SESSION') return;
      App.user = user;
      if (event === 'PASSWORD_RECOVERY') App.recovery = true;
      if (event === 'SIGNED_OUT') App.recovery = false;
      if (App.code) App.mode = user && (await SF.cloud.owns(App.code).catch(() => false)) ? 'owner' : 'viewer';
      App.myLeagues = user ? await SF.cloud.myLeagues().catch(() => []) : [];
      if (App.S) { renderHeader(); if (App.tab === 'setup') renderSetup(); else renderActive(); }
    });
    const tab = location.hash.replace('#', '');
    if (RENDER[tab]) setTab(tab);
    await loadData(App.league?.season || 'auto', false);
  }

  init();
})();
