import { analyze, CRITERIA } from './analyzer.js';
import { Simulator } from './simulator.js';
import { EXAMPLES, BLANK } from './examples.js';
import { is, label } from './semantics.js';

const $ = (s) => document.querySelector(s);
const STORAGE_KEY = 'atelier-bpmn:draft';

/* ---------------- traduction de l’éditeur ---------------- */

const FR = {
  'Activate hand tool': 'Outil main (déplacer la vue)',
  'Activate lasso tool': 'Outil lasso (sélection)',
  'Activate create/remove space tool': 'Créer / supprimer de l’espace',
  'Activate global connect tool': 'Outil de connexion',
  'Create start event': 'Événement de début',
  'Create intermediate/boundary event': 'Événement intermédiaire / attaché',
  'Create end event': 'Événement de fin',
  'Create gateway': 'Passerelle',
  'Create task': 'Tâche',
  'Create expanded sub-process': 'Sous-processus',
  'Create data object reference': 'Objet de données',
  'Create data store reference': 'Stock de données',
  'Create pool/participant': 'Bassin / participant',
  'Create group': 'Groupe',
  'Append end event': 'Ajouter une fin',
  'Append gateway': 'Ajouter une passerelle',
  'Append task': 'Ajouter une tâche',
  'Append intermediate/boundary event': 'Ajouter un événement intermédiaire',
  'Append text annotation': 'Ajouter une annotation',
  'Add text annotation': 'Ajouter une annotation',
  'Change element': 'Changer le type',
  'Change type': 'Changer le type',
  'Delete': 'Supprimer',
  'Connect using sequence/message flow or association': 'Relier (flux)',
  'Connect to other element': 'Relier à un autre élément',
  'Connect using association': 'Relier par association',
  'Add lane above': 'Ajouter un couloir au-dessus',
  'Add lane below': 'Ajouter un couloir en dessous',
  'Divide into two lanes': 'Diviser en deux couloirs',
  'Divide into three lanes': 'Diviser en trois couloirs',
  'Search in diagram': 'Rechercher dans le diagramme',
  'Task': 'Tâche', 'User task': 'Tâche utilisateur', 'Service task': 'Tâche service', 'Send task': 'Tâche d’envoi',
  'Receive task': 'Tâche de réception', 'Manual task': 'Tâche manuelle', 'Business rule task': 'Règle métier',
  'Script task': 'Tâche script', 'Call activity': 'Appel d’activité', 'Sub-process (collapsed)': 'Sous-processus (réduit)',
  'Sub-process (expanded)': 'Sous-processus (étendu)', 'Exclusive gateway': 'Passerelle exclusive (XOR)',
  'Parallel gateway': 'Passerelle parallèle (ET)', 'Inclusive gateway': 'Passerelle inclusive (OU)',
  'Complex gateway': 'Passerelle complexe', 'Event-based gateway': 'Passerelle événementielle',
  'Start event': 'Événement de début', 'End event': 'Événement de fin', 'Intermediate throw event': 'Événement intermédiaire émis',
  'Message start event': 'Début message', 'Timer start event': 'Début minuterie', 'Conditional start event': 'Début conditionnel',
  'Signal start event': 'Début signal', 'Message end event': 'Fin message', 'Error end event': 'Fin erreur',
  'Terminate end event': 'Fin terminale (arrête tout)', 'Escalation end event': 'Fin escalade', 'Signal end event': 'Fin signal',
  'Message intermediate catch event': 'Réception de message', 'Timer intermediate catch event': 'Attente (minuterie)',
  'Sequence flow': 'Flux de séquence', 'Default flow': 'Flux par défaut', 'Conditional flow': 'Flux conditionnel'
};
function customTranslate(template, replacements) {
  replacements = replacements || {};
  return (FR[template] || template).replace(/{([^}]+)}/g, (_, key) => replacements[key] || '{' + key + '}');
}

/* ---------------- initialisation ---------------- */

if (!window.BpmnJS) {
  $('#load-error').hidden = false;
  throw new Error('bpmn-js indisponible');
}

const modeler = new window.BpmnJS({
  container: '#canvas',
  keyboard: { bindTo: document },
  additionalModules: [{ translate: ['value', customTranslate] }]
});
const canvas = modeler.get('canvas');
const registry = modeler.get('elementRegistry');
const overlays = modeler.get('overlays');
const eventBus = modeler.get('eventBus');

