/**
 * Sémantique d’exécution BPMN (jeu de jetons), partagée par l’analyseur
 * et le simulateur interactif.
 *
 * Un état = nombre de jetons sur chaque flux de séquence.
 * Une transition = un élément qui s’exécute : il consomme des jetons sur
 * ses flux entrants et en produit sur ses flux sortants.
 */

export const is = (el, type) => !!el && typeof el.$instanceOf === 'function' && el.$instanceOf(type);

export const eventDef = (el, type) => (el.eventDefinitions || []).some((d) => is(d, type));

export function isCompensation(el) {
  return !!el.isForCompensation || eventDef(el, 'bpmn:CompensateEventDefinition');
}

export function typeLabel(el) {
  const t = (el.$type || '').replace('bpmn:', '');
  const map = {
    StartEvent: 'Début', EndEvent: 'Fin', Task: 'Tâche', UserTask: 'Tâche utilisateur',
    ServiceTask: 'Tâche service', ScriptTask: 'Tâche script', ManualTask: 'Tâche manuelle',
    SendTask: 'Tâche d’envoi', ReceiveTask: 'Tâche de réception', BusinessRuleTask: 'Règle métier',
    CallActivity: 'Appel d’activité', SubProcess: 'Sous-processus', Transaction: 'Transaction',
    AdHocSubProcess: 'Sous-processus ad hoc',
    ExclusiveGateway: 'Passerelle exclusive', ParallelGateway: 'Passerelle parallèle',
    InclusiveGateway: 'Passerelle inclusive', EventBasedGateway: 'Passerelle événementielle',
    ComplexGateway: 'Passerelle complexe', IntermediateCatchEvent: 'Événement intermédiaire',
    IntermediateThrowEvent: 'Événement intermédiaire', BoundaryEvent: 'Événement attaché',
    SequenceFlow: 'Flux', Process: 'Processus', Participant: 'Participant'
  };
  return map[t] || t;
}

export const label = (el) => {
  if (!el) return '?';
  const n = (el.name || '').trim().replace(/\s+/g, ' ');
  return n || typeLabel(el);
};

/** Libellé lisible d’un flux : son nom, sinon « → cible ». */
export function flowLabel(f) {
  const n = (f.name || '').trim();
  if (n) return n;
  return f.targetRef ? '→ ' + label(f.targetRef) : f.id;
}

/* ------------------------------------------------------------------ */

export function collectScopes(definitions) {
  const scopes = [];
  const participantName = {};
  (definitions.rootElements || []).forEach((root) => {
    if (is(root, 'bpmn:Collaboration')) {
      (root.participants || []).forEach((p) => {
        if (p.processRef) participantName[p.processRef.id] = p.name;
      });
    }
  });

  function visit(container, kind, name, parent) {
    const elements = container.flowElements || [];
    const hasContent = elements.some((e) => is(e, 'bpmn:FlowNode'));
    if (kind === 'process' && !hasContent) return;
    const scope = { container, kind, name, parent };
    scopes.push(scope);
    elements.forEach((e) => {
      if (is(e, 'bpmn:SubProcess')) {
        const k = e.triggeredByEvent ? 'eventSubProcess' : is(e, 'bpmn:AdHocSubProcess') ? 'adhoc' : 'subProcess';
        visit(e, k, label(e), scope);
      }
    });
  }

  (definitions.rootElements || []).forEach((root) => {
    if (is(root, 'bpmn:Process')) {
      visit(root, 'process', (participantName[root.id] || root.name || 'Processus').trim(), null);
    }
  });
  return scopes;
}

export function buildGraph(container) {
  const elements = container.flowElements || [];
  const allNodes = elements.filter((e) => is(e, 'bpmn:FlowNode'));
  const flows = elements.filter((e) => is(e, 'bpmn:SequenceFlow'));
  const byId = {};
  allNodes.forEach((n) => (byId[n.id] = n));
  flows.forEach((f) => (byId[f.id] = f));

  const incoming = {}, outgoing = {}, boundaries = {};
  allNodes.forEach((n) => { incoming[n.id] = []; outgoing[n.id] = []; boundaries[n.id] = []; });
  flows.forEach((f) => {
    if (f.sourceRef && outgoing[f.sourceRef.id]) outgoing[f.sourceRef.id].push(f);
    if (f.targetRef && incoming[f.targetRef.id]) incoming[f.targetRef.id].push(f);
  });
  allNodes.filter((n) => is(n, 'bpmn:BoundaryEvent')).forEach((b) => {
    if (b.attachedToRef && boundaries[b.attachedToRef.id]) boundaries[b.attachedToRef.id].push(b);
  });
  // Les sous-processus événementiels ne font pas partie du flot principal
  const nodes = allNodes.filter((n) => !(is(n, 'bpmn:SubProcess') && n.triggeredByEvent));
  return { nodes, allNodes, flows, byId, incoming, outgoing, boundaries };
}

export function subsets(arr, max = 4) {
  if (arr.length > max) return [...arr.map((a) => [a]), arr];
  const res = [];
  for (let m = 1; m < (1 << arr.length); m++) res.push(arr.filter((_, i) => m & (1 << i)));
  return res;
}

export const keyOf = (state) =>
  Object.keys(state).filter((k) => state[k] > 0).sort().map((k) => `${k}:${state[k]}`).join('|');

/**
 * Moteur d’exécution pour un périmètre (processus ou sous-processus).
 */
