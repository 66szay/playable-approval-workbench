export function createObjectModel() {
  return {
    nodeList: [],
    nodeIndex: new Map(),
    children: new Map(),
    expanded: new Set(),
    selectedId: null,
    selected: null,
    selectedIds: new Set(),
    inspected: new Map(),
    rangeAnchor: null,
    treeOrder: [],
    multiSelect: false,
  };
}

// Single full-edition document. Keep review history when replacing the preview.
export function createState() {
  return {
    review: { sessions: [], active: null, browseId: null, filter: 'review', captures: new Set() },
    player: {
      iframe: null,
      ready: false,
      paused: false,
      picking: false,
      pickBottom: false,
      capabilities: {},
      metric: {},
      epoch: 0,
    },
    scene: createObjectModel(),
    editing: {
      dirtyInputs: false,
      busy: false,
      undoStack: [],
      transformTool: 'hand',
      gesture: null,
      slide: null,
    },
    tools: { brush: null, workbench: null, fileDrop: null, gizmo: null, worldControls: null },
  };
}