let report = null;
let currentName = 'processus';
const filters = { error: true, warning: true, info: false };

const sim = new Simulator(modeler, {
  onChange: renderSimState,
  onLog: addLog
});

/* ---------------- chargement / sauvegarde ---------------- */

async function openXML(xml, name) {
  if (sim.active) toggleSim(false);
  try {
    const { warnings } = await modeler.importXML(xml);
    if (warnings && warnings.length) console.warn(warnings);
    canvas.zoom('fit-viewport', 'auto');
    if (name) currentName = name.replace(/\.(bpmn|xml)$/i, '');
    validate();
    persist();
  } catch (err) {
    console.error(err);
    toast('Fichier BPMN illisible : ' + err.message);
  }
}

async function persist() {
  try {
    const { xml } = await modeler.saveXML({ format: true });
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ xml, name: currentName }));
  } catch (e) { /* stockage indisponible : on ignore */ }
}

function download(content, filename, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

$('#btn-new').addEventListener('click', () => {
  if (!confirm('Créer un nouveau diagramme ? Le diagramme actuel sera remplacé (pensez à l’enregistrer).')) return;
  currentName = 'processus';
  openXML(BLANK);
});
EXAMPLES.forEach((ex) => {
  const o = document.createElement('option');
  o.value = ex.id; o.textContent = ex.title;
  $('#sel-example').appendChild(o);
});
$('#sel-example').addEventListener('change', (e) => {
  const ex = EXAMPLES.find((x) => x.id === e.target.value);
  e.target.value = '';
  if (ex) openXML(ex.xml, ex.id);
});
$('#btn-open').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) openXML(await f.text(), f.name);
  e.target.value = '';
});
$('#btn-save').addEventListener('click', async () => {
  const { xml } = await modeler.saveXML({ format: true });
  download(xml, currentName + '.bpmn', 'application/xml');
});
$('#btn-svg').addEventListener('click', async () => {
  const { svg } = await modeler.saveSVG();
  download(svg, currentName + '.svg', 'image/svg+xml');
});

// Glisser-déposer d’un fichier
const wrap = $('#canvas-wrap');
wrap.addEventListener('dragover', (e) => { e.preventDefault(); });
wrap.addEventListener('drop', async (e) => {
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (!f) return;
  e.preventDefault();
  openXML(await f.text(), f.name);
});

/* ---------------- validation ---------------- */

let validateTimer;
eventBus.on('commandStack.changed', () => {
  clearTimeout(validateTimer);
  validateTimer = setTimeout(() => { validate(); persist(); }, 400);
});

function resolveElement(id) {
  if (!id) return null;
  const el = registry.get(id);
  if (el) return el;
  // Processus : on se rattache au bassin (participant) qui le représente
  return registry.find((e) => e.businessObject && e.businessObject.processRef && e.businessObject.processRef.id === id) || null;
}

function validate() {
  const defs = modeler.getDefinitions();
  if (!defs) return;
  try {
    report = analyze(defs);
  } catch (err) {
    console.error(err);
    toast('Erreur pendant l’analyse : ' + err.message);
    return;
  }
  renderReport();
  if (!sim.active) paintDiagram();
}

function clearPaint() {
  overlays.remove({ type: 'issue' });
  registry.getAll().forEach((el) => {
    ['issue-error', 'issue-warning', 'cov-ok', 'cov-miss'].forEach((m) => canvas.removeMarker(el, m));
  });
}

function paintDiagram() {
  clearPaint();
  if (!report) return;
  if ($('#chk-coverage').checked) {
    report.coverage.coveredIds.forEach((id) => registry.get(id) && canvas.addMarker(id, 'cov-ok'));
    report.coverage.uncoveredIds.forEach((id) => registry.get(id) && canvas.addMarker(id, 'cov-miss'));
  }
  if (!$('#chk-overlay').checked) return;
  const byEl = new Map();
  report.issues.filter((i) => i.severity !== 'info').forEach((i) => {
    const el = resolveElement(i.elementId);
    if (!el || el === canvas.getRootElement() || el.type === 'label') return;
    if (!byEl.has(el.id)) byEl.set(el.id, { el, list: [] });
    byEl.get(el.id).list.push(i);
  });
  byEl.forEach(({ el, list }) => {
    const sev = list.some((i) => i.severity === 'error') ? 'error' : 'warning';
    canvas.addMarker(el, 'issue-' + sev);
    const badge = document.createElement('div');
    badge.className = 'issue-badge ' + sev;
    badge.textContent = list.length > 1 ? list.length : '!';
    badge.title = list.map((i) => '• ' + i.message).join('\n');
    badge.addEventListener('click', () => { showTab('validation'); focusElement(el.id); });
    const pos = el.waypoints
      ? { top: midpoint(el).y - minY(el) - 10, left: midpoint(el).x - minX(el) - 10 }
      : { top: -10, right: 10 };
    overlays.add(el.id, 'issue', { position: pos, html: badge });
  });
}

