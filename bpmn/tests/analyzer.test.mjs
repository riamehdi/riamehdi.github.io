// Tests de l’analyseur : node bpmn/tests/analyzer.test.mjs
import assert from 'node:assert/strict';
import { analyze } from '../analyzer.js';

const PARENT = {
  StartEvent: 'Event', EndEvent: 'Event', IntermediateCatchEvent: 'Event', IntermediateThrowEvent: 'Event', BoundaryEvent: 'Event',
  Event: 'FlowNode', Task: 'Activity', UserTask: 'Task', ServiceTask: 'Task', SubProcess: 'Activity', Activity: 'FlowNode',
  ExclusiveGateway: 'Gateway', ParallelGateway: 'Gateway', InclusiveGateway: 'Gateway', EventBasedGateway: 'Gateway', Gateway: 'FlowNode',
  FlowNode: 'FlowElement', SequenceFlow: 'FlowElement', Process: 'RootElement', TerminateEventDefinition: 'EventDefinition'
};
function mk(type, props = {}) {
  return {
    $type: 'bpmn:' + type, ...props,
    $instanceOf(t) {
      let c = type;
      while (c) { if ('bpmn:' + c === t) return true; c = PARENT[c]; }
      return false;
    }
  };
}
/** nodes: { id: 'Type' | ['Type', props] }, flows: [[src, tgt, name?]] */
function proc(nodes, flows) {
  const els = {};
  Object.entries(nodes).forEach(([id, d]) => {
    const [type, props] = Array.isArray(d) ? d : [d, {}];
    els[id] = mk(type, { id, name: id, ...props });
  });
  Object.values(els).forEach((e) => { if (e.attachedTo) e.attachedToRef = els[e.attachedTo]; });
  const fl = flows.map(([s, t, name], i) => mk('SequenceFlow', { id: `f${i}_${s}_${t}`, sourceRef: els[s], targetRef: els[t], name }));
  return { rootElements: [mk('Process', { id: 'P', flowElements: [...Object.values(els), ...fl] })] };
}
const msgs = (r) => r.issues.filter((i) => i.severity === 'error').map((i) => `${i.elementId}: ${i.message}`);
let n = 0;
const test = (name, fn) => { fn(); n++; console.log('✓', name); };

test('processus linéaire valide', () => {
  const r = analyze(proc({ S: 'StartEvent', A: 'Task', E: 'EndEvent' }, [['S', 'A'], ['A', 'E']]));
  assert.equal(r.errors, 0, msgs(r).join('\n'));
  assert.equal(r.coverage.nodes, 100);
  assert.equal(r.scenarios.length, 1);
});

test('XOR ouvert et fermé : 2 scénarios, 100 %', () => {
  const r = analyze(proc(
    { S: 'StartEvent', G: 'ExclusiveGateway', A: 'Task', B: 'Task', J: 'ExclusiveGateway', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A', 'Oui'], ['G', 'B', 'Non'], ['A', 'J'], ['B', 'J'], ['J', 'E']]));
  assert.equal(r.errors, 0, msgs(r).join('\n'));
  assert.equal(r.scenarios.length, 2);
  assert.equal(r.essentialCount, 2);
  assert.equal(r.coverage.flows, 100);
});

test('XOR fermé par un ET : blocage détecté', () => {
  const r = analyze(proc(
    { S: 'StartEvent', G: 'ExclusiveGateway', A: 'Task', B: 'Task', J: 'ParallelGateway', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A', 'Oui'], ['G', 'B', 'Non'], ['A', 'J'], ['B', 'J'], ['J', 'E']]));
  assert.ok(msgs(r).some((m) => m.startsWith('J:') && m.includes('deadlock')), msgs(r).join('\n'));
  assert.ok(!r.valid);
});

test('ET ouvert / ET fermé valide, ET fermé par XOR = non synchronisé', () => {
  const ok = analyze(proc(
    { S: 'StartEvent', G: 'ParallelGateway', A: 'Task', B: 'Task', J: 'ParallelGateway', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A'], ['G', 'B'], ['A', 'J'], ['B', 'J'], ['J', 'E']]));
  assert.equal(ok.errors, 0, msgs(ok).join('\n'));
  const ko = analyze(proc(
    { S: 'StartEvent', G: 'ParallelGateway', A: 'Task', B: 'Task', J: 'ExclusiveGateway', C: 'Task', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A'], ['G', 'B'], ['A', 'J'], ['B', 'J'], ['J', 'C'], ['C', 'E']]));
  assert.ok(ko.issues.some((i) => i.severity === 'warning' && i.message.includes('synchronisation')));
});

test('tâche dans le vide + impasse + pas de fin', () => {
  const r = analyze(proc({ S: 'StartEvent', A: 'Task', X: 'Task' }, [['S', 'A']]));
  const m = msgs(r).join('\n');
  assert.match(m, /X: Aucun flux entrant/);
  assert.match(m, /A: Aucun flux sortant/);
  assert.match(m, /P: Aucun événement de fin/);
});

test('boucle sans sortie', () => {
  const r = analyze(proc(
    { S: 'StartEvent', A: 'Task', B: 'Task', G: 'ExclusiveGateway', C: 'Task', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A', 'boucle'], ['A', 'B'], ['B', 'A'], ['G', 'C', 'fin'], ['C', 'E']]));
  assert.ok(msgs(r).some((m) => /fin|Boucle/.test(m)), msgs(r).join('\n'));
});

test('boucle avec sortie : valide', () => {
  const r = analyze(proc(
    { S: 'StartEvent', A: 'Task', G: 'ExclusiveGateway', M: 'ExclusiveGateway', E: 'EndEvent' },
    [['S', 'M'], ['M', 'A'], ['A', 'G'], ['G', 'M', 'Recommencer'], ['G', 'E', 'OK']]));
  assert.equal(r.errors, 0, msgs(r).join('\n'));
  assert.equal(r.coverage.flows, 100);
});

test('événement attaché (erreur) couvert', () => {
  const r = analyze(proc(
    { S: 'StartEvent', A: 'Task', B: ['BoundaryEvent', { attachedTo: 'A' }], C: 'Task', E: 'EndEvent', E2: 'EndEvent' },
    [['S', 'A'], ['A', 'E'], ['B', 'C'], ['C', 'E2']]));
  assert.equal(r.errors, 0, msgs(r).join('\n'));
  assert.equal(r.coverage.nodes, 100);
  assert.equal(r.scenarios.length, 2);
});

test('inclusive ouvert/fermé valide', () => {
  const r = analyze(proc(
    { S: 'StartEvent', G: 'InclusiveGateway', A: 'Task', B: 'Task', J: 'InclusiveGateway', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A', 'a'], ['G', 'B', 'b'], ['A', 'J'], ['B', 'J'], ['J', 'E']]));
  assert.equal(r.errors, 0, msgs(r).join('\n'));
  assert.equal(r.scenarios.length >= 3, true);
  assert.ok(!r.issues.some((i) => i.message.includes('synchronisation')));
});

test('branche morte derrière un deadlock = non couverte', () => {
  const r = analyze(proc(
    { S: 'StartEvent', G: 'ExclusiveGateway', A: 'Task', B: 'Task', J: 'ParallelGateway', C: 'Task', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A', 'x'], ['G', 'B', 'y'], ['A', 'J'], ['B', 'J'], ['J', 'C'], ['C', 'E']]));
  assert.ok(r.coverage.uncoveredIds.includes('C'));
});

test('tâche sans sortie ne compte pas comme une fin', () => {
  const r = analyze(proc(
    { S: 'StartEvent', G: 'ExclusiveGateway', A: 'Task', B: 'Task', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A', 'x'], ['G', 'B', 'y'], ['A', 'E']]));
  assert.equal(r.scenarios.length, 1);
  assert.ok(r.coverage.uncoveredIds.includes('B') || msgs(r).some((m) => m.startsWith('B:')));
  assert.ok(!msgs(r).some((m) => m.includes('Boucle')), msgs(r).join('\n'));
});

test('chemin vers un blocage ≠ boucle', () => {
  const r = analyze(proc(
    { S: 'StartEvent', G: 'ExclusiveGateway', A: 'Task', B: 'Task', J: 'ParallelGateway', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A', 'x'], ['G', 'B', 'y'], ['A', 'J'], ['B', 'J'], ['J', 'E']]));
  assert.ok(!msgs(r).some((m) => m.includes('Boucle')), msgs(r).join('\n'));
});

test('entrelacements parallèles fusionnés', () => {
  const r = analyze(proc(
    { S: 'StartEvent', G: 'ParallelGateway', A: 'Task', B: 'Task', C: 'Task', J: 'ParallelGateway', E: 'EndEvent' },
    [['S', 'G'], ['G', 'A'], ['G', 'B'], ['G', 'C'], ['A', 'J'], ['B', 'J'], ['C', 'J'], ['J', 'E']]));
  assert.equal(r.scenarios.length, 1);
});

console.log(`\n${n} tests OK`);