export function makeEngine(g) {
  const { nodes, outgoing, incoming, boundaries } = g;

  // Jointure inclusive : quels flux peuvent encore « alimenter » un flux d’entrée donné
  const reachCache = {};
  function flowsReaching(targetFlow, gatewayId) {
    const k = targetFlow.id + '@' + gatewayId;
    if (reachCache[k]) return reachCache[k];
    const seen = new Set();
    const stack = [targetFlow];
    while (stack.length) {
      const f = stack.pop();
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      const src = f.sourceRef;
      if (!src || src.id === gatewayId || !incoming[src.id]) continue;
      incoming[src.id].forEach((x) => stack.push(x));
      if (is(src, 'bpmn:BoundaryEvent') && src.attachedToRef && incoming[src.attachedToRef.id]) {
        incoming[src.attachedToRef.id].forEach((x) => stack.push(x));
      }
    }
    seen.delete(targetFlow.id);
    reachCache[k] = seen;
    return seen;
  }

  const linkCatch = {};
  nodes.forEach((n) => {
    if (is(n, 'bpmn:IntermediateCatchEvent') && eventDef(n, 'bpmn:LinkEventDefinition')) {
      const def = n.eventDefinitions.find((d) => is(d, 'bpmn:LinkEventDefinition'));
      const nm = ((def && def.name) || n.name || '').trim();
      (linkCatch[nm] = linkCatch[nm] || []).push(n);
    }
  });

  function enabled(state) {
    const tr = [];
    const marked = (f) => (state[f.id] || 0) > 0;
    nodes.forEach((n) => {
      if (is(n, 'bpmn:StartEvent') || is(n, 'bpmn:BoundaryEvent')) return;
      const inc = incoming[n.id];
      const out = outgoing[n.id];
      if (!inc.length) return;

      if (is(n, 'bpmn:ParallelGateway')) {
        if (inc.every(marked)) tr.push({ node: n, consume: inc, produce: out, fired: [n] });
        return;
      }
      if (is(n, 'bpmn:InclusiveGateway') || is(n, 'bpmn:ComplexGateway')) {
        const m = inc.filter(marked);
        if (!m.length) return;
        const waiting = inc.filter((f) => !marked(f)).some((f) => {
          const up = flowsReaching(f, n.id);
          return Object.keys(state).some((fid) => state[fid] > 0 && up.has(fid));
        });
        if (waiting) return;
        const choices = out.length > 1 ? subsets(out) : [out];
        choices.forEach((c) => tr.push({ node: n, consume: m, produce: c, fired: [n], choice: out.length > 1 }));
        return;
      }
      inc.filter(marked).forEach((f) => {
        if (is(n, 'bpmn:ExclusiveGateway') || is(n, 'bpmn:EventBasedGateway')) {
          out.forEach((o) => tr.push({ node: n, consume: [f], produce: [o], fired: [n], choice: out.length > 1 }));
          return;
        }
        if (is(n, 'bpmn:EndEvent')) {
          tr.push({ node: n, consume: [f], produce: [], fired: [n], terminate: eventDef(n, 'bpmn:TerminateEventDefinition') });
          return;
        }
        if (is(n, 'bpmn:IntermediateThrowEvent') && eventDef(n, 'bpmn:LinkEventDefinition')) {
          const def = n.eventDefinitions.find((d) => is(d, 'bpmn:LinkEventDefinition'));
          const nm = ((def && def.name) || n.name || '').trim();
          const targets = linkCatch[nm] || [];
          targets.forEach((c) => tr.push({ node: n, consume: [f], produce: outgoing[c.id], fired: [n, c] }));
          return;
        }
        // Activités et événements intermédiaires
        // Sans flux sortant ni événement attaché : le jeton reste bloqué (impasse)
        if (!out.length && !(boundaries[n.id] || []).some((b) => outgoing[b.id].length)) return;
        const conditional = out.filter((o) => o.conditionExpression);
        let normal = [out];
        if (conditional.length && out.length > 1) {
          const uncond = out.filter((o) => !o.conditionExpression && !(n.default && n.default.id === o.id));
          normal = subsets(conditional).map((s) => [...uncond, ...s]);
          if (n.default) normal.push(out.filter((o) => o.id === n.default.id));
        }
        if (out.length) normal.forEach((p) => tr.push({ node: n, consume: [f], produce: p, fired: [n], choice: normal.length > 1 }));
        (boundaries[n.id] || []).forEach((b) => {
          if (isCompensation(b)) return;
          const bo = outgoing[b.id];
          if (b.cancelActivity === false) {
            tr.push({ node: n, consume: [f], produce: [...out, ...bo], fired: [n, b], boundary: b, choice: true });
          } else {
            tr.push({ node: n, consume: [f], produce: bo, fired: [n, b], boundary: b, choice: true });
          }
        });
      });
    });
    return tr;
  }

  function apply(state, t) {
    if (t.terminate) return {};
    const s = { ...state };
    t.consume.forEach((f) => { s[f.id] = (s[f.id] || 0) - 1; if (s[f.id] <= 0) delete s[f.id]; });
    t.produce.forEach((f) => { s[f.id] = (s[f.id] || 0) + 1; });
    return s;
  }

  function initial(start) {
    const s = {};
    outgoing[start.id].forEach((f) => (s[f.id] = (s[f.id] || 0) + 1));
    return s;
  }

  return { enabled, apply, initial };
}

/** Libellé d’une option de choix (pour le simulateur et les scénarios). */
export function transitionLabel(t) {
  if (t.boundary) {
    return '⚡ ' + label(t.boundary) + (t.boundary.cancelActivity === false ? ' (en parallèle)' : '');
  }
  if (!t.produce.length) return 'Terminer';
  return t.produce.map(flowLabel).join(' + ');
}
