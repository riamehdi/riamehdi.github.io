/**
 * Simulateur interactif : fait circuler des jetons animés sur le diagramme.
 * - Cliquez ▶ sur un événement de début pour lancer une instance.
 * - Les étapes sans ambiguïté s’enchaînent automatiquement.
 * - Aux décisions (passerelles, événements attachés), vous choisissez la branche.
 */
import {
  is, label, collectScopes, buildGraph, makeEngine, transitionLabel
} from './semantics.js';

const SVGNS = 'http://www.w3.org/2000/svg';

export class Simulator {
  constructor(modeler, hooks = {}) {
    this.modeler = modeler;
    this.canvas = modeler.get('canvas');
    this.registry = modeler.get('elementRegistry');
    this.overlays = modeler.get('overlays');
    this.eventBus = modeler.get('eventBus');
    this.hooks = hooks;
    this.active = false;
    this.paused = false;
    this.speed = 1;
    this.busy = 0;
    this.visited = new Set();
    this.timer = null;

    // Bloque l’édition pendant la simulation (le déplacement du canevas reste possible)
    const block = (e) => {
      if (this.active && e.element && e.element !== this.canvas.getRootElement()) return false;
    };
    ['element.mousedown', 'element.dblclick'].forEach((evt) => this.eventBus.on(evt, 3000, block));
  }

  /* ---------------- cycle de vie ---------------- */

  enter() {
    if (this.active) return;
    this.active = true;
    this.paused = false;
    document.body.classList.add('sim-mode');
    try { this.modeler.get('keyboard').unbind(); } catch (e) { /* ignore */ }
    this.modeler.get('selection').select(null);
    this.layer = this.canvas.getLayer('sim-tokens', 1000);
    this.build();
    this.resetRun();
    this.log('Simulation démarrée. Cliquez ▶ sur un événement de début.', 'info');
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    this.stopReplay();
    clearTimeout(this.timer);
    this.clearOverlays();
    this.clearMarkers();
    this.layer && (this.layer.innerHTML = '');
    document.body.classList.remove('sim-mode');
    try { this.modeler.get('keyboard').bind(document); } catch (e) { /* ignore */ }
    this.emit();
  }

  build() {
    const defs = this.modeler.getDefinitions();
    this.scopes = collectScopes(defs)
      .filter((s) => s.kind === 'process' || s.kind === 'eventSubProcess')
      .map((s) => {
        const g = buildGraph(s.container);
        return { ...s, g, engine: makeEngine(g) };
      });
    this.trackable = new Set();
    this.scopes.forEach((s) => {
      s.g.nodes.forEach((n) => this.trackable.add(n.id));
      s.g.flows.forEach((f) => this.trackable.add(f.id));
    });
  }

  resetRun() {
    clearTimeout(this.timer);
    this.state = {};
    this.instances = 0;
    this.finished = false;
    this.layer.innerHTML = '';
    this.clearOverlays();
    this.canvas && this.registry.getAll().forEach((el) => {
      this.canvas.removeMarker(el, 'sim-stuck');
      this.canvas.removeMarker(el, 'sim-active');
    });
    this.drawStartButtons();
    this.renderTokens();
    this.emit();
  }

  resetCoverage() {
    this.visited.clear();
    this.clearMarkers();
    this.emit();
  }

  setPaused(p) {
    this.paused = p;
    if (!p) this.schedule();
    this.emit();
  }

  setSpeed(s) { this.speed = s; }

  /* ---------------- moteur ---------------- */

  tokensCount() {
    return Object.values(this.state).reduce((a, b) => a + b, 0);
  }

  startInstance(scope, start) {
    this.instances++;
    this.visit(start.id);
    this.flash(start.id);
    this.log(`▶ Instance ${this.instances} démarrée : « ${label(start)} »`, 'start');
    const produced = scope.g.outgoing[start.id];
    this.animateFlows(produced, () => {
      produced.forEach((f) => (this.state[f.id] = (this.state[f.id] || 0) + 1));
      this.renderTokens();
      this.schedule();
    });
  }

