/**
 * Analyseur de processus BPMN.
 *
 * 1. Contrôles structurels (début, fin, flux entrants/sortants, libellés…)
 * 2. Analyse de graphe (atteignabilité depuis un début, chemin vers une fin)
 * 3. Exécution exhaustive par jetons : explore toutes les exécutions possibles
 *    pour détecter blocages, boucles sans sortie et branches non synchronisées,
 *    calculer la couverture réelle et générer les scénarios de test.
 */
import {
  is, isCompensation, label, collectScopes, buildGraph, makeEngine, keyOf, transitionLabel
} from './semantics.js';

const MAX_STATES = 6000;
const MAX_TOKENS_PER_FLOW = 4;
const MAX_SCENARIOS = 250;
const MAX_PATH_LEN = 400;

/* ------------------------------------------------------------------ */
/* Contrôles structurels                                               */
/* ------------------------------------------------------------------ */

function structuralChecks(scope, g, add) {
  const { nodes, incoming, outgoing } = g;
  if (scope.kind === 'adhoc') return;
  const starts = nodes.filter((n) => is(n, 'bpmn:StartEvent'));
  const ends = nodes.filter((n) => is(n, 'bpmn:EndEvent'));
  const owner = scope.container;
  const where = scope.kind === 'process' ? 'ce processus' : 'ce sous-processus';

  if (!starts.length) {
    add('error', owner, `Aucun événement de début dans ${where}.`,
      'Ajoutez un événement de début : le processus doit savoir où il commence.');
  }
  if (!ends.length) {
    add('error', owner, `Aucun événement de fin dans ${where}.`,
      'Ajoutez au moins un événement de fin pour que chaque chemin se termine explicitement.');
  }
  if (scope.kind === 'eventSubProcess') {
    if (starts.length !== 1) add('error', owner, 'Un sous-processus événementiel doit avoir exactement un début.');
    else if (!(starts[0].eventDefinitions || []).length) {
      add('error', starts[0], 'Le début d’un sous-processus événementiel doit avoir un déclencheur (message, minuterie, erreur…).');
    }
  }

  nodes.forEach((n) => {
    const inc = incoming[n.id], out = outgoing[n.id];
    const isStart = is(n, 'bpmn:StartEvent');
    const isEnd = is(n, 'bpmn:EndEvent');
    const isBoundary = is(n, 'bpmn:BoundaryEvent');
    const isGw = is(n, 'bpmn:Gateway');
    const comp = isCompensation(n);
    const named = !!(n.name || '').trim();

    if (isStart && inc.length) add('error', n, 'Un événement de début ne peut pas avoir de flux entrant.');
    if (isEnd && out.length) add('error', n, 'Un événement de fin ne peut pas avoir de flux sortant.');
    if (isBoundary && inc.length) add('error', n, 'Un événement attaché ne peut pas avoir de flux entrant.');

    if (!isStart && !isBoundary && !comp && !inc.length) {
      add('error', n, 'Aucun flux entrant : cet élément n’est jamais atteint (tâche « dans le vide »).',
        'Reliez-le à l’étape précédente ou supprimez-le.');
    }
    if (!isEnd && !comp && !out.length) {
      add('error', n, 'Aucun flux sortant : le processus reste bloqué ici (impasse).',
        'Reliez-le à l’étape suivante ou terminez par un événement de fin.');
    }

    if (!isGw && !isStart && !isEnd && !named) {
      add('warning', n, 'Élément sans libellé.', 'Nommez chaque activité avec un verbe d’action (ex. « Valider la commande »).');
    }
    if ((isStart || isEnd) && !named) {
      add('info', n, 'Événement sans libellé.', 'Indiquez l’état atteint (ex. « Commande reçue », « Commande livrée »).');
    }

    if (isGw) {
      if (inc.length <= 1 && out.length <= 1 && (inc.length + out.length) > 0) {
        add('warning', n, 'Passerelle inutile : un seul flux entrant et un seul flux sortant.');
      }
      if (inc.length > 1 && out.length > 1) {
        add('warning', n, 'Passerelle mixte (à la fois jointure et séparation).', 'Séparez-la en deux passerelles pour lever toute ambiguïté.');
      }
      if (out.length > 1 && (is(n, 'bpmn:ExclusiveGateway') || is(n, 'bpmn:InclusiveGateway'))) {
        if (!named) add('info', n, 'Passerelle de décision sans question.', 'Formulez la décision (ex. « Montant > 1000 € ? »).');
        out.forEach((f) => {
          const isDefault = n.default && n.default.id === f.id;
          if (!isDefault && !f.conditionExpression && !(f.name || '').trim()) {
            add('warning', f, `Branche sans condition ni libellé en sortie de « ${label(n)} ».`, 'Indiquez la condition (ex. « Oui », « Non »).');
          }
        });
      }
      if (is(n, 'bpmn:EventBasedGateway')) {
        out.forEach((f) => {
          const t = f.targetRef;
          if (t && !(is(t, 'bpmn:IntermediateCatchEvent') || is(t, 'bpmn:ReceiveTask'))) {
            add('error', f, 'Après une passerelle événementielle, chaque branche doit mener à un événement intermédiaire ou à une tâche de réception.');
          }
        });
      }
    } else if (!isBoundary && out.length > 1 && !out.some((f) => f.conditionExpression)) {
      add('info', n, 'Séparation implicite : plusieurs flux sortants sans passerelle (ils s’exécutent tous en parallèle).',
        'Utilisez une passerelle explicite pour rendre l’intention claire.');
    }
    if (!isGw && !isEnd && inc.length > 1) {
      add('info', n, 'Jointure implicite : plusieurs flux entrants sans passerelle.', 'Utilisez une passerelle de jointure explicite.');
    }
  });

  g.flows.forEach((f) => {
    if (!f.sourceRef || !f.targetRef) add('error', f, 'Flux non relié à ses deux extrémités.');
  });
}

