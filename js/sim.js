/* Finish-place odds.
 *
 * Two layers:
 *  1. Hard math bounds — for each team, the most and least points it can still possibly score
 *     (every remaining castaway winning/losing everything). These decide places that are
 *     mathematically locked or impossible, so a clinched team shows exactly 100% and an
 *     eliminated one exactly 0%.
 *  2. Monte Carlo — simulate the rest of the season thousands of times (immunity, rewards,
 *     idols, journeys, boots, fire, final tribal) and score every team in each simulated world.
 */
SF.sim = (() => {
  const { rng } = SF.util;

  /* Spread the remaining boots over the remaining episodes (finale takes F5 boot + F4 fire). */
  function schedule(lastEp, totalEps, alive, nFinalists) {
    const remEps = Math.max(1, totalEps - lastEp);
    const boots = Math.max(0, alive - nFinalists);
    const finaleBoots = Math.min(boots, nFinalists === 3 ? 2 : 1);
    let rest = boots - finaleBoots;
    const eps = [];
    const pre = remEps - 1;
    for (let i = 0; i < pre; i++) {
      // later episodes absorb extras (double boots tend to come late)
      const left = pre - i;
      const n = Math.floor(rest / left) + (rest % left > 0 && i >= pre - (rest % left) ? 1 : 0);
      eps.push({ ep: lastEp + 1 + i, boots: Math.min(n, rest) });
      rest -= Math.min(n, rest);
    }
    eps.push({ ep: lastEp + remEps, boots: finaleBoots + rest, finale: true });
    return eps;
  }

  function seasonRates(S, ctx) {
    const P = S.priors || {};
    let castEps = 0;
    for (let e = 1; e <= S.lastEp; e++) for (const c of S.castaways) if (c.elimEp == null || c.elimEp >= e) castEps++;
    const det = new Map(S.advDetails.map((a) => [a.aid, a]));
    let idol = 0, adv = 0;
    for (const m of S.advMoves) if (/^Found/.test(m.event)) (det.get(m.aid)?.idol ? idol++ : adv++);
    const K = 200; // prior weight in castaway-episodes
    const idolRate = (idol + (P.idolFindRate ?? 0.02) * K) / (castEps + K);
    const advRate = (adv + (P.advFindRate ?? 0.02) * K) / (castEps + K);
    const journeysPerEp = (S.journeys.length + (P.journeysPerEp ?? 0.4) * 6) / (S.lastEp + 6);
    return {
      idolRate, advRate,
      journeysPerEp: Math.min(0.95, journeysPerEp),
      rewardPost: Math.min(0.95, P.rewardRatePost ?? 0.55),
      rewardPre: Math.min(0.95, P.rewardRatePre ?? 0.5),
      idolPlay: 0.55, advPlay: 0.35, journeyLoseVote: 0.2,
    };
  }

  /* Challenge strength: smoothed win share this season. */
  function strengths(S) {
    const w = {}, n = {};
    for (const x of S.challenges) {
      if (!x.id || x.sitOut) continue;
      n[x.id] = (n[x.id] || 0) + 1;
      if (x.won) w[x.id] = (w[x.id] || 0) + (x.outcome === 'Individual' ? 2 : 1);
    }
    const s = {};
    for (const c of S.castaways) s[c.id] = ((w[c.id] || 0) + 1) / ((n[c.id] || 0) + 3);
    return s;
  }

  /* Current holdings of unplayed idols / advantages. */
  function holdings(S, ctx) {
    const det = new Map(S.advDetails.map((a) => [a.aid, a]));
    const last = new Map();
    for (const m of S.advMoves) last.set(m.aid, m);
    const H = {};
    for (const [aid, m] of last) {
      if (!/^(Found|Received|Holding|Activated|Became|Banked)/.test(m.event)) continue;
      if (!m.id || !ctx.alive.has(m.id)) continue;
      const h = (H[m.id] ||= { idols: 0, advs: 0 });
      det.get(aid)?.idol ? h.idols++ : h.advs++;
    }
    return H;
  }

  /* -------- hard bounds --------
   * Team ceiling: each live castaway can, every remaining episode, survive, win immunity and reward,
   * go on a journey, and find + play one idol and one advantage. Season-wide caps are shared across
   * the team: votes an idol can negate (at most everyone else's vote at each remaining tribal), one
   * fire-making win, and the finalist places (1st/2nd/3rd go to different people).
   * Team floor: each live castaway quits, or is voted out holding an idol and an advantage, after
   * losing their vote every remaining episode. */
  function teamMax(V, live, remEps, merged, aliveN, bootsLeft, nFinalists) {
    if (!live) return 0;
    const pos = (k) => Math.max(0, V[k] || 0);
    const perEp = pos('episodeSurvived') + Math.max(pos('indivImmunity'), pos('tribeImmunity')) +
      Math.max(pos('indivReward'), pos('tribeReward')) + pos('journey') + pos('findIdol') +
      pos('playIdol') + pos('findAdvantage') + pos('playAdvantage');
    const places = ['place1', 'place2', 'place3'].map(pos).sort((a, b) => b - a).slice(0, Math.min(live, 3));
    const fire = nFinalists === 3 && aliveN >= 4 ? pos('winsFire') : 0;
    return live * perEp * remEps + (merged ? 0 : live * pos('makesMerge')) +
      pos('idolVote') * Math.max(0, aliveN - 1) * Math.max(1, bootsLeft) + fire + places.reduce((a, b) => a + b, 0);
  }
  function teamMin(V, live, remEps) {
    const neg = (k) => Math.min(0, V[k] || 0);
    const exitWorst = Math.min(neg('quit'), neg('votedOutIdol') + neg('votedOutAdvantage'));
    return live * (exitWorst + neg('lostVote') * remEps);
  }

  function bounds(teams, ctx, V, remEps, finished, nFinalists = 3) {
    if (finished) return teams.map((t) => ({ min: t.result.total, max: t.result.total }));
    const aliveN = ctx.alive.size;
    const merged = ctx.mergeEp != null;
    const bootsLeft = Math.max(0, aliveN - nFinalists);
    return teams.map((t) => {
      const starters = (t.picks || []).filter(Boolean);
      const aliveStarters = starters.filter((c) => ctx.alive.has(c));
      let live = aliveStarters.length;
      const b = t.backup;
      if (b && ctx.alive.has(b) && !aliveStarters.includes(b)) {
        const active = t.result.activeFrom != null;
        const canActivate = !merged; // after the merge an inactive backup is void
        if (active || canActivate) live += 1;
      }
      return {
        min: t.result.total + teamMin(V, live, remEps),
        max: t.result.total + teamMax(V, live, remEps, merged, aliveN, bootsLeft, nFinalists),
      };
    });
  }

  /* Possible place range for each team from bounds (ties share the better place). */
  function placeRanges(bnds) {
    return bnds.map((b, i) => {
      let surelyAbove = 0, maybeAbove = 0;
      bnds.forEach((o, j) => {
        if (i === j) return;
        if (o.min > b.max) surelyAbove++;
        if (o.max >= b.min) maybeAbove++;
      });
      return { best: surelyAbove + 1, worst: maybeAbove + 1 };
    });
  }

  /* -------- Monte Carlo -------- */
  function run(S, ctx, teams, V, opts = {}) {
    const nT = teams.length;
    const nSims = opts.sims || 20000;
    const nFinalists = opts.nFinalists || S.nFinalists || S.priors?.nFinalists || 3;
    const totalEps = Math.max(opts.totalEpisodes || 13, S.lastEp + (S.finished ? 0 : 1));
    const remEps = S.finished ? 0 : Math.max(1, totalEps - S.lastEp);
    const bnds = bounds(teams, ctx, V, remEps, S.finished, nFinalists);
    const ranges = placeRanges(bnds);
    const cur = teams.map((t) => t.result.total);

    const placeCount = Array.from({ length: nT }, () => new Float64Array(nT));
    const totals = Array.from({ length: nT }, () => []);
    const castWin = {}, castFinal = {}, castPts = {};

    const ids = S.castaways.map((c) => c.id);
    const idx = Object.fromEntries(ids.map((id, i) => [id, i]));
    const aliveIds = ids.filter((id) => ctx.alive.has(id));

    if (S.finished || aliveIds.length === 0) {
      const p = rankFractions(cur);
      p.forEach((row, i) => row.forEach((v, k) => (placeCount[i][k] = v)));
      return finalize({ placeCount, totals: cur.map((x) => [x]), nSims: 1, bnds, ranges, castWin, castFinal, castPts, teams, S, deterministic: true, remEps: 0, sched: [] });
    }

    const sched = schedule(S.lastEp, totalEps, aliveIds.length, nFinalists);
    const nK = sched.length;
    const R = seasonRates(S, ctx);
    const str = strengths(S);
    const H0 = holdings(S, ctx);
    const mergeAt = opts.mergeAt || S.priors?.mergeSize || 12;
    const tribeOf = {};
    for (const id of aliveIds) tribeOf[id] = S.latestTribe[id]?.tribe || S.castaways[idx[id]].tribe || 'Tribe';
    const rand = rng(opts.seed || 51);
    // Final tribal: P(win) ∝ edit^beta, beta fitted on past seasons (0 = a coin flip among finalists).
    const editBeta = opts.useEdit === false ? 0 : (S.priors?.edit?.beta || 0);
    const ftcW = ids.map((id) => (editBeta && S.edit?.[id] ? Math.pow(S.edit[id], editBeta) : 1));
    // Post-merge boots: P(voted out) ∝ exp(b · [votes received, wrong side of last vote, original-tribe share]),
    // coefficients fitted on past seasons. The voting record is frozen at today's; tribe share updates as people leave.
    const TC = opts.useThreat === false ? null : S.priors?.threat?.coef || null;
    const vs0 = S.voteStats || {};
    const baseU = ids.map((id) => (TC ? TC[0] * (vs0[id]?.received || 0) + TC[1] * (vs0[id]?.wrongLast ? 1 : 0) : 0));
    const origOf = ids.map((id) => S.castaways[idx[id]].tribe || '');
    const threatW = new Float64Array(ids.length);

    // preallocated per-sim buffers
    const nC = ids.length;
    const pts = new Float64Array(nC * nK);
    const elimK = new Int32Array(nC); // episode index (k) of elimination in sim, -1 = survived
    const idols = new Int32Array(nC), advs = new Int32Array(nC);
    const lastBootOrder = [];

    const pickWeighted = (arr, wfn) => {
      let tot = 0;
      for (const a of arr) tot += wfn(a);
      let r = rand() * tot;
      for (const a of arr) { r -= wfn(a); if (r <= 0) return a; }
      return arr[arr.length - 1];
    };
    const pickUniform = (arr) => arr[Math.floor(rand() * arr.length)];

    const teamInfo = teams.map((t) => ({
      starters: (t.picks || []).filter(Boolean).map((c) => idx[c]).filter((x) => x != null),
      backup: t.backup != null ? idx[t.backup] : null,
      nStarters: (t.picks || []).filter(Boolean).length,
      activeFrom: t.result.activeFrom, // real episode number, or null
    }));

    const simTotals = new Float64Array(nT);

    for (let s = 0; s < nSims; s++) {
      pts.fill(0);
      elimK.fill(-1);
      for (let i = 0; i < nC; i++) { idols[i] = H0[ids[i]]?.idols || 0; advs[i] = H0[ids[i]]?.advs || 0; }
      let alive = aliveIds.map((id) => idx[id]);
      let merged = ctx.mergeEp != null;
      let simMergeK = null; // k index when merge happens in-sim
      lastBootOrder.length = 0;
      const add = (ci, k, key, n = 1) => { pts[ci * nK + k] += (V[key] || 0) * n; };

      const eliminate = (ci, k, voted) => {
        if (voted) {
          if (idols[ci] > 0) add(ci, k, 'votedOutIdol');
          if (advs[ci] > 0) add(ci, k, 'votedOutAdvantage');
        }
        elimK[ci] = k;
        alive = alive.filter((x) => x !== ci);
        lastBootOrder.push(ci);
      };

      const tribal = (pool, k, imm, idolsLive) => {
        for (const ci of pool) if (advs[ci] > 0 && rand() < R.advPlay) { advs[ci]--; add(ci, k, 'playAdvantage'); }
        const weighted = TC && merged;
        if (weighted) {
          const n = {};
          for (const ci of alive) n[origOf[ci]] = (n[origOf[ci]] || 0) + 1;
          for (const ci of pool) threatW[ci] = Math.exp(baseU[ci] + TC[2] * (n[origOf[ci]] || 0) / alive.length);
        }
        const pick = (arr) => (weighted ? pickWeighted(arr, (ci) => threatW[ci]) : pickUniform(arr));
        let target = pick(pool);
        if (idolsLive && idols[target] > 0 && rand() < R.idolPlay && pool.length > 1) {
          idols[target]--;
          add(target, k, 'playIdol');
          const negated = Math.max(1, Math.round((pool.length + (imm != null ? 1 : 0)) * 0.5));
          add(target, k, 'idolVote', negated);
          target = pick(pool.filter((ci) => ci !== target));
        }
        eliminate(target, k, true);
      };

      for (let k = 0; k < nK; k++) {
        const E = sched[k];
        if (!merged && (alive.length <= mergeAt || E.finale)) {
          merged = true; simMergeK = k;
          for (const ci of alive) add(ci, k, 'makesMerge');
        }
        // hunting for idols / advantages
        for (const ci of alive) {
          if (rand() < R.idolRate) { idols[ci]++; add(ci, k, 'findIdol'); }
          if (rand() < R.advRate) { advs[ci]++; add(ci, k, 'findAdvantage'); }
        }
        // journey
        if (!E.finale && rand() < R.journeysPerEp) {
          const ci = pickUniform(alive);
          add(ci, k, 'journey');
          if (rand() < R.journeyLoseVote) add(ci, k, 'lostVote');
        }
        // reward challenge
        if (merged) {
          if (rand() < R.rewardPost) add(pickWeighted(alive, (ci) => str[ids[ci]]), k, 'indivReward');
        } else if (rand() < R.rewardPre) {
          const tribes = [...new Set(alive.map((ci) => tribeOf[ids[ci]]))];
          const win = pickUniform(tribes);
          for (const ci of alive) if (tribeOf[ids[ci]] === win) add(ci, k, 'tribeReward');
        }
        // tribal councils
        for (let b = 0; b < E.boots; b++) {
          if (alive.length <= nFinalists) break;
          if (!merged) {
            const groups = {};
            for (const ci of alive) (groups[tribeOf[ids[ci]]] ||= []).push(ci);
            const tribes = Object.keys(groups).filter((t) => groups[t].length > 0);
            if (tribes.length < 2) {
              merged = true; simMergeK = k;
              for (const ci of alive) add(ci, k, 'makesMerge');
            } else {
              const loser = pickWeighted(tribes, (t) => 1 / (groups[t].reduce((a, ci) => a + str[ids[ci]], 0) / groups[t].length));
              for (const t of tribes) if (t !== loser) for (const ci of groups[t]) add(ci, k, 'tribeImmunity');
              tribal(groups[loser], k, null, true);
              continue;
            }
          }
          // individual immunity
          const imm = pickWeighted(alive, (ci) => str[ids[ci]]);
          add(imm, k, 'indivImmunity');
          if (nFinalists === 3 && alive.length === 4) {
            const others = alive.filter((ci) => ci !== imm);
            const fA = others.splice(Math.floor(rand() * others.length), 1)[0];
            const fB = others.splice(Math.floor(rand() * others.length), 1)[0];
            const winner = rand() < 0.5 ? fA : fB;
            add(winner, k, 'winsFire');
            eliminate(winner === fA ? fB : fA, k, false);
          } else {
            tribal(alive.filter((ci) => ci !== imm), k, imm, alive.length >= 5);
          }
        }
        for (const ci of alive) add(ci, k, 'episodeSurvived');

      }

      // finale: final tribal council
      const kF = nK - 1;
      // jury order: draw 1st, then 2nd from who's left, each weighted by edit
      const fin = [];
      const pool = [...alive];
      while (pool.length) {
        const pick = pickWeighted(pool, (ci) => ftcW[ci]);
        fin.push(pick);
        pool.splice(pool.indexOf(pick), 1);
      }
      const placeKeys = ['place1', 'place2', 'place3'];
      fin.forEach((ci, r) => { if (placeKeys[r]) add(ci, kF, placeKeys[r]); });
      if (fin.length < 3 && lastBootOrder.length) {
        // Final-two format: the last person out finishes third
        const third = lastBootOrder[lastBootOrder.length - 1];
        if (fin.length === 2) add(third, kF, 'place3');
      }
      if (fin.length) castWin[ids[fin[0]]] = (castWin[ids[fin[0]]] || 0) + 1;
      for (const ci of fin) castFinal[ids[ci]] = (castFinal[ids[ci]] || 0) + 1;
      for (const ci0 of aliveIds) {
        const ci = idx[ci0];
        let t = 0;
        for (let k = 0; k < nK; k++) t += pts[ci * nK + k];
        castPts[ci0] = (castPts[ci0] || 0) + t;
      }

      // team totals
      for (let ti = 0; ti < nT; ti++) {
        const T = teamInfo[ti];
        let tot = cur[ti];
        for (const ci of T.starters) if (ctx.alive.has(ids[ci])) for (let k = 0; k < nK; k++) tot += pts[ci * nK + k];
        if (T.backup != null && ctx.alive.has(ids[T.backup])) {
          let fromK = null;
          if (T.activeFrom != null) fromK = 0; // already active: every future episode counts
          else if (ctx.mergeEp == null && simMergeK != null) {
            // Not merged yet in reality: the backup joins at the simulated merge only if a starter is
            // gone by then; if all three starters make the merge, the backup is void.
            const goneBefore = T.nStarters < 3 || T.starters.some((ci) =>
              ctx.elimEp[ids[ci]] != null || (elimK[ci] >= 0 && elimK[ci] < simMergeK));
            if (goneBefore) fromK = simMergeK;
          } // already merged and not active → void: the backup never counts
          if (fromK != null) for (let k = fromK; k < nK; k++) tot += pts[T.backup * nK + k];
        }
        simTotals[ti] = tot;
        totals[ti].push(tot);
      }
      const fr = rankFractions(simTotals);
      for (let ti = 0; ti < nT; ti++) for (let p = 0; p < nT; p++) placeCount[ti][p] += fr[ti][p];
    }

    for (const id in castWin) castWin[id] /= nSims;
    for (const id in castFinal) castFinal[id] /= nSims;
    for (const id in castPts) castPts[id] /= nSims;
    return finalize({ placeCount, totals, nSims, bnds, ranges, castWin, castFinal, castPts, teams, S, deterministic: false, remEps, sched, mergeAt, rates: R, editBeta, threat: !!TC });
  }

  /* Ties split the places they span equally, so rows and columns each sum to 1. */
  function rankFractions(scores) {
    const n = scores.length;
    const out = Array.from({ length: n }, () => new Array(n).fill(0));
    const order = [...scores.keys()].sort((a, b) => scores[b] - scores[a]);
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && scores[order[j + 1]] === scores[order[i]]) j++;
      const share = 1 / (j - i + 1);
      for (let a = i; a <= j; a++) for (let p = i; p <= j; p++) out[order[a]][p] += share;
      i = j + 1;
    }
    return out;
  }

  function quantile(sorted, q) {
    if (!sorted.length) return 0;
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function finalize({ placeCount, totals, nSims, bnds, ranges, castWin, castFinal, castPts, teams, deterministic, remEps, sched, mergeAt, rates, editBeta, threat }) {
    const nT = teams.length;
    const res = teams.map((t, i) => {
      const probs = Array.from(placeCount[i], (v) => v / nSims);
      const exact = new Array(nT).fill(false);
      // Enforce the math: places outside the possible range are exactly 0; a locked place is exactly 1.
      for (let p = 0; p < nT; p++) {
        if (p + 1 < ranges[i].best || p + 1 > ranges[i].worst) { probs[p] = 0; exact[p] = true; }
      }
      if (ranges[i].best === ranges[i].worst) { probs[ranges[i].best - 1] = 1; exact[ranges[i].best - 1] = true; }
      if (deterministic) exact.fill(true);
      const sorted = Float64Array.from(totals[i]).sort();
      const mean = sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length);
      return {
        probs, exact,
        expected: mean,
        p10: quantile(sorted, 0.1), p90: quantile(sorted, 0.9),
        min: bnds[i].min, max: bnds[i].max,
        best: ranges[i].best, worst: ranges[i].worst,
        clinched: ranges[i].best === ranges[i].worst ? ranges[i].best : null,
        eliminatedFromFirst: ranges[i].best > 1,
      };
    });
    return { teams: res, castWin, castFinal, castPts, nSims, deterministic, remEps, sched, mergeAt, rates, editBeta, threat };
  }

  return { run, schedule, bounds, placeRanges, rankFractions };
})();