const minX = (c) => Math.min(...c.waypoints.map((p) => p.x));
const minY = (c) => Math.min(...c.waypoints.map((p) => p.y));
function midpoint(c) {
  const pts = c.waypoints;
  const i = Math.floor((pts.length - 1) / 2);
  return { x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 };
}

function focusElement(id) {
  const el = resolveElement(id);
  if (!el) return;
  if (el !== canvas.getRootElement()) {
    try { canvas.scrollToElement(el); } catch (e) { /* élément sur un autre plan */ }
    if (!sim.active) modeler.get('selection').select(el);
    canvas.addMarker(el, 'flash');
    setTimeout(() => canvas.removeMarker(el, 'flash'), 1200);
  }
}

function setMeter(bar, text, pct, detail) {
  const b = $(bar);
  b.style.width = pct + '%';
  b.className = pct === 100 ? '' : pct >= 70 ? 'mid' : 'low';
  $(text).textContent = pct + ' %';
  $(text).title = detail || '';
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function renderReport() {
  const r = report;
  const cov = r.coverage;
  const full = cov.nodes === 100 && cov.flows === 100;

  // Carte de statut
  const card = $('#status-card');
  let cls, icon, title, text;
  if (r.errors) {
    cls = 'err'; icon = '❌'; title = `${r.errors} erreur${r.errors > 1 ? 's' : ''} à corriger`;
    text = 'Le processus n’est pas encore correct. Cliquez sur un problème pour le localiser.';
  } else if (r.warnings) {
    cls = 'warn'; icon = '✅'; title = 'Processus valide';
    text = `Structure et exécution correctes. ${r.warnings} point${r.warnings > 1 ? 's' : ''} d’amélioration conseillé${r.warnings > 1 ? 's' : ''}.`;
  } else {
    cls = 'ok'; icon = '✅'; title = 'Processus valide';
    text = 'Chaque chemin a un début et une fin, aucune tâche n’est dans le vide et 100 % des éléments sont couverts.';
  }
  card.className = 'card ' + cls;
  card.innerHTML = `<div class="icon">${icon}</div><div><div class="title">${title}</div><div class="muted small">${text}</div></div>`;

  setMeter('#cov-nodes-bar', '#cov-nodes', cov.nodes, `${cov.nodesCovered} / ${cov.nodesTotal} éléments`);
  setMeter('#cov-flows-bar', '#cov-flows', cov.flows, `${cov.flowsCovered} / ${cov.flowsTotal} flux`);

  // Critères
  $('#checklist').innerHTML = CRITERIA.map((c) => {
    const n = c.rule === 'coverage' ? (full ? 0 : 1) : r.issues.filter((i) => i.rule === c.rule && i.severity === 'error').length;
    const extra = c.rule === 'coverage' ? ` <span class="muted small">(${cov.nodes} % / ${cov.flows} %)</span>` : n ? ` <span class="muted small">(${n})</span>` : '';
    return `<li class="${n ? 'ko' : 'ok'}"><span class="s">${n ? '✗' : '✓'}</span><span>${c.label}${extra}</span></li>`;
  }).join('');

  // Problèmes
  ['error', 'warning', 'info'].forEach((s) => ($('#n-' + s).textContent = r[s === 'error' ? 'errors' : s === 'warning' ? 'warnings' : 'infos']));
  const shown = r.issues.filter((i) => filters[i.severity]);
  $('#issues').innerHTML = shown.length ? shown.map((i, k) => `
    <li class="${i.severity}" data-k="${k}">
      <div><span class="el">${esc(i.elementName)}</span>${i.dynamic ? '<span class="tag">simulation</span>' : ''}
      ${i.scope ? `<span class="scope"> · ${esc(i.scope)}</span>` : ''}</div>
      <div>${esc(i.message)}</div>
      ${i.hint ? `<div class="hint">💡 ${esc(i.hint)}</div>` : ''}
    </li>`).join('') : `<li class="empty" style="border:0;background:none;cursor:default">Aucun problème${filters.info ? '' : ' (hors conseils)'}.</li>`;
  $('#issues').querySelectorAll('li[data-k]').forEach((li) =>
    li.addEventListener('click', () => focusElement(shown[+li.dataset.k].elementId)));

  // Badges & statut
  $('#badge-errors').textContent = r.errors || '';
  $('#badge-scen').textContent = r.scenarios.length || '';
  const pill = $('#live-status');
  pill.className = 'pill ' + (r.errors ? 'err' : 'ok');
  pill.textContent = r.errors ? `${r.errors} erreur${r.errors > 1 ? 's' : ''} · couverture ${cov.nodes} %` : `Valide · couverture ${cov.nodes} %`;

  renderScenarios();
}

document.querySelectorAll('.filter').forEach((b) => b.addEventListener('click', () => {
  filters[b.dataset.sev] = !filters[b.dataset.sev];
  b.classList.toggle('on', filters[b.dataset.sev]);
  renderReport();
}));
$('#chk-overlay').addEventListener('change', () => !sim.active && paintDiagram());
$('#chk-coverage').addEventListener('change', () => !sim.active && paintDiagram());

/* ---------------- scénarios ---------------- */

function scenarioSummary(s) {
  const parts = [];
  s.steps.forEach((st) => {
    const el = registry.get(st.id);
    const bo = el && el.businessObject;
    if (!bo) return;
    if (is(bo, 'bpmn:Gateway')) {
      if (st.decision) parts.push(`<span class="dec">${esc(label(bo))} : ${esc(st.decision)}</span>`);
    } else if (is(bo, 'bpmn:EndEvent')) {
      parts.push(`<span class="end">■ ${esc(label(bo))}</span>`);
    } else if (is(bo, 'bpmn:BoundaryEvent')) {
      parts.push(`<span class="dec">⚡ ${esc(label(bo))}</span>`);
    } else {
      parts.push(esc(label(bo)));
    }
  });
  return parts.join(' → ');
}

function visibleScenarios() {
  if (!report) return [];
  const all = report.scenarios.map((s, i) => ({ ...s, index: i + 1 }));
  return $('#chk-essential').checked ? all.filter((s) => s.essential) : all;
}

function renderScenarios() {
  const r = report;
  const list = visibleScenarios();
  const scopesTxt = r.scopes.length > 1 ? ` répartis sur ${r.scopes.length} (sous-)processus` : '';
  $('#scen-summary').innerHTML = r.scenarios.length
    ? `<b>${r.scenarios.length}</b> scénario${r.scenarios.length > 1 ? 's' : ''} possible${r.scenarios.length > 1 ? 's' : ''} du début à la fin${scopesTxt}. <b>${r.essentialCount}</b> ${r.essentialCount > 1 ? 'suffisent' : 'suffit'} pour tout couvrir (${r.coverage.nodes} % des éléments).`
      + (r.scopes.some((s) => s.truncated) ? '<br><span class="muted small">Modèle très combinatoire : liste partielle.</span>' : '')
    : 'Aucun scénario ne va d’un début jusqu’à une fin. Corrigez les erreurs de validation.';
  $('#scenarios').innerHTML = list.map((s, k) => `
    <li data-k="${k}">
      <div class="scen-head">
        <b>Scénario ${s.index} ${s.essential ? '<span class="star" title="Fait partie du jeu minimal">★</span>' : ''}</b>
        <span class="muted small">${esc(s.scope)} · ${s.steps.length} étapes</span>
      </div>
      <div class="scen-path">${scenarioSummary(s)}</div>
      <div class="scen-actions">
        <button class="small-btn primary" data-act="play">▶ Rejouer</button>
        <button class="small-btn" data-act="show">Surligner</button>
      </div>
    </li>`).join('');
  $('#scenarios').querySelectorAll('li').forEach((li) => {
    const s = list[+li.dataset.k];
    li.querySelector('[data-act="play"]').addEventListener('click', () => {
      showTab('sim');
      if (!sim.active) toggleSim(true);
      $('#sim-log').innerHTML = '';
      sim.resetCoverage();
      sim.replay(s);
    });
    li.querySelector('[data-act="show"]').addEventListener('click', () => {
      $('#scenarios').querySelectorAll('li').forEach((x) => x.classList.remove('hl'));
      li.classList.add('hl');
      highlightScenario(s);
    });
  });
}
$('#chk-essential').addEventListener('change', renderScenarios);

function highlightScenario(s) {
  if (sim.active) toggleSim(false);
  $('#chk-coverage').checked = false;
  paintDiagram();
  const ids = new Set(s.steps.flatMap((st) => [st.id, ...st.flows]));
  ids.forEach((id) => registry.get(id) && canvas.addMarker(id, 'cov-ok'));
}

$('#btn-csv').addEventListener('click', () => {
  if (!report || !report.scenarios.length) { toast('Aucun scénario à exporter.'); return; }
  const rows = [['Scénario', 'Essentiel', 'Processus', 'Étape', 'Élément', 'Type', 'Décision', 'Résultat attendu']];
  report.scenarios.forEach((s, i) => {
    let n = 0;
    s.steps.forEach((st) => {
      const el = registry.get(st.id);
      const bo = el && el.businessObject;
      if (!bo) return;
      if (is(bo, 'bpmn:Gateway') && !st.decision) return;
      n++;
      rows.push([i + 1, s.essential ? 'oui' : 'non', s.scope, n, label(bo), (bo.$type || '').replace('bpmn:', ''),
        st.decision || '', is(bo, 'bpmn:EndEvent') ? 'Fin : ' + label(bo) : '']);
    });
  });
  const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  download(csv, currentName + '-plan-de-test.csv', 'text/csv;charset=utf-8');
});

/* ---------------- simulation ---------------- */

function toggleSim(on) {
  if (on) {
    clearPaint();
    sim.enter();
    showTab('sim');
  } else {
    sim.exit();
    paintDiagram();
  }
  renderSimState();
}
$('#btn-sim').addEventListener('click', () => toggleSim(!sim.active));
$('#btn-sim2').addEventListener('click', () => toggleSim(!sim.active));
$('#btn-pause').addEventListener('click', () => sim.setPaused(!sim.paused));
$('#btn-reset').addEventListener('click', () => { sim.stopReplay(); sim.resetRun(); addLog('↺ Jetons retirés.', 'info'); });
$('#btn-reset-cov').addEventListener('click', () => sim.resetCoverage());
$('#speed').addEventListener('input', (e) => {
  sim.setSpeed(+e.target.value);
  $('#speed-val').textContent = '×' + e.target.value;
});

function renderSimState() {
  const on = sim.active;
  ['#btn-sim', '#btn-sim2'].forEach((s) => {
    const b = $(s);
    b.textContent = on ? '■ Arrêter la simulation' : (s === '#btn-sim' ? '▶ Simuler' : '▶ Démarrer');
    b.classList.toggle('stop', on);
  });
  $('#btn-pause').disabled = !on;
  $('#btn-reset').disabled = !on;
  $('#btn-pause').textContent = sim.paused ? '▶ Reprendre' : '⏸ Pause';
  const c = sim.coverage();
  setMeter('#sim-cov-bar', '#sim-cov', c.pct, `${c.done} / ${c.total}`);
  $('#sim-status').textContent = !on ? 'Simulation arrêtée.'
    : sim.replaying ? 'Rejeu d’un scénario en cours…'
    : `${sim.instances} instance${sim.instances > 1 ? 's' : ''} lancée${sim.instances > 1 ? 's' : ''} · ${sim.tokensCount()} jeton${sim.tokensCount() > 1 ? 's' : ''} en cours${sim.paused ? ' · en pause' : ''}`;
}

function addLog(text, kind) {
  const li = document.createElement('li');
  li.className = kind || '';
  li.textContent = text;
  const log = $('#sim-log');
  log.appendChild(li);
  while (log.children.length > 300) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

/* ---------------- onglets & divers ---------------- */

function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

/* ---------------- démarrage ---------------- */

(function boot() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (e) { saved = null; }
  if (saved && saved.xml) {
    currentName = saved.name || currentName;
    openXML(saved.xml);
  } else {
    openXML(EXAMPLES[0].xml, EXAMPLES[0].id);
  }
  renderSimState();
})();