/* ------------------------------------------------------------------ */
/* Analyse de graphe : atteignabilité                                   */
/* ------------------------------------------------------------------ */

function graphChecks(scope, g, add) {
  if (scope.kind === 'adhoc') return;
  const { nodes, outgoing, incoming, boundaries } = g;
  const starts = nodes.filter((n) => is(n, 'bpmn:StartEvent'));
  const ends = nodes.filter((n) => is(n, 'bpmn:EndEvent'));
  if (!starts.length || !ends.length) return;

  const succ = (n) => {
    const s = outgoing[n.id].map((f) => f.targetRef).filter(Boolean);
    (boundaries[n.id] || []).forEach((b) => s.push(b));
    return s;
  };
  const pred = (n) => {
    const p = incoming[n.id].map((f) => f.sourceRef).filter(Boolean);
    if (is(n, 'bpmn:BoundaryEvent') && n.attachedToRef) p.push(n.attachedToRef);
    return p;
  };
  const walk = (seeds, next) => {
    const seen = new Set();
    const stack = [...seeds];
    while (stack.length) {
      const n = stack.pop();
      if (!n || seen.has(n.id)) continue;
      seen.add(n.id);
      next(n).forEach((m) => stack.push(m));
    }
    return seen;
  };
  const fwd = walk(starts, succ);
  const bwd = walk(ends, pred);

  nodes.forEach((n) => {
    if (isCompensation(n)) return;
    const hasIn = incoming[n.id].length || is(n, 'bpmn:StartEvent') || is(n, 'bpmn:BoundaryEvent');
    if (!fwd.has(n.id) && hasIn) {
      add('error', n, 'Inatteignable : aucun chemin depuis un événement de début ne mène ici.');
    }
    const hasOut = outgoing[n.id].length || is(n, 'bpmn:EndEvent');
    if (!bwd.has(n.id) && hasOut && fwd.has(n.id)) {
      add('error', n, 'Aucun chemin depuis cet élément ne mène à un événement de fin.',
        'Le processus ne pourra jamais se terminer en passant par ici.');
    }
  });
}

/* ------------------------------------------------------------------ */
/* Exploration exhaustive de l’espace d’états                           */
/* ------------------------------------------------------------------ */

function explore(g, start) {
  const engine = makeEngine(g);
  const init = engine.initial(start);
  const initKey = keyOf(init);

  const states = new Map(); // clé -> { state, edges:[{t,to}], terminal, capped }
  const queue = [init];
  states.set(initKey, { state: init, edges: [] });
  let truncated = false;
  const unbounded = new Set();
  const unsync = new Set();

  while (queue.length) {
    const s = queue.shift();
    const k = keyOf(s);
    const entry = states.get(k);
    const over = Object.keys(s).filter((fid) => s[fid] > MAX_TOKENS_PER_FLOW);
    if (over.length) {
      over.forEach((fid) => unbounded.add(fid));
      entry.capped = true;
      continue;
    }
    Object.keys(s).forEach((fid) => { if (s[fid] > 1) unsync.add(fid); });
    const trs = engine.enabled(s);
    entry.terminal = !trs.length;
    for (const t of trs) {
      const ns = engine.apply(s, t);
      const nk = keyOf(ns);
      if (!states.has(nk)) {
        if (states.size >= MAX_STATES) { truncated = true; continue; }
        states.set(nk, { state: ns, edges: [] });
        queue.push(ns);
      }
      entry.edges.push({ t, to: nk });
    }
  }

  // États « sains » : ceux depuis lesquels on peut encore terminer proprement (aucun jeton restant)
  const rev = new Map();
  states.forEach((e, k) => e.edges.forEach((ed) => {
    if (!rev.has(ed.to)) rev.set(ed.to, []);
    rev.get(ed.to).push(k);
  }));
  const good = new Set();
  const stack = states.has('') ? [''] : [];
  while (stack.length) {
    const k = stack.pop();
    if (good.has(k)) continue;
    good.add(k);
    (rev.get(k) || []).forEach((p) => stack.push(p));
  }

  const deadlocks = [];
  states.forEach((e, k) => { if (e.terminal && k !== '') deadlocks.push(e.state); });

  // Boucles pièges : états qui ne peuvent ni terminer, ni aboutir à un blocage (exécution infinie)
  const doomed = new Set();
  const st2 = [];
  states.forEach((e, k) => { if ((e.terminal && k !== '') || e.capped) st2.push(k); });
  while (st2.length) {
    const k = st2.pop();
    if (doomed.has(k)) continue;
    doomed.add(k);
    (rev.get(k) || []).forEach((p) => st2.push(p));
  }
  const loopTraps = new Set();
  states.forEach((e, k) => {
    if (good.has(k) || doomed.has(k)) return;
    e.edges.forEach((ed) => { if (!good.has(ed.to)) ed.t.fired.forEach((n) => loopTraps.add(n.id)); });
  });

  // Couverture
  const coveredOk = new Set();
  const executed = new Set([start.id, ...Object.keys(init)]);
  if (good.has(initKey)) [start.id, ...Object.keys(init)].forEach((id) => coveredOk.add(id));
  states.forEach((e, k) => e.edges.forEach((ed) => {
    const ids = [...ed.t.fired.map((n) => n.id), ...ed.t.produce.map((f) => f.id)];
    ids.forEach((id) => executed.add(id));
    if (good.has(k) && good.has(ed.to)) ids.forEach((id) => coveredOk.add(id));
  }));

  // Scénarios : chemins de l’état initial à la fin (chaque transition au plus une fois par chemin)
  const scenarios = [];
  let scenariosTruncated = false;
  if (good.has(initKey)) {
    const used = new Set();
    const path = [];
    const dfs = (k) => {
      if (scenarios.length >= MAX_SCENARIOS) { scenariosTruncated = true; return; }
      if (k === '') { scenarios.push(path.slice()); return; }
      if (path.length > MAX_PATH_LEN) return;
      states.get(k).edges.forEach((ed, i) => {
        if (!good.has(ed.to)) return;
        const ek = k + '#' + i;
        if (used.has(ek)) return;
        used.add(ek);
        path.push(ed.t);
        dfs(ed.to);
        path.pop();
        used.delete(ek);
      });
    };
    dfs(initKey);
  }

  return {
    stateCount: states.size, truncated, deadlocks, loopTraps, unbounded, unsync,
    coveredOk, executed, scenarios, scenariosTruncated, canComplete: good.has(initKey),
    initFlows: Object.keys(init)
  };
}

function scenarioToSteps(start, initFlows, transitions) {
  const steps = [{ id: start.id, flows: initFlows }];
  transitions.forEach((t) => {
    t.fired.forEach((n, i) => {
      const last = i === t.fired.length - 1;
      steps.push({
        id: n.id,
        flows: last ? t.produce.map((f) => f.id) : [],
        decision: last && t.choice ? transitionLabel(t) : null
      });
    });
  });
  return steps;
}

/** Rattache chaque problème à l’un des critères affichés dans la check-list. */
function classify(message) {
  if (/Aucun événement de|sous-processus événementiel|aucun processus/.test(message)) return 'start-end';
  if (/Aucun flux|non relié|ne peut pas avoir de flux/.test(message)) return 'dangling';
  if (/Inatteignable|Jamais exécuté/.test(message)) return 'reach';
  if (/événement de fin|ne peut se terminer|n’aboutissent/.test(message)) return 'to-end';
  if (/Blocage|Boucle sans sortie|Multiplication|synchronisation/.test(message)) return 'runtime';
  return 'quality';
}

