const { withCircuitBreaker, classifyGatewayError } = require('../circuit-breaker/protected-gateway');

const round = (n) => Math.round(n * 1000) / 1000;

// Seekhne wala router: gateways ke pichhle nateeje dekhkar chunta hai, aur kabhi kabhi doosre ko bhi aazmata hai.
function createRouter({
  gateways, // { A: gateway, B: gateway }
  breakers, // { A: breaker, B: breaker }
  epsilon = 0.1, // itni fraction payments doosre gateway par aazmaane ke liye
  windowSize = 50, // pichhle itne nateeje yaad rakho
  minSamples = 5, // itne nateejon ke baad sirf dekhe hue nateejon par bharosa
  priorScore = 0.9, // naye gateway ka shuruaati score
  maxLatencyMs = 1000, // isse dheema gateway speed mein poore number khota hai
  successWeight = 0.8,
  latencyWeight = 0.2,
  maxDecisions = 200,
  rng = Math.random,
  now = () => Date.now(),
}) {
  const names = Object.keys(gateways).sort();
  const windows = Object.fromEntries(names.map((n) => [n, []]));
  const decisions = [];

  function record(name, { success, latencyMs }) {
    const w = windows[name];
    w.push({ success, latencyMs });
    if (w.length > windowSize) w.shift();
  }

  // Dekhe hue nateejon se score: success rate aur speed
  function observedScore(w) {
    const successRate = w.filter((o) => o.success).length / w.length;
    const avgLatency = w.reduce((sum, o) => sum + o.latencyMs, 0) / w.length;
    const latencyScore = 1 - Math.min(avgLatency / maxLatencyMs, 1);
    return successWeight * successRate + latencyWeight * latencyScore;
  }

  function score(name) {
    const w = windows[name];
    if (w.length === 0) return priorScore;
    const observed = observedScore(w);
    if (w.length >= minSamples) return round(observed);
    // Kam nateeje: prior aur dekhe hue score ka mel. Jitne zyada nateeje, utna zyada bharosa unpar.
    const trust = w.length / minSamples;
    return round(priorScore * (1 - trust) + observed * trust);
  }

  function scores() {
    return Object.fromEntries(names.map((n) => [n, score(n)]));
  }

  // Ek payment ke liye gateway chunta hai. pinned: us gateway ka naam jahan timeout hua tha.
  function choose({ pinned = null } = {}) {
    const allScores = scores();
    const skipped = [];
    const ranked = (list) =>
      [...list].sort((a, b) => allScores[b] - allScores[a] || a.localeCompare(b));
    let chosen;
    let mode;
    let explanation;

    if (pinned && gateways[pinned]) {
      chosen = pinned;
      mode = 'PINNED';
      explanation = `Chose ${pinned}: an earlier attempt timed out there, so the retry must go to the same gateway (it may already have charged)`;
    } else {
      const available = names.filter((n) => {
        const ok = breakers[n].isAvailable();
        if (!ok) skipped.push({ gateway: n, reason: 'CIRCUIT_OPEN' });
        return ok;
      });

      if (available.length === 0) {
        chosen = ranked(names)[0];
        mode = 'ALL_UNAVAILABLE';
        explanation = `All circuits are open: trying the best-scoring gateway ${chosen} anyway, its circuit decides`;
      } else if (available.length === 1) {
        chosen = available[0];
        mode = 'ONLY_CHOICE';
        explanation = `Chose ${chosen}: it is the only gateway with an available circuit`;
      } else {
        const order = ranked(available);
        const best = order[0];
        if (rng() < epsilon) {
          const others = order.slice(1);
          chosen = others[Math.floor(rng() * others.length)];
          mode = 'EXPLORE';
          explanation = `Exploring: tried ${chosen} (score ${allScores[chosen]}) instead of the best, ${best} (score ${allScores[best]})`;
        } else {
          chosen = best;
          mode = 'EXPLOIT';
          explanation = `Chose ${best} (score ${allScores[best]}), the best of ${available
            .map((n) => `${n} ${allScores[n]}`)
            .join(', ')}`;
        }
      }
    }

    const decision = {
      at: new Date(now()).toISOString(),
      mode,
      chosen,
      scores: allScores,
      skipped,
      explanation,
    };
    decisions.push(decision);
    if (decisions.length > maxDecisions) decisions.shift();
    return decision;
  }

  // processPayment ko dene layak gateway: chunta hai, breaker lagata hai, nateeja yaad rakhta hai.
  // state (payment ki halat) se timeoutGateway padhta hai.
  function gatewayFor(state) {
    const decision = choose({ pinned: state && state.timeoutGateway });
    const name = decision.chosen;
    const guarded = withCircuitBreaker(gateways[name], breakers[name]);

    return {
      name,
      decision,
      getRecords: () => guarded.getRecords(),
      charge: async (payment) => {
        const startedAt = now();
        try {
          const result = await guarded.charge(payment);
          const latencyMs =
            result && typeof result.latencyMs === 'number' && !result.replayed
              ? result.latencyMs
              : now() - startedAt;
          record(name, { success: true, latencyMs });
          return result;
        } catch (err) {
          // CIRCUIT_OPEN mein gateway ko chhua hi nahi, to uske baare mein kuch seekhna nahi
          if (err.code !== 'CIRCUIT_OPEN') {
            const kind = classifyGatewayError(err);
            if (kind !== 'ignore') {
              record(name, { success: kind === 'success', latencyMs: now() - startedAt });
            }
          }
          throw err;
        }
      },
    };
  }

  function stats() {
    return Object.fromEntries(
      names.map((n) => {
        const w = windows[n];
        return [
          n,
          {
            samples: w.length,
            successRate: w.length ? round(w.filter((o) => o.success).length / w.length) : null,
            avgLatencyMs: w.length
              ? Math.round(w.reduce((sum, o) => sum + o.latencyMs, 0) / w.length)
              : null,
            score: score(n),
            circuit: breakers[n].snapshot().state,
          },
        ];
      })
    );
  }

  return {
    choose,
    gatewayFor,
    record,
    scores,
    stats,
    getDecisions: () => [...decisions],
  };
}

module.exports = { createRouter };