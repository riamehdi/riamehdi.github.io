/**
 * Diagrammes d’exemple. Un petit générateur produit le XML BPMN + DI
 * à partir d’une description compacte.
 */

const SIZE = {
  task: [100, 80], event: [36, 36], gateway: [50, 50]
};
const KIND = {
  startEvent: 'event', endEvent: 'event', intermediateCatchEvent: 'event', intermediateThrowEvent: 'event', boundaryEvent: 'event',
  exclusiveGateway: 'gateway', parallelGateway: 'gateway', inclusiveGateway: 'gateway', eventBasedGateway: 'gateway'
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function build({ id, name, nodes, flows }) {
  const inc = {}, out = {};
  flows.forEach((f) => {
    (out[f.from] = out[f.from] || []).push(f.id);
    (inc[f.to] = inc[f.to] || []).push(f.id);
  });
  const sem = nodes.map((n) => {
    const attrs = Object.entries(n.attrs || {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
    const children = [
      ...(inc[n.id] || []).map((f) => `<bpmn:incoming>${f}</bpmn:incoming>`),
      ...(out[n.id] || []).map((f) => `<bpmn:outgoing>${f}</bpmn:outgoing>`),
      n.inner || ''
    ].join('');
    return `    <bpmn:${n.type} id="${n.id}"${n.name ? ` name="${esc(n.name)}"` : ''}${attrs}>${children}</bpmn:${n.type}>`;
  }).join('\n');
  const semFlows = flows.map((f) =>
    `    <bpmn:sequenceFlow id="${f.id}"${f.name ? ` name="${esc(f.name)}"` : ''} sourceRef="${f.from}" targetRef="${f.to}" />`).join('\n');
  const shapes = nodes.map((n) => {
    const [w, h] = SIZE[KIND[n.type] || 'task'];
    const marker = KIND[n.type] === 'gateway' ? ' isMarkerVisible="true"' : '';
    return `      <bpmndi:BPMNShape id="${n.id}_di" bpmnElement="${n.id}"${marker}><dc:Bounds x="${n.x}" y="${n.y}" width="${w}" height="${h}" /></bpmndi:BPMNShape>`;
  }).join('\n');
  const edges = flows.map((f) =>
    `      <bpmndi:BPMNEdge id="${f.id}_di" bpmnElement="${f.id}">${f.wp.map(([x, y]) => `<di:waypoint x="${x}" y="${y}" />`).join('')}</bpmndi:BPMNEdge>`).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="Definitions_${id}" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${id}" name="${esc(name)}" isExecutable="false">
${sem}
${semFlows}
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram_${id}">
    <bpmndi:BPMNPlane id="Plane_${id}" bpmnElement="${id}">
${shapes}
${edges}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;
}

const commande = build({
  id: 'Process_Commande', name: 'Traitement d’une commande',
  nodes: [
    { id: 'Start', type: 'startEvent', name: 'Commande reçue', x: 152, y: 182 },
    { id: 'Verifier', type: 'task', name: 'Vérifier la commande', x: 240, y: 160 },
    { id: 'GwStock', type: 'exclusiveGateway', name: 'Stock disponible ?', x: 395, y: 175 },
    { id: 'Split', type: 'parallelGateway', x: 495, y: 175 },
    { id: 'Preparer', type: 'task', name: 'Préparer le colis', x: 600, y: 80 },
    { id: 'Facturer', type: 'task', name: 'Facturer le client', x: 600, y: 240 },
    { id: 'Join', type: 'parallelGateway', x: 755, y: 175 },
    { id: 'Expedier', type: 'task', name: 'Expédier le colis', x: 860, y: 160 },
    { id: 'Retard', type: 'boundaryEvent', name: 'Retard 48 h', x: 892, y: 222,
      attrs: { attachedToRef: 'Expedier', cancelActivity: 'false' }, inner: '<bpmn:timerEventDefinition id="Timer_1" />' },
    { id: 'Prevenir', type: 'task', name: 'Prévenir le client', x: 860, y: 320 },
    { id: 'EndPrevenu', type: 'endEvent', name: 'Client prévenu', x: 1012, y: 342 },
    { id: 'EndLivree', type: 'endEvent', name: 'Commande livrée', x: 1012, y: 182 },
    { id: 'Informer', type: 'task', name: 'Informer le client de la rupture', x: 370, y: 320 },
    { id: 'EndAnnulee', type: 'endEvent', name: 'Commande annulée', x: 532, y: 342 }
  ],
  flows: [
    { id: 'F1', from: 'Start', to: 'Verifier', wp: [[188, 200], [240, 200]] },
    { id: 'F2', from: 'Verifier', to: 'GwStock', wp: [[340, 200], [395, 200]] },
    { id: 'F3', from: 'GwStock', to: 'Split', name: 'Oui', wp: [[445, 200], [495, 200]] },
    { id: 'F4', from: 'Split', to: 'Preparer', wp: [[520, 175], [520, 120], [600, 120]] },
    { id: 'F5', from: 'Split', to: 'Facturer', wp: [[520, 225], [520, 280], [600, 280]] },
    { id: 'F6', from: 'Preparer', to: 'Join', wp: [[700, 120], [780, 120], [780, 175]] },
    { id: 'F7', from: 'Facturer', to: 'Join', wp: [[700, 280], [780, 280], [780, 225]] },
    { id: 'F8', from: 'Join', to: 'Expedier', wp: [[805, 200], [860, 200]] },
    { id: 'F9', from: 'Expedier', to: 'EndLivree', wp: [[960, 200], [1012, 200]] },
    { id: 'F10', from: 'Retard', to: 'Prevenir', wp: [[910, 258], [910, 320]] },
    { id: 'F11', from: 'Prevenir', to: 'EndPrevenu', wp: [[960, 360], [1012, 360]] },
    { id: 'F12', from: 'GwStock', to: 'Informer', name: 'Non', wp: [[420, 225], [420, 320]] },
    { id: 'F13', from: 'Informer', to: 'EndAnnulee', wp: [[470, 360], [532, 360]] }
  ]
});

const reclamation = build({
  id: 'Process_Reclamation', name: 'Traitement d’une réclamation',
  nodes: [
    { id: 'Start', type: 'startEvent', name: 'Réclamation reçue', x: 152, y: 182 },
    { id: 'Merge', type: 'exclusiveGateway', x: 235, y: 175 },
    { id: 'Analyser', type: 'task', name: 'Analyser la réclamation', x: 330, y: 160 },
    { id: 'GwComplet', type: 'exclusiveGateway', name: 'Dossier complet ?', x: 485, y: 175 },
    { id: 'Demander', type: 'task', name: 'Demander des compléments', x: 460, y: 300 },
    { id: 'Traiter', type: 'task', name: 'Traiter et répondre', x: 590, y: 160 },
    { id: 'End', type: 'endEvent', name: 'Réclamation clôturée', x: 742, y: 182 }
  ],
  flows: [
    { id: 'F1', from: 'Start', to: 'Merge', wp: [[188, 200], [235, 200]] },
    { id: 'F2', from: 'Merge', to: 'Analyser', wp: [[285, 200], [330, 200]] },
    { id: 'F3', from: 'Analyser', to: 'GwComplet', wp: [[430, 200], [485, 200]] },
    { id: 'F4', from: 'GwComplet', to: 'Traiter', name: 'Oui', wp: [[535, 200], [590, 200]] },
    { id: 'F5', from: 'Traiter', to: 'End', wp: [[690, 200], [742, 200]] },
    { id: 'F6', from: 'GwComplet', to: 'Demander', name: 'Non', wp: [[510, 225], [510, 300]] },
    { id: 'F7', from: 'Demander', to: 'Merge', wp: [[460, 340], [260, 340], [260, 225]] }
  ]
});

const erreurs = build({
  id: 'Process_Erreurs', name: 'Demande d’achat (avec erreurs)',
  nodes: [
    { id: 'Start', type: 'startEvent', name: 'Besoin identifié', x: 152, y: 182 },
    { id: 'Saisir', type: 'task', name: 'Saisir la demande', x: 240, y: 160 },
    { id: 'GwMontant', type: 'exclusiveGateway', name: 'Montant > 1000 € ?', x: 395, y: 175 },
    { id: 'Manager', type: 'task', name: 'Validation manager', x: 500, y: 80 },
    { id: 'Auto', type: 'task', name: 'Validation automatique', x: 500, y: 240 },
    { id: 'Controler', type: 'task', name: 'Contrôler les pièces', x: 370, y: 330 },
    { id: 'Join', type: 'parallelGateway', x: 655, y: 175 },
    { id: 'Commander', type: 'task', name: 'Passer la commande', x: 760, y: 160 },
    { id: 'End', type: 'endEvent', name: 'Commande passée', x: 912, y: 182 },
    { id: 'Archiver', type: 'task', name: 'Archiver la demande', x: 560, y: 380 }
  ],
  flows: [
    { id: 'F1', from: 'Start', to: 'Saisir', wp: [[188, 200], [240, 200]] },
    { id: 'F2', from: 'Saisir', to: 'GwMontant', wp: [[340, 200], [395, 200]] },
    { id: 'F3', from: 'GwMontant', to: 'Manager', name: 'Oui', wp: [[420, 175], [420, 120], [500, 120]] },
    { id: 'F4', from: 'GwMontant', to: 'Auto', name: 'Non', wp: [[445, 200], [470, 200], [470, 280], [500, 280]] },
    { id: 'F5', from: 'GwMontant', to: 'Controler', name: 'Incomplet', wp: [[420, 225], [420, 330]] },
    { id: 'F6', from: 'Manager', to: 'Join', wp: [[600, 120], [680, 120], [680, 175]] },
    { id: 'F7', from: 'Auto', to: 'Join', wp: [[600, 280], [680, 280], [680, 225]] },
    { id: 'F8', from: 'Join', to: 'Commander', wp: [[705, 200], [760, 200]] },
    { id: 'F9', from: 'Commander', to: 'End', wp: [[860, 200], [912, 200]] }
  ]
});

const vide = build({
  id: 'Process_1', name: 'Nouveau processus',
  nodes: [{ id: 'StartEvent_1', type: 'startEvent', x: 152, y: 182 }],
  flows: []
});

export const EXAMPLES = [
  { id: 'commande', title: 'Traitement d’une commande (valide)', xml: commande },
  { id: 'reclamation', title: 'Réclamation avec boucle (valide)', xml: reclamation },
  { id: 'erreurs', title: 'Demande d’achat (contient des erreurs)', xml: erreurs }
];
export const BLANK = vide;
