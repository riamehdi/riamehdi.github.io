# riamehdi.github.io

## Atelier BPMN — `/bpmn/`

Outil en ligne (100 % navigateur, aucune donnée envoyée) pour **modéliser, simuler et valider** des processus métier BPMN 2.0.

- **Modéliser** : éditeur BPMN complet (bpmn-js), import/export `.bpmn`, export SVG, brouillon sauvegardé automatiquement.
- **Valider** (en continu, à chaque modification) :
  - chaque processus a un début et une fin ;
  - aucune tâche « dans le vide » (sans flux entrant ou sortant) ;
  - tous les éléments sont atteignables depuis un début et mènent à une fin ;
  - exécution exhaustive par jetons : détection des blocages (ex. XOR refermé par un ET), boucles sans sortie, branches parallèles non synchronisées ;
  - **couverture** : % d’éléments et de flux exécutés par au moins un scénario complet.
- **Scénarios** : liste de tous les chemins début → fin, jeu minimal couvrant 100 %, export du plan de test en CSV, rejeu animé.
- **Simuler** : jetons animés sur le diagramme, choix des branches aux décisions, couverture cumulée de vos essais.

Tests de l’analyseur : `node bpmn/tests/analyzer.test.mjs`