  allTransitions() {
    const list = [];
    this.scopes.forEach((s) => s.engine.enabled(this.state).forEach((t) => list.push({ scope: s, t })));
    // Regroupe par élément + jetons consommés : une décision = un groupe de plusieurs options
    const groups = new Map();
    list.forEach((x) => {
      const k = x.t.node.id + '|' + x.t.consume.map((f) => f.id).sort().join(',');
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(x);
    });
    return [...groups.values()];
  }

  schedule() {
    clearTimeout(this.timer);
    if (!this.active || this.paused || this.replaying) return;
    this.timer = setTimeout(() => this.step(), 120 / this.speed);
  }

  step() {
    if (!this.active || this.busy) return;
    const groups = this.allTransitions();
    this.clearChoiceOverlays();
    const auto = groups.find((g) => g.length === 1);
    if (auto) { this.fire(auto[0].t); return; }
    if (groups.length) {
      groups.forEach((g) => this.drawChoice(g));
      this.emit();
      return;
    }
    // Plus rien d’exécutable
    const remaining = this.tokensCount();
    if (remaining === 0) {
      if (this.instances && !this.finished) {
        this.finished = true;
        this.log('✅ Toutes les instances sont terminées correctement.', 'ok');
      }
    } else {
      const stuck = new Set();
      Object.keys(this.state).forEach((fid) => {
        const f = this.scopes.map((s) => s.g.byId[fid]).find(Boolean);
        if (f && f.targetRef) stuck.add(f.targetRef.id);
      });
      stuck.forEach((id) => this.registry.get(id) && this.canvas.addMarker(id, 'sim-stuck'));
      this.log(`⛔ Blocage : ${remaining} jeton(s) ne peuvent plus avancer (${[...stuck].map((id) => '« ' + this.labelOf(id) + ' »').join(', ')}).`, 'error');
    }
    this.drawStartButtons();
    this.emit();
  }

  fire(t) {
    this.clearChoiceOverlays();
    // Consomme immédiatement
    if (t.terminate) {
      this.state = {};
    } else {
      t.consume.forEach((f) => {
        this.state[f.id]--;
        if (this.state[f.id] <= 0) delete this.state[f.id];
      });
    }
    this.renderTokens();
    t.fired.forEach((n) => { this.visit(n.id); this.flash(n.id); });
    t.produce.forEach((f) => this.visit(f.id));

    const n = t.node;
    if (is(n, 'bpmn:EndEvent')) {
      this.log(`■ Fin atteinte : « ${label(n)} »${t.terminate ? ' (arrêt de toutes les branches)' : ''}`, 'end');
    } else if (t.choice) {
      this.log(`◆ « ${label(n)} » → ${transitionLabel(t)}`, 'decision');
    } else if (!is(n, 'bpmn:Gateway')) {
      this.log(`● ${label(n)}`, 'step');
    }

    const delay = is(n, 'bpmn:Activity') ? 450 : 150;
    this.busy++;
    setTimeout(() => {
      this.animateFlows(t.produce, () => {
        t.produce.forEach((f) => (this.state[f.id] = (this.state[f.id] || 0) + 1));
        this.busy--;
        this.renderTokens();
        this.emit();
        this.schedule();
      });
    }, delay / this.speed);
  }

  /* ---------------- rejouer un scénario de l’analyse ---------------- */

  async replay(scenario) {
    if (!this.active) this.enter();
    this.resetRun();
    this.clearStartButtons();
    this.replaying = true;
    const token = (this.replayToken = {});
    this.log(`↻ Rejeu du scénario (${scenario.steps.length} étapes)`, 'start');
    for (const st of scenario.steps) {
      if (this.replayToken !== token || !this.active) return;
      while (this.paused && this.replayToken === token) await wait(150);
      this.visit(st.id);
      this.flash(st.id);
      const el = this.registry.get(st.id);
      if (el && el.businessObject) {
        const bo = el.businessObject;
        if (is(bo, 'bpmn:BoundaryEvent')) this.log(`⚡ ${label(bo)}${bo.cancelActivity === false ? ' (en parallèle)' : ''}`, 'decision');
        else if (st.decision) this.log(`◆ « ${label(bo)} » → ${st.decision}`, 'decision');
        else if (is(bo, 'bpmn:EndEvent')) this.log(`■ Fin : « ${label(bo)} »`, 'end');
        else if (is(bo, 'bpmn:StartEvent')) this.log(`▶ « ${label(bo)} »`, 'start');
        else if (!is(bo, 'bpmn:Gateway')) this.log(`● ${label(bo)}`, 'step');
      }
      await wait((is(el && el.businessObject, 'bpmn:Activity') ? 450 : 150) / this.speed);
      const flows = st.flows.map((id) => ({ id }));
      st.flows.forEach((id) => this.visit(id));
      await new Promise((r) => this.animateFlows(flows, r));
    }
    if (this.replayToken === token) {
      this.log('✅ Scénario terminé.', 'ok');
      this.replaying = false;
      this.drawStartButtons();
      this.emit();
    }
  }

  stopReplay() {
    this.replayToken = null;
    this.replaying = false;
  }

  /* ---------------- rendu ---------------- */

  labelOf(id) {
    const el = this.registry.get(id);
    return el ? label(el.businessObject) : id;
  }

  visit(id) {
    if (!this.visited.has(id)) this.visited.add(id);
    if (this.registry.get(id)) this.canvas.addMarker(id, 'sim-visited');
  }

  flash(id) {
    if (!this.registry.get(id)) return;
    this.canvas.addMarker(id, 'sim-active');
    setTimeout(() => this.registry.get(id) && this.canvas.removeMarker(id, 'sim-active'), 500 / this.speed + 200);
  }

  clearMarkers() {
    this.registry.getAll().forEach((el) => {
      ['sim-visited', 'sim-active', 'sim-stuck'].forEach((m) => this.canvas.removeMarker(el, m));
    });
  }

  clearOverlays() {
    this.overlays.remove({ type: 'sim-start' });
    this.overlays.remove({ type: 'sim-choice' });
  }

  clearStartButtons() { this.overlays.remove({ type: 'sim-start' }); }
  clearChoiceOverlays() { this.overlays.remove({ type: 'sim-choice' }); }

  drawStartButtons() {
    this.clearStartButtons();
    if (!this.active) return;
    this.scopes.forEach((s) => {
      s.g.nodes.filter((n) => is(n, 'bpmn:StartEvent')).forEach((start) => {
        if (!this.registry.get(start.id)) return;
        const btn = document.createElement('button');
        btn.className = 'sim-btn-start';
        btn.title = s.kind === 'eventSubProcess' ? 'Déclencher ce sous-processus événementiel' : 'Démarrer une instance';
        btn.textContent = s.kind === 'eventSubProcess' ? '⚡' : '▶';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.replaying) { this.stopReplay(); this.resetRun(); }
          this.startInstance(s, start);
        });
        this.overlays.add(start.id, 'sim-start', { position: { top: -34, left: 4 }, html: btn });
      });
    });
  }

  drawChoice(group) {
    const node = group[0].t.node;
    if (!this.registry.get(node.id)) return;
    const box = document.createElement('div');
    box.className = 'sim-choice';
    const title = document.createElement('div');
    title.className = 'sim-choice-title';
    title.textContent = is(node, 'bpmn:Gateway') ? (node.name || 'Quelle branche ?') : 'Comment se termine cette étape ?';
    box.appendChild(title);
    if (!is(node, 'bpmn:Gateway')) {
      // option « normale » en premier
      group.sort((a, b) => (a.t.boundary ? 1 : 0) - (b.t.boundary ? 1 : 0));
    }
    const normalCount = group.filter((x) => !x.t.boundary).length;
    group.forEach(({ t }) => {
      const b = document.createElement('button');
      if (t.boundary || is(node, 'bpmn:Gateway')) b.textContent = transitionLabel(t);
      else b.textContent = '✓ Terminer normalement' + (normalCount > 1 ? ' : ' + transitionLabel(t) : '');
      if (t.boundary) b.className = 'is-boundary';
      b.addEventListener('click', (e) => { e.stopPropagation(); this.fire(t); });
      box.appendChild(b);
    });
    const el = this.registry.get(node.id);
    this.overlays.add(node.id, 'sim-choice', { position: { top: el.height + 6, left: -10 }, html: box });
  }

  renderTokens() {
    if (!this.layer) return;
    this.layer.querySelectorAll('.sim-token-static').forEach((n) => n.remove());
    Object.entries(this.state).forEach(([fid, count]) => {
      const c = this.registry.get(fid);
      if (!c || !c.waypoints) return;
      const p = pointBeforeEnd(c.waypoints, 14);
      const g = document.createElementNS(SVGNS, 'g');
      g.setAttribute('class', 'sim-token-static');
      g.appendChild(circle(p.x, p.y, 9, 'sim-token'));
      if (count > 1) {
        const t = document.createElementNS(SVGNS, 'text');
        t.setAttribute('x', p.x); t.setAttribute('y', p.y + 4);
        t.setAttribute('text-anchor', 'middle');
        t.setAttribute('class', 'sim-token-count');
        t.textContent = count;
        g.appendChild(t);
      }
      this.layer.appendChild(g);
    });
  }

  animateFlows(flows, done) {
    const list = flows.map((f) => this.registry.get(f.id)).filter((c) => c && c.waypoints);
    if (!list.length) { done(); return; }
    let remaining = list.length;
    list.forEach((c) => {
      const pts = c.waypoints;
      const total = pathLength(pts);
      const duration = Math.max(250, Math.min(1400, total * 3.2)) / this.speed;
      const dot = circle(pts[0].x, pts[0].y, 9, 'sim-token');
      this.layer.appendChild(dot);
      const t0 = performance.now();
      const frame = (now) => {
        const k = Math.min(1, (now - t0) / duration);
        const p = pointAt(pts, total * k * (1 - 14 / Math.max(total, 15)));
        dot.setAttribute('cx', p.x);
        dot.setAttribute('cy', p.y);
        if (k < 1 && this.active) requestAnimationFrame(frame);
        else {
          dot.remove();
          if (--remaining === 0) done();
        }
      };
      requestAnimationFrame(frame);
    });
  }

  /* ---------------- état exposé à l’interface ---------------- */

  coverage() {
    const total = this.trackable ? this.trackable.size : 0;
    const done = [...this.visited].filter((id) => this.trackable && this.trackable.has(id)).length;
    return { total, done, pct: total ? Math.round((100 * done) / total) : 0 };
  }

  emit() {
    this.hooks.onChange && this.hooks.onChange({
      active: this.active, paused: this.paused, tokens: this.tokensCount(),
      instances: this.instances, coverage: this.coverage(), replaying: !!this.replaying
    });
  }

  log(text, kind) {
    this.hooks.onLog && this.hooks.onLog(text, kind);
  }
}

/* ---------------- géométrie ---------------- */

function circle(x, y, r, cls) {
  const c = document.createElementNS(SVGNS, 'circle');
  c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', r);
  c.setAttribute('class', cls);
  return c;
}
function pathLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return l;
}
function pointAt(pts, dist) {
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (dist <= seg || i === pts.length - 1) {
      const k = seg ? Math.min(1, dist / seg) : 0;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * k, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * k };
    }
    dist -= seg;
  }
  return pts[pts.length - 1];
}
function pointBeforeEnd(pts, back) {
  const total = pathLength(pts);
  return pointAt(pts, Math.max(0, total - back));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