export const CRITERIA = [
  { rule: 'start-end', label: 'Chaque processus a un début et une fin' },
  { rule: 'dangling', label: 'Aucune tâche dans le vide (flux entrant et sortant partout)' },
  { rule: 'reach', label: 'Tous les éléments sont atteignables depuis un début' },
  { rule: 'to-end', label: 'Tous les chemins mènent à une fin' },
  { rule: 'runtime', label: 'Aucun blocage ni boucle infinie (simulation exhaustive)' },
  { rule: 'coverage', label: 'Couverture de 100 % par les scénarios' }
];

/* ------------------------------------------------------------------ */
/* Point d’entrée                                                       */
/* ------------------------------------------------------------------ */

export function analyze(definitions) {
  const issues = [];
  const scopes = collectScopes(definitions);
  const allIds = new Set();
  const coveredIds = new Set();
  const executedIds = new Set();
  const scenarios = [];
  const perScope = [];
  const byIdGlobal = {};
  const brokenScopeIds = new Set(); // éléments d’un périmètre qui ne peut jamais se terminer

  if (!scopes.length) {
    issues.push({ severity: 'error', elementId: null, elementName: 'Diagramme', scope: '',
      message: 'Le diagramme ne contient aucun processus.', hint: 'Commencez par placer un événement de début.' });
  }

  scopes.forEach((scope) => {
    const g = buildGraph(scope.container);
    Object.assign(byIdGlobal, g.byId);
    byIdGlobal[scope.container.id] = scope.container;
    const add = (severity, el, message, hint, extra) => issues.push({
      severity, elementId: el ? el.id : null, elementName: label(el), scope: scope.name, message, hint, ...extra
    });

    structuralChecks(scope, g, add);
    graphChecks(scope, g, add);
    if (scope.kind === 'adhoc') return;

    g.nodes.forEach((n) => { if (!isCompensation(n)) allIds.add(n.id); });
    g.flows.forEach((f) => allIds.add(f.id));

    const starts = g.nodes.filter((n) => is(n, 'bpmn:StartEvent'));
    const info = { name: scope.name, kind: scope.kind, id: scope.container.id, states: 0, truncated: false, scenarios: 0 };

    starts.forEach((start) => {
      const r = explore(g, start);
      info.states += r.stateCount;
      info.truncated = info.truncated || r.truncated || r.scenariosTruncated;
      r.coveredOk.forEach((id) => coveredIds.add(id));
      r.executed.forEach((id) => executedIds.add(id));
      const dyn = { dynamic: true };

      if (!r.canComplete) g.nodes.forEach((n) => brokenScopeIds.add(n.id));
      if (!r.canComplete && g.outgoing[start.id].length) {
        add('error', start, `Depuis « ${label(start)} », aucune exécution ne peut se terminer correctement.`, null, dyn);
      }
      const seenDead = new Set();
      r.deadlocks.forEach((st) => {
        Object.keys(st).forEach((fid) => {
          const f = g.byId[fid];
          const target = f && f.targetRef;
          if (!target || seenDead.has(target.id)) return;
          if (!g.outgoing[target.id].length && !is(target, 'bpmn:Gateway')) return; // déjà signalé : aucun flux sortant
          seenDead.add(target.id);
          const isJoin = is(target, 'bpmn:ParallelGateway');
          add('error', target, isJoin
            ? 'Blocage (deadlock) : cette jointure parallèle attend une branche qui ne viendra jamais.'
            : 'Blocage : un jeton reste coincé ici sans pouvoir continuer.',
          isJoin ? 'Une séparation exclusive (XOR) est probablement refermée par une jointure parallèle (ET). Fermez avec le même type de passerelle qu’à l’ouverture.' : null, dyn);
        });
      });
      const loopNodes = [...r.loopTraps].map((id) => g.byId[id]).filter((n) => n && is(n, 'bpmn:FlowNode'));
      if (loopNodes.length) {
        add('error', loopNodes[0], 'Boucle sans sortie : une fois dans cette boucle, le processus ne peut plus se terminer.',
          'Ajoutez une condition de sortie menant vers une fin.', dyn);
      }
      r.unbounded.forEach((fid) => add('error', g.byId[fid],
        'Multiplication infinie de jetons (boucle contenant une séparation parallèle jamais refermée).', null, dyn));
      r.unsync.forEach((fid) => {
        if (r.unbounded.has(fid)) return;
        const f = g.byId[fid];
        add('warning', f && f.targetRef ? f.targetRef : f,
          'Absence de synchronisation : plusieurs jetons arrivent ici (branches parallèles non refermées par une jointure ET).',
          'Refermez les branches parallèles avec une passerelle parallèle avant de continuer, sinon l’étape s’exécute plusieurs fois.', dyn);
      });
      if (r.truncated) {
        add('info', start, `Exploration limitée à ${MAX_STATES} états : modèle très combinatoire, résultats dynamiques partiels.`, null, dyn);
      }

      // Les entrelacements de branches parallèles donnent le même parcours : on les fusionne
      const signatures = new Set();
      r.scenarios.forEach((path) => {
        const steps = scenarioToSteps(start, r.initFlows, path);
        const sig = [...new Set(steps.flatMap((st) => [st.id, ...st.flows, st.decision ? st.id + '=' + st.decision : '']))].sort().join(',');
        if (signatures.has(sig)) return;
        signatures.add(sig);
        scenarios.push({ scope: scope.name, scopeId: scope.container.id, startId: start.id, steps });
        info.scenarios++;
      });
    });
    perScope.push(info);
  });

  // Éléments jamais exécutés dans un scénario qui aboutit
  allIds.forEach((id) => {
    if (coveredIds.has(id)) return;
    const el = byIdGlobal[id];
    if (!el || is(el, 'bpmn:SequenceFlow')) return;
    if (brokenScopeIds.has(id)) return; // conséquence d’une erreur déjà signalée sur le début
    if (issues.some((i) => i.elementId === id && i.severity === 'error')) return;
    issues.push({
      severity: 'error', elementId: id, elementName: label(el), scope: '', dynamic: true,
      message: executedIds.has(id)
        ? 'Exécuté uniquement dans des chemins qui n’aboutissent jamais à une fin.'
        : 'Jamais exécuté : aucun scénario ne passe par cet élément.'
    });
  });

  // Dédoublonnage + tri
  const seen = new Set();
  const unique = issues.filter((i) => {
    const k = i.severity + '|' + i.elementId + '|' + i.message;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const order = { error: 0, warning: 1, info: 2 };
  unique.sort((a, b) => order[a.severity] - order[b.severity]);
  unique.forEach((i) => (i.rule = classify(i.message)));

  // Jeu minimal de scénarios couvrant tous les éléments couverts (glouton)
  const sets = scenarios.map((s) => new Set(s.steps.flatMap((st) => [st.id, ...st.flows])));
  const toCover = new Set(coveredIds);
  const chosen = [];
  while (toCover.size) {
    let best = -1, bestGain = 0;
    sets.forEach((set, i) => {
      if (chosen.includes(i)) return;
      let gain = 0;
      set.forEach((id) => { if (toCover.has(id)) gain++; });
      if (gain > bestGain) { bestGain = gain; best = i; }
    });
    if (best < 0) break;
    chosen.push(best);
    sets[best].forEach((id) => toCover.delete(id));
  }
  chosen.forEach((i) => (scenarios[i].essential = true));

  const isFlow = (id) => byIdGlobal[id] && is(byIdGlobal[id], 'bpmn:SequenceFlow');
  const nodeIds = [...allIds].filter((id) => !isFlow(id));
  const flowIds = [...allIds].filter(isFlow);
  const cov = (ids) => ids.filter((id) => coveredIds.has(id)).length;
  const pct = (ids) => (ids.length ? Math.round((100 * cov(ids)) / ids.length) : 100);

  const errors = unique.filter((i) => i.severity === 'error').length;
  return {
    valid: errors === 0 && scopes.length > 0,
    errors,
    warnings: unique.filter((i) => i.severity === 'warning').length,
    infos: unique.filter((i) => i.severity === 'info').length,
    issues: unique,
    coverage: {
      nodes: pct(nodeIds), flows: pct(flowIds),
      nodesCovered: cov(nodeIds), nodesTotal: nodeIds.length,
      flowsCovered: cov(flowIds), flowsTotal: flowIds.length,
      coveredIds: [...coveredIds].filter((id) => allIds.has(id)),
      uncoveredIds: [...allIds].filter((id) => !coveredIds.has(id))
    },
    scenarios,
    essentialCount: chosen.length,
    scopes: perScope,
    labelOf: (id) => label(byIdGlobal[id])
  };
}
