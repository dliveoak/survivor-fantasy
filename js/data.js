/* Data layer: pulls the survivoR dataset (JSON tables on GitHub) and slices out one season.
 * Source: https://github.com/doehm/survivoR — updated episode-by-episode during a live season. */
SF.data = (() => {
  const { store, median, levenshtein } = SF.util;

  const SOURCES = [
    'https://raw.githubusercontent.com/doehm/survivoR/master/dev/json/',
    'https://cdn.jsdelivr.net/gh/doehm/survivoR@master/dev/json/',
  ];
  const COMMITS_API = 'https://api.github.com/repos/doehm/survivoR/commits?path=dev/json&per_page=1';
  const TABLES = [
    'castaways', 'castaway_details', 'season_summary', 'episodes', 'challenge_results',
    'vote_history', 'advantage_movement', 'advantage_details', 'journeys', 'tribe_colours',
  ];
  const OPTIONAL = ['confessionals']; // nice to have: the site still works if these fail to load
  const CACHE_KEY = 'sf-data-cache-v5';
  const TTL_MS = 3 * 60 * 60 * 1000; // re-fetch after 3 hours

  let raw = null; // full tables, kept in memory for season switching

  /* ---------- backup source ----------
   * survivoR is updated by one volunteer and sometimes stalls. When its last update is over
   * STALE_DAYS old, the site also reads data/backup-latest.json: the same tables for the newest
   * seasons, built from the Survivor Stats DB spreadsheet by .github/workflows/backup-data.yml.
   * Seasons where the backup has more episodes replace survivoR's rows for those seasons. */
  const STALE_DAYS = 10;
  const BACKUP_URLS = [window.SF_CONFIG?.backupDataUrl, 'data/backup-latest.json'].filter(Boolean);

  const maxEp = (rows, vs) => rows.reduce((m, x) => (x.version_season === vs && Number.isFinite(+x.episode) ? Math.max(m, +x.episode) : m), 0);
  const seasonEp = (r, vs) => Math.max(maxEp(r.vote_history, vs), maxEp(r.challenge_results, vs), maxEp(r.confessionals || [], vs));

  function lastUpdateMs(r) {
    if (r.__commit?.date) return Date.parse(r.__commit.date);
    // GitHub's API unavailable: go by the newest aired episode survivoR has for its latest season
    const latest = usSeasons(r)[0]?.vs;
    const dates = r.episodes.filter((e) => e.version_season === latest && seasonEp(r, latest) >= +e.episode).map((e) => e.episode_date).filter(Boolean).sort();
    return dates.length ? Date.parse(dates[dates.length - 1]) : Date.now();
  }

  async function applyBackup(r, onStatus) {
    const ageDays = (Date.now() - lastUpdateMs(r)) / 86400000;
    if (!(ageDays > STALE_DAYS)) return null;
    onStatus && onStatus(`survivoR hasn't updated in ${Math.floor(ageDays)} days · checking the backup source…`);
    let b = null;
    for (const url of BACKUP_URLS) {
      try { b = await fetchJSON(url); if (b?.tables) break; } catch (e) { console.warn('backup source unavailable', url, e); }
    }
    if (!b?.tables) return { used: false, ageDays, error: 'Backup source unavailable' };
    const replace = (b.seasons || []).filter((vs) => (b.latestEpisode?.[vs] || 0) > seasonEp(r, vs));
    if (!replace.length) return { used: false, ageDays, name: b.source, checked: true };
    const rs = new Set(replace);
    const survivorThrough = Object.fromEntries(replace.map((vs) => [vs, seasonEp(r, vs)]));
    for (const [t, rows] of Object.entries(b.tables)) {
      if (!r[t]) continue;
      if (t === 'castaway_details') {
        const ids = new Set(rows.map((x) => x.castaway_id));
        r[t] = r[t].filter((x) => !ids.has(x.castaway_id)).concat(rows);
      } else {
        r[t] = r[t].filter((x) => !rs.has(x.version_season)).concat(rows.filter((x) => rs.has(x.version_season)));
      }
    }
    return {
      used: true, ageDays, name: b.source || 'Survivor Stats DB', url: b.url, lastModified: b.lastModified,
      seasons: replace, through: Object.fromEntries(replace.map((vs) => [vs, b.latestEpisode[vs]])),
      survivorThrough,
    };
  }

  async function fetchJSON(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.json();
  }

  async function fetchTable(name) {
    let lastErr;
    for (const base of SOURCES) {
      try { return await fetchJSON(base + name + '.json'); } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }

  async function fetchAll(onStatus) {
    let done = 0;
    const out = {};
    const n = TABLES.length + OPTIONAL.length;
    const tick = () => { done++; onStatus && onStatus(`Downloading survivoR tables… ${done}/${n}`); };
    await Promise.all([
      ...TABLES.map(async (t) => { out[t] = await fetchTable(t); tick(); }),
      ...OPTIONAL.map(async (t) => {
        try { out[t] = await fetchTable(t); } catch (e) { console.warn('optional table failed', t, e); out[t] = []; }
        tick();
      }),
    ]);
    return out;
  }

  async function fetchCommit() {
    try {
      const j = await fetchJSON(COMMITS_API);
      const c = j && j[0];
      if (!c) return null;
      return { date: c.commit.committer.date, message: c.commit.message.split('\n')[0], url: c.html_url };
    } catch { return null; }
  }

  /* ---------- season helpers ---------- */
  function usSeasons(r) {
    const seen = new Map();
    for (const c of r.castaways) {
      if (c.version !== 'US') continue;
      if (!seen.has(c.version_season)) seen.set(c.version_season, c.season);
    }
    const names = new Map(r.season_summary.filter((s) => s.version === 'US').map((s) => [s.version_season, s.season_name]));
    return [...seen.entries()]
      .map(([vs, season]) => ({ vs, season, name: names.get(vs) || `Survivor ${season}` }))
      .sort((a, b) => b.season - a.season);
  }

  const today = () => new Date().toISOString().slice(0, 10);

  function isIdolType(t) {
    return /immunity idol/i.test(t || '') && !/nullifier/i.test(t || '');
  }

  /* ---------- the edit (confessionals) ----------
   * A castaway's "edit share" in an episode is their confessional count divided by the average
   * count of everyone still in the game that episode (1.0 = an average edit). Their season edit is
   * the mean of those shares, pulled toward 1.0 by two pseudo-episodes so one big episode can't dominate. */
  const EDIT_SHRINK = 2;
  function editShares(rows) {
    const byEp = new Map();
    for (const x of rows) {
      if (!byEp.has(x.ep)) byEp.set(x.ep, []);
      byEp.get(x.ep).push(x);
    }
    const share = new Map(); // `${id}|${ep}` -> share
    for (const [ep, list] of byEp) {
      const mean = list.reduce((a, x) => a + (x.n || 0), 0) / list.length;
      for (const x of list) share.set(`${x.id}|${ep}`, mean > 0 ? (x.n || 0) / mean : 1);
    }
    return share;
  }
  function editThrough(share, id, ep) {
    let s = 0, k = 0;
    for (let e = 1; e <= ep; e++) { const v = share.get(`${id}|${e}`); if (v != null) { s += v; k++; } }
    return (s + EDIT_SHRINK) / (k + EDIT_SHRINK);
  }

  /* How strongly the edit predicts the winner at final tribal, fitted on past seasons:
   * P(finalist wins) ∝ edit^beta, beta by maximum likelihood. (The edit was checked against boots
   * too and predicts nothing there, so the simulator only uses it at final tribal.) */
  function fitEditBeta(r, currentSeason) {
    if (!r.confessionals?.length) return { beta: 0, seasons: 0 };
    const cases = [];
    for (const s of usSeasons(r).filter((s) => s.season < currentSeason).slice(0, 25)) {
      const rows = r.confessionals.filter((x) => x.version_season === s.vs)
        .map((x) => ({ id: x.castaway_id, ep: x.episode, n: x.confessional_count }));
      if (!rows.length) continue;
      const fin = r.castaways.filter((c) => c.version_season === s.vs && c.finalist);
      const wi = fin.findIndex((c) => c.winner);
      if (fin.length < 2 || wi < 0) continue;
      const last = Math.max(...rows.map((x) => x.ep));
      const share = editShares(rows);
      cases.push({ ed: fin.map((c) => editThrough(share, c.castaway_id, last - 1)), wi });
    }
    if (cases.length < 8) return { beta: 0, seasons: cases.length };
    const ll = (b) => cases.reduce((a, { ed, wi }) => {
      const w = ed.map((x) => Math.pow(x, b));
      return a + Math.log(w[wi] / w.reduce((p, q) => p + q, 0));
    }, 0);
    let best = 0, bestLL = ll(0);
    for (let b = 0.1; b <= 3.001; b += 0.1) { const v = ll(b); if (v > bestLL) { bestLL = v; best = b; } }
    return { beta: Math.round(best * 10) / 10, seasons: cases.length, gain: bestLL - ll(0) };
  }

  /* ---------- votes & threat ----------
   * Walks one season's tribal councils in order and tracks, for every castaway, what was known going
   * into each tribal: votes received so far, whether their last vote missed (wrong side of the vote),
   * and how many of their original tribe are still in the game. Rows use raw survivoR field names. */
  function walkTribals(rows, origOf, castIds, onTribal) {
    const by = new Map();
    for (const x of rows) {
      if (!x.castaway_id) continue;
      const k = `${x.order}|${x.vote_order}`;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(x);
    }
    const keys = [...by.keys()].sort((a, b) => { const [o1, v1] = a.split('|').map(Number), [o2, v2] = b.split('|').map(Number); return o1 - o2 || v1 - v2; });
    const st = {};
    const S = (id) => (st[id] ||= { received: 0, receivedLast: 0, cast: 0, withMajority: 0, wrongLast: false });
    const gone = new Set();
    for (const k of keys) {
      const t = by.get(k);
      const out = t[0].voted_out_id || null;
      const voters = t.filter((x) => x.vote_id);
      const alive = castIds.filter((id) => !gone.has(id));
      onTribal && onTribal({ t, out, voters, alive, st: S, merged: t[0].tribe_status === 'Merged', first: t[0].vote_order === 1, event: t[0].vote_event || null, ep: t[0].episode });
      const cnt = {};
      for (const x of voters) cnt[x.vote_id] = (cnt[x.vote_id] || 0) + 1;
      for (const x of t) S(x.castaway_id).receivedLast = cnt[x.castaway_id] || 0;
      for (const id in cnt) S(id).received += cnt[id];
      for (const x of voters) {
        const s = S(x.castaway_id);
        s.cast++;
        const ok = out != null && x.vote_id === out;
        if (ok) s.withMajority++;
        s.wrongLast = out != null && !ok;
      }
      if (out) gone.add(out);
    }
    return st;
  }
  const origShare = (id, alive, origOf) => {
    const o = origOf[id];
    return alive.length ? alive.filter((a) => origOf[a] === o).length / alive.length : 0;
  };
  const THREAT_FEATURES = ['received', 'wrongLast', 'origShare'];
  const threatX = (s, share) => [s.received, s.wrongLast ? 1 : 0, share];

  /* Post-merge boot model fitted on past seasons: P(voted out) ∝ exp(b · [votes received so far,
   * wrong side of the last vote, share of the game from your original tribe]), among the castaways
   * at tribal without immunity. A conditional logit fitted by Newton's method with a light ridge.
   * (Tested on past seasons: these help after the merge but not before it, so pre-merge boots stay random.) */
  function fitThreat(r, currentSeason) {
    const cases = [];
    for (const sn of usSeasons(r).filter((s) => s.season < currentSeason && s.season >= 20)) {
      const rows = r.vote_history.filter((x) => x.version_season === sn.vs);
      const cast = r.castaways.filter((c) => c.version_season === sn.vs);
      if (!rows.length || !cast.some((c) => c.winner)) continue;
      const origOf = Object.fromEntries(cast.map((c) => [c.castaway_id, c.original_tribe]));
      const ids = [...new Set(cast.map((c) => c.castaway_id))];
      walkTribals(rows, origOf, ids, ({ t, out, voters, alive, st, merged, first, event }) => {
        if (!merged || !first || event || voters.length < 3) return;
        const pool = t.filter((x) => !x.immunity).map((x) => x.castaway_id);
        const i = pool.indexOf(out);
        if (i < 0 || pool.length < 3) return;
        cases.push({ X: pool.map((id) => threatX(st(id), origShare(id, alive, origOf))), i });
      });
    }
    const F = THREAT_FEATURES.length;
    if (cases.length < 60) return { coef: null, tribals: cases.length };
    const b = new Array(F).fill(0);
    const probs = (X) => {
      const u = X.map((x) => x.reduce((a, v, f) => a + v * b[f], 0));
      const m = Math.max(...u);
      const e = u.map((v) => Math.exp(v - m));
      const z = e.reduce((a, v) => a + v, 0);
      return e.map((v) => v / z);
    };
    for (let it = 0; it < 25; it++) {
      const g = b.map((v) => -v), H = Array.from({ length: F }, (_, i) => Array.from({ length: F }, (_, j) => (i === j ? -1 : 0)));
      for (const { X, i } of cases) {
        const p = probs(X);
        const m = new Array(F).fill(0);
        X.forEach((x, k) => x.forEach((v, f) => (m[f] += p[k] * v)));
        for (let f = 0; f < F; f++) g[f] += X[i][f] - m[f];
        X.forEach((x, k) => { for (let f = 0; f < F; f++) for (let h = 0; h < F; h++) H[f][h] -= p[k] * (x[f] - m[f]) * (x[h] - m[h]); });
      }
      const step = solve(H, g);
      for (let f = 0; f < F; f++) b[f] -= step[f];
    }
    let hits = 0, chance = 0;
    for (const { X, i } of cases) { const p = probs(X); if (p.indexOf(Math.max(...p)) === i) hits++; chance += 1 / X.length; }
    return { coef: b.map((v) => Math.round(v * 1000) / 1000), features: THREAT_FEATURES, tribals: cases.length, hits, chance: Math.round(chance) };
  }
  function solve(A, y) { // small dense Gaussian elimination
    const n = y.length, M = A.map((row, i) => [...row, y[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
    }
    return M.map((row, i) => row[n] / row[i]);
  }

  /* Historical rates from recent completed seasons — used as priors for the simulator. */
  function computePriors(r, currentSeason) {
    const seasons = usSeasons(r)
      .filter((s) => s.season < currentSeason)
      .slice(0, 6)
      .map((s) => s.vs);
    const stats = [];
    for (const vs of seasons) {
      const f = (t) => r[t].filter((x) => x.version_season === vs);
      const sum = f('season_summary')[0];
      const cast = f('castaways');
      if (!sum || !cast.some((c) => c.winner)) continue;
      const eps = f('episodes');
      const nEps = Math.max(...eps.map((e) => e.episode), 0);
      const ch = f('challenge_results');
      const vh = f('vote_history');
      const merged = new Set();
      let mergeEp = Infinity;
      for (const x of [...ch, ...vh]) {
        if (x.tribe_status === 'Merged') { merged.add(x.castaway_id); mergeEp = Math.min(mergeEp, x.episode); }
      }
      let castEps = 0;
      for (const c of cast) castEps += c.finalist ? nEps : Math.min(c.episode || nEps, nEps);
      const details = new Map(f('advantage_details').map((a) => [a.advantage_id, a]));
      let idolFinds = 0, advFinds = 0;
      for (const m of f('advantage_movement')) {
        if (!/^Found/.test(m.event)) continue;
        if (isIdolType(details.get(m.advantage_id)?.advantage_type)) idolFinds++; else advFinds++;
      }
      const rewardsPost = new Set(ch.filter((x) => x.tribe_status === 'Merged' && /Reward/.test(x.challenge_type)).map((x) => x.challenge_id)).size;
      const rewardsPre = new Set(ch.filter((x) => x.tribe_status !== 'Merged' && /Reward/.test(x.challenge_type)).map((x) => x.challenge_id)).size;
      const journeys = f('journeys').length;
      stats.push({
        nEps, mergeSize: merged.size, mergeEp: isFinite(mergeEp) ? mergeEp : null,
        nFinalists: sum.n_finalists, castEps, idolFinds, advFinds, journeys,
        postMergeEps: isFinite(mergeEp) ? nEps - mergeEp + 1 : 0,
        preMergeEps: isFinite(mergeEp) ? mergeEp - 1 : nEps,
        rewardsPost, rewardsPre,
      });
    }
    const tot = (k) => stats.reduce((a, s) => a + (s[k] || 0), 0);
    return {
      seasonsUsed: stats.length,
      episodes: median(stats.map((s) => s.nEps)) || 13,
      mergeSize: Math.round(median(stats.map((s) => s.mergeSize)) || 12),
      nFinalists: Math.round(median(stats.map((s) => s.nFinalists)) || 3),
      idolFindRate: tot('idolFinds') / Math.max(1, tot('castEps')),
      advFindRate: tot('advFinds') / Math.max(1, tot('castEps')),
      journeysPerEp: tot('journeys') / Math.max(1, tot('nEps')),
      rewardRatePost: tot('rewardsPost') / Math.max(1, tot('postMergeEps')),
      rewardRatePre: tot('rewardsPre') / Math.max(1, tot('preMergeEps')),
      castEps: tot('castEps'),
      nEps: tot('nEps'),
    };
  }

  function buildSlice(r, vs) {
    const f = (t) => (r[t] || []).filter((x) => x.version_season === vs);
    const sum = f('season_summary')[0] || {};
    const details = new Map(r.castaway_details.map((d) => [d.castaway_id, d]));

    // Castaways — a returnee can have several rows; the in-game / latest one wins.
    const byId = new Map();
    for (const c of f('castaways')) {
      const prev = byId.get(c.castaway_id);
      if (!prev) { byId.set(c.castaway_id, c); continue; }
      const prevOpen = !prev.result, curOpen = !c.result;
      if (prevOpen) continue;
      if (curOpen || (c.order || 0) > (prev.order || 0)) byId.set(c.castaway_id, c);
    }
    const castaways = [...byId.values()].map((c) => {
      const d = details.get(c.castaway_id) || {};
      const out = !!c.result && !c.finalist;
      return {
        id: c.castaway_id,
        name: c.castaway,
        full: c.full_name,
        last: d.last_name || (c.full_name || '').split(' ').slice(-1)[0],
        age: c.age, city: c.city, state: c.state,
        occupation: d.occupation, gender: d.gender,
        tribe: c.original_tribe,
        result: c.result || null,
        place: c.result ? c.place : null,
        order: c.order || null,
        elimEp: out ? c.episode : null,
        elimDay: out ? c.day : null,
        jury: !!c.jury, finalist: !!c.finalist, winner: !!c.winner,
        juryStatus: c.jury_status || null,
      };
    });
    const nameToId = new Map(castaways.map((c) => [c.name.toLowerCase(), c.id]));
    const resolve = (id, name) => {
      if (id && byId.has(id)) return id;
      if (!name) return null;
      const n = name.toLowerCase();
      if (nameToId.has(n)) return nameToId.get(n);
      let best = null, bestD = 3;
      for (const c of castaways) {
        const dd = levenshtein(n, c.name);
        if (dd < bestD) { bestD = dd; best = c.id; }
      }
      return bestD <= 2 ? best : null;
    };

    const todayStr = today();
    const episodes = f('episodes')
      .filter((e) => !e.episode_date || e.episode_date <= todayStr)
      .map((e) => ({ ep: e.episode, title: e.episode_title, label: e.episode_label, date: e.episode_date, viewers: e.viewers, imdb: e.imdb_rating }))
      .sort((a, b) => a.ep - b.ep);

    const challenges = f('challenge_results').map((x) => ({
      ep: x.episode, cid: x.challenge_id, type: x.challenge_type, outcome: x.outcome_type, status: x.tribe_status,
      id: resolve(x.castaway_id, x.castaway), tribe: x.tribe, result: x.result, sitOut: !!x.sit_out,
      won: !!x.won, wTI: !!x.won_tribal_immunity, wTR: !!x.won_tribal_reward, wTmI: !!x.won_team_immunity,
      wTmR: !!x.won_team_reward, wII: !!x.won_individual_immunity, wIR: !!x.won_individual_reward,
    }));
    const votes = f('vote_history').map((x) => ({
      ep: x.episode, status: x.tribe_status, tribe: x.tribe, id: resolve(x.castaway_id, x.castaway),
      vote: x.vote || null, voteId: x.vote_id || null, event: x.vote_event || null, outcome: x.vote_event_outcome || null,
      nullified: !!x.nullified, tie: !!x.tie, votedOutId: resolve(x.voted_out_id, x.voted_out), order: x.order, voteOrder: x.vote_order,
      immunity: x.immunity || null, target: resolve(x.vote_id, x.vote), splitVote: x.split_vote || null,
    }));
    const advDetails = new Map(f('advantage_details').map((a) => [a.advantage_id, {
      aid: a.advantage_id, type: a.advantage_type, idol: isIdolType(a.advantage_type), conditions: a.conditions || '', location: a.location_found || '', clue: a.clue_details || '',
    }]));
    const advMoves = f('advantage_movement').map((m) => ({
      aid: m.advantage_id, seq: m.sequence_id, ep: m.episode, day: m.day, id: resolve(m.castaway_id, m.castaway), event: m.event,
      playedFor: resolve(m.played_for_id, m.played_for), success: m.success || null, votes: m.votes_nullified || 0,
    })).sort((a, b) => a.aid - b.aid || a.seq - b.seq);
    const journeys = f('journeys').map((j) => ({
      ep: j.episode, id: resolve(j.castaway_id, j.castaway), rawName: j.castaway, reward: j.reward || '', lostVote: !!j.lost_vote, event: j.event || '', game: j.game_played || '',
    }));
    const confessionals = f('confessionals')
      .map((x) => ({ ep: x.episode, id: resolve(x.castaway_id, x.castaway), n: x.confessional_count || 0, secs: x.confessional_time || 0, modeled: !!x.time_modeled }))
      .filter((x) => x.id);
    const share = editShares(confessionals);
    const confEps = [...new Set(confessionals.map((x) => x.ep))].sort((a, b) => a - b);
    const confThrough = confEps.length ? confEps[confEps.length - 1] : 0;
    const edit = {};
    if (confessionals.length) for (const c of castaways) edit[c.id] = editThrough(share, c.id, confThrough);
    const editShare = {}; // per-episode share, for charts
    for (const [k, v] of share) editShare[k] = Math.round(v * 100) / 100;

    // Voting record so far (raw rows, ids resolved to this slice's castaways)
    const vRows = f('vote_history').map((x) => ({ ...x, castaway_id: resolve(x.castaway_id, x.castaway), vote_id: resolve(x.vote_id, x.vote), voted_out_id: resolve(x.voted_out_id, x.voted_out) }));
    const origOf = Object.fromEntries(castaways.map((c) => [c.id, c.tribe]));
    const voteStats = walkTribals(vRows, origOf, castaways.map((c) => c.id));
    for (const c of castaways) voteStats[c.id] ||= { received: 0, receivedLast: 0, cast: 0, withMajority: 0, wrongLast: false };

    const tribeColours = {};
    for (const t of f('tribe_colours')) tribeColours[t.tribe] = t.tribe_colour;

    const allEps = [
      ...episodes.map((e) => e.ep), ...challenges.map((x) => x.ep), ...votes.map((x) => x.ep),
      ...castaways.filter((c) => c.elimEp).map((c) => c.elimEp),
    ];
    const lastEp = allEps.length ? Math.max(...allEps) : 0;
    for (let e = 1; e <= lastEp; e++) {
      if (!episodes.find((x) => x.ep === e)) episodes.push({ ep: e, title: `Episode ${e}`, label: `Ep ${e}` });
    }
    episodes.sort((a, b) => a.ep - b.ep);

    // Most recent tribe for every castaway
    const latestTribe = {};
    for (const x of [...challenges, ...votes].sort((a, b) => a.ep - b.ep)) {
      if (x.id && x.tribe) latestTribe[x.id] = { tribe: x.tribe, status: x.status, ep: x.ep };
    }

    return {
      vs,
      season: sum.season ?? seasonNumberFromVs(vs),
      version: 'US',
      name: sum.season_name || `Survivor ${vs.replace(/^US0?/, '')}`,
      location: sum.location || '',
      country: sum.country || '',
      premiered: sum.premiered || null,
      ended: sum.ended || null,
      nCast: sum.n_cast || castaways.length,
      nFinalists: sum.n_finalists || null,
      nJury: sum.n_jury || null,
      finished: castaways.some((c) => c.winner),
      castaways, episodes, challenges, votes, advMoves,
      advDetails: [...advDetails.values()],
      journeys, tribeColours, latestTribe, lastEp,
      confessionals, confThrough, edit, editShare, voteStats,
      priors: { ...computePriors(r, sum.season ?? seasonNumberFromVs(vs)), edit: fitEditBeta(r, sum.season ?? seasonNumberFromVs(vs)), threat: fitThreat(r, sum.season ?? seasonNumberFromVs(vs)) },
    };
  }

  function seasonNumberFromVs(vs) { return parseInt(vs.replace(/\D/g, ''), 10); }

  /* Main entry. season: 'auto' (latest US season) or e.g. 'US49'. */
  async function load({ season = 'auto', force = false, onStatus } = {}) {
    const cache = store.get(CACHE_KEY, null);
    const fresh = cache && Date.now() - cache.fetchedAt < TTL_MS;
    const want = season === 'auto' ? cache?.latest : season;
    if (!force && fresh && want && cache.slices?.[want] && !raw) {
      return { slice: cache.slices[want], seasons: cache.seasons, latest: cache.latest, fetchedAt: cache.fetchedAt, commit: cache.commit, source: cache.source, fromCache: true };
    }
    try {
      if (!raw || force) {
        onStatus && onStatus('Calling the survivoR API…');
        const [tables, commit] = await Promise.all([fetchAll(onStatus), fetchCommit()]);
        raw = tables;
        raw.__commit = commit;
        raw.__fetchedAt = Date.now();
        raw.__source = await applyBackup(raw, onStatus).catch((e) => { console.error(e); return null; });
      }
      onStatus && onStatus('Crunching the season…');
      const seasons = usSeasons(raw);
      const latest = seasons[0].vs;
      const vs = season === 'auto' ? latest : season;
      const slice = buildSlice(raw, vs);
      const slices = { ...(cache?.slices || {}) };
      slices[vs] = slice;
      // keep at most three seasons cached to stay well inside localStorage limits
      const keys = Object.keys(slices);
      if (keys.length > 3) for (const k of keys.filter((k) => k !== vs && k !== latest).slice(0, keys.length - 3)) delete slices[k];
      const next = { fetchedAt: raw.__fetchedAt, latest, seasons, slices, commit: raw.__commit, source: raw.__source };
      if (!store.set(CACHE_KEY, next)) store.set(CACHE_KEY, { ...next, slices: { [vs]: slice } });
      return { slice, seasons, latest, fetchedAt: raw.__fetchedAt, commit: raw.__commit, source: raw.__source, fromCache: false };
    } catch (err) {
      console.error(err);
      if (cache && want && cache.slices?.[want]) {
        return { slice: cache.slices[want], seasons: cache.seasons, latest: cache.latest, fetchedAt: cache.fetchedAt, commit: cache.commit, source: cache.source, fromCache: true, stale: true, error: err };
      }
      throw err;
    }
  }

  return { load, isIdolType, seasonNumberFromVs, threatX, origShare };
})();
