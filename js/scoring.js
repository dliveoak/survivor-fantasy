/* Fantasy scoring: turns the season's raw tables into point events, then scores each team
 * (3 starters + 1 backup; the backup joins at the merge only if a starter is already gone). */
SF.scoring = (() => {
  const RULES = [
    { key: 'tribeImmunity', label: 'Tribe Immunity Win', pts: 3, cat: 'challenges' },
    { key: 'indivImmunity', label: 'Individual Immunity Win', pts: 5, cat: 'challenges' },
    { key: 'tribeReward', label: 'Tribe Reward', pts: 2, cat: 'challenges' },
    { key: 'indivReward', label: 'Individual Reward', pts: 3, cat: 'challenges' },
    { key: 'findAdvantage', label: 'Find Advantage', pts: 4, cat: 'advantages' },
    { key: 'findIdol', label: 'Find Idol', pts: 5, cat: 'advantages' },
    { key: 'playIdol', label: 'Play Idol', pts: 5, cat: 'advantages' },
    { key: 'idolVote', label: 'Vote negated by idol (each)', pts: 1, cat: 'advantages' },
    { key: 'playAdvantage', label: 'Play Advantage', pts: 3, cat: 'advantages' },
    { key: 'makesMerge', label: 'Makes Merge', pts: 5, cat: 'survival' },
    { key: 'episodeSurvived', label: 'Episode Survived', pts: 1, cat: 'survival' },
    { key: 'journey', label: 'Journey', pts: 3, cat: 'journeys' },
    { key: 'winsFire', label: 'Wins Fire', pts: 10, cat: 'endgame' },
    { key: 'place3', label: 'Third Place', pts: 10, cat: 'endgame' },
    { key: 'place2', label: 'Second Place', pts: 20, cat: 'endgame' },
    { key: 'place1', label: 'First Place', pts: 30, cat: 'endgame' },
    { key: 'votedOutIdol', label: 'Voted Out with Idol', pts: -10, cat: 'penalties' },
    { key: 'votedOutAdvantage', label: 'Voted Out with Advantage', pts: -5, cat: 'penalties' },
    { key: 'quit', label: 'Quit', pts: -20, cat: 'penalties' },
    { key: 'lostVote', label: 'Lost Vote', pts: -2, cat: 'penalties' },
  ];
  const RULE = Object.fromEntries(RULES.map((r) => [r.key, r]));
  RULE.manual = { key: 'manual', label: 'Manual adjustment', pts: 0, cat: 'adjustments' };

  const CATEGORIES = [
    { key: 'challenges', label: 'Challenges' },
    { key: 'advantages', label: 'Idols & advantages' },
    { key: 'survival', label: 'Survival & merge' },
    { key: 'journeys', label: 'Journeys' },
    { key: 'endgame', label: 'Fire & finale' },
    { key: 'adjustments', label: 'Adjustments' },
    { key: 'penalties', label: 'Penalties' },
  ];

  const defaults = () => Object.fromEntries(RULES.map((r) => [r.key, r.pts]));

  /* Season context: merge episode, who made it, eliminations. */
  function context(S) {
    let mergeEp = null;
    const madeMerge = new Set();
    for (const x of [...S.challenges, ...S.votes]) {
      if (x.status === 'Merged') {
        mergeEp = mergeEp == null ? x.ep : Math.min(mergeEp, x.ep);
        if (x.id) madeMerge.add(x.id);
      }
    }
    const elimEp = {};
    const alive = new Set();
    for (const c of S.castaways) {
      elimEp[c.id] = c.elimEp;
      if (c.elimEp == null && !S.finished) alive.add(c.id);
    }
    if (mergeEp != null) {
      for (const c of S.castaways) if (c.elimEp == null || c.elimEp > mergeEp) madeMerge.add(c.id);
    }
    const byId = Object.fromEntries(S.castaways.map((c) => [c.id, c]));
    return { mergeEp, madeMerge, elimEp, alive, lastEp: S.lastEp, finished: S.finished, byId };
  }

  /* Build every scoring event for the season. Event: {cid, ep, key, pts, n, note} */
  function events(S, ctx, values, adjustments = []) {
    const V = { ...defaults(), ...(values || {}) };
    const ev = [];
    const add = (cid, ep, key, note, n = 1) => {
      if (!cid || ep == null) return;
      ev.push({ cid, ep, key, n, pts: (V[key] ?? 0) * n, note });
    };
    const chalName = (x) => `${x.type}${x.outcome ? ' (' + x.outcome.toLowerCase() + ')' : ''}`;

    // Challenges — one award per castaway per challenge per kind
    const seen = new Set();
    const once = (k) => (seen.has(k) ? false : (seen.add(k), true));
    for (const x of S.challenges) {
      if (!x.id || !x.won) continue;
      const merged = x.status === 'Merged';
      if (x.wII || (x.wTmI && merged)) { if (once(`${x.cid}|${x.id}|imm`)) add(x.id, x.ep, 'indivImmunity', chalName(x)); }
      else if (x.wTI || x.wTmI) { if (once(`${x.cid}|${x.id}|imm`)) add(x.id, x.ep, 'tribeImmunity', `${chalName(x)} — ${x.tribe}`); }
      if (x.wIR) { if (once(`${x.cid}|${x.id}|rew`)) add(x.id, x.ep, 'indivReward', chalName(x)); }
      else if (x.wTR || x.wTmR) { if (once(`${x.cid}|${x.id}|rew`)) add(x.id, x.ep, 'tribeReward', `${chalName(x)}${x.tribe ? ' — ' + x.tribe : ''}`); }
    }

    // Idols & advantages
    const det = new Map(S.advDetails.map((a) => [a.aid, a]));
    for (const m of S.advMoves) {
      const a = det.get(m.aid) || { type: 'Advantage', idol: false };
      if (/^Found/.test(m.event)) add(m.id, m.ep, a.idol ? 'findIdol' : 'findAdvantage', a.type);
      else if (m.event === 'Played') {
        if (a.idol) {
          const forName = m.playedFor && m.playedFor !== m.id ? ` for ${ctx.byId[m.playedFor]?.name || '?'}` : '';
          add(m.id, m.ep, 'playIdol', `${a.type}${forName}`);
          if (m.votes > 0) add(m.id, m.ep, 'idolVote', `${m.votes} vote${m.votes > 1 ? 's' : ''} negated`, m.votes);
        } else {
          add(m.id, m.ep, 'playAdvantage', a.type);
        }
      } else if (/^Voted out with/.test(m.event)) {
        add(m.id, m.ep, a.idol ? 'votedOutIdol' : 'votedOutAdvantage', a.type);
      }
    }

    // Journeys & lost votes
    const lost = new Set();
    for (const j of S.journeys) {
      add(j.id, j.ep, 'journey', j.reward ? `Reward: ${j.reward}` : 'Went on a journey');
      if (j.lostVote && !/regain/i.test(j.reward) && j.id && !lost.has(`${j.id}|${j.ep}`)) {
        lost.add(`${j.id}|${j.ep}`);
        add(j.id, j.ep, 'lostVote', 'Lost vote on journey');
      }
    }
    for (const v of S.votes) {
      if (v.id && /^Lost vote/i.test(v.outcome || '') && !lost.has(`${v.id}|${v.ep}`)) {
        lost.add(`${v.id}|${v.ep}`);
        add(v.id, v.ep, 'lostVote', v.event || 'Lost vote');
      }
      if (v.id && /^Fire/i.test(v.event || '') && v.outcome === 'Won' && once(`fire|${v.id}|${v.ep}`)) {
        add(v.id, v.ep, 'winsFire', 'Won fire-making');
      }
    }

    // Merge, survival, placements, quits
    for (const c of S.castaways) {
      if (ctx.mergeEp != null && ctx.madeMerge.has(c.id)) add(c.id, ctx.mergeEp, 'makesMerge', 'Made the merge');
      const through = c.elimEp != null ? c.elimEp - 1 : ctx.lastEp;
      for (let e = 1; e <= through; e++) add(c.id, e, 'episodeSurvived', '');
      if (c.result && /^quit/i.test(c.result)) add(c.id, c.elimEp ?? ctx.lastEp, 'quit', c.result);
      if (S.finished && c.place != null && c.place <= 3) {
        add(c.id, ctx.lastEp, `place${c.place}`, c.result || '');
      }
    }

    for (const a of adjustments || []) {
      if (!a || !a.cid || !Number(a.pts)) continue;
      ev.push({ cid: a.cid, ep: Number(a.ep) || ctx.lastEp || 1, key: 'manual', n: 1, pts: Number(a.pts), note: a.note || 'Manual adjustment' });
    }
    return ev;
  }

  function byCastaway(ev) {
    const m = {};
    for (const e of ev) (m[e.cid] ||= []).push(e);
    return m;
  }

  function castawayTotal(evs) { return (evs || []).reduce((a, e) => a + e.pts, 0); }

  /* When does a team's backup start counting?
   * League rule: the backup only ever subs in at the merge, for a starter who was already gone.
   * If all three starters are still in the game at the merge, the backup is void for the season.
   * Returns {activeFrom, trigger, preMerge, voided}. Before the merge nothing is decided yet. */
  function backupActivation(team, ctx) {
    if (!team.backup || ctx.mergeEp == null) return { activeFrom: null, trigger: null, voided: false };
    const starters = (team.picks || []).filter(Boolean);
    const goneBefore = starters.find((sid) => ctx.elimEp[sid] != null && !ctx.madeMerge.has(sid));
    if (goneBefore) return { activeFrom: ctx.mergeEp, trigger: goneBefore, preMerge: true, voided: false };
    if (starters.length < 3) return { activeFrom: ctx.mergeEp, trigger: null, preMerge: true, voided: false }; // an empty starter slot
    return { activeFrom: null, trigger: null, voided: true };
  }

  /* Score a team. Returns totals, per-episode points, per-category, per-castaway contributions. */
  function scoreTeam(team, ctx, evByC, nEps) {
    const act = backupActivation(team, ctx);
    const byEp = new Array(nEps + 1).fill(0);
    const byCat = {};
    const contrib = [];
    const roles = (team.picks || []).filter(Boolean).map((cid) => ({ cid, role: 'starter' }));
    if (team.backup) roles.push({ cid: team.backup, role: 'backup' });
    let total = 0;
    for (const { cid, role } of roles) {
      let pts = 0, benchPts = 0;
      const counted = [];
      for (const e of evByC[cid] || []) {
        const counts = role === 'starter' || (act.activeFrom != null && e.ep >= act.activeFrom);
        if (!counts) { benchPts += e.pts; continue; }
        pts += e.pts;
        counted.push(e);
        byEp[Math.min(e.ep, nEps)] += e.pts;
        const cat = RULE[e.key]?.cat || 'adjustments';
        const c = e.pts < 0 ? 'penalties' : cat;
        byCat[c] = (byCat[c] || 0) + e.pts;
      }
      total += pts;
      contrib.push({ cid, role, pts, benchPts, events: counted });
    }
    return { total, byEp, byCat, contrib, activeFrom: act.activeFrom, trigger: act.trigger, triggerPreMerge: act.preMerge, voided: !!act.voided };
  }

  return { RULES, RULE, CATEGORIES, defaults, context, events, byCastaway, castawayTotal, backupActivation, scoreTeam };
})();
