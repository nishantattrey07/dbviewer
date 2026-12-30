import { compareNames, type Declaration, type RelationshipCatalog } from "./catalog";
import { validDrawing } from "./drawing-contract";
import { routeProjection, type Drawing, type Route } from "./router";

export type LinkState = "drawn" | "list-only" | "unresolved" | "hidden";
export type LinkLedger = Readonly<Record<LinkState, number>>;
export type Neighborhood = Readonly<{
  focus: string;
  direct: readonly Declaration[];
  further: readonly Declaration[];
}>;
export type NeighborhoodLayout = Readonly<{
  drawing: Drawing;
  page: number;
  pages: number;
  ledger: LinkLedger;
  states: ReadonlyMap<string, LinkState>;
}>;

const usable = (index: RelationshipCatalog, edge: Declaration) => {
  if (edge.hidden || edge.issue || edge.parent === undefined) return false;
  const child = index.objects.get(edge.child), parent = index.objects.get(edge.parent);
  return !!child && !!parent && child.kind !== "view" && parent.kind !== "view" &&
    index.visible(edge.child) && index.visible(edge.parent);
};

/** Keep direct declarations separate from links that touch only their peers. */
export function neighborhood(index: RelationshipCatalog, focus: string): Neighborhood {
  const direct = index.directDeclarations(focus);
  const peers = new Set<string>();
  for (const edge of direct) {
    if (!usable(index, edge)) continue;
    if (edge.child !== focus) peers.add(edge.child);
    if (edge.parent !== focus) peers.add(edge.parent!);
  }
  const further = new Map<string, Declaration>();
  for (const peer of [...peers].sort(compareNames)) {
    for (const edge of index.adjacent(peer)) {
      if (edge.child === focus || edge.parent === focus) continue;
      further.set(edge.key, edge);
    }
  }
  const extras = [...further.values()].sort((a, b) => compareNames(a.child, b.child) || a.fk.id - b.fk.id);
  return { focus, direct, further: extras };
}

const peerLists = (model: Neighborhood, index: RelationshipCatalog) => {
  const incoming: string[] = [], outgoing: string[] = [];
  const inSeen = new Set<string>(), outSeen = new Set<string>();
  for (const edge of model.direct) {
    if (!usable(index, edge)) continue;
    if (edge.parent === model.focus && edge.child !== model.focus && !inSeen.has(edge.child)) {
      incoming.push(edge.child); inSeen.add(edge.child);
    }
    if (edge.child === model.focus && edge.parent !== undefined && edge.parent !== model.focus && !outSeen.has(edge.parent)) {
      outgoing.push(edge.parent); outSeen.add(edge.parent);
    }
  }
  const pagesByKey = new Map<string, number>();
  const pageOf = (names: string[]) => new Map(names.map((name, i) => [name, Math.floor(i / 3)]));
  const left = pageOf(incoming), right = pageOf(outgoing);
  for (const edge of model.direct) {
    const page = edge.parent === model.focus ? left.get(edge.child) : right.get(edge.parent ?? model.focus);
    pagesByKey.set(edge.key, page ?? 0);
  }
  return { incoming, outgoing, pagesByKey };
};

// A model belongs to one immutable catalog/scope. Retain only the most recent
// page: caching a full status map for every visited page would be quadratic.
type PageCache = ReturnType<typeof peerLists> & {
  index: RelationshipCatalog;
  last?: { width: number; height: number; result: NeighborhoodLayout };
};
const pagesFor = new WeakMap<Neighborhood, PageCache>();

const emptyLedger = (): Record<LinkState, number> => ({ drawn: 0, "list-only": 0, unresolved: 0, hidden: 0 });

function routeFixed(index: RelationshipCatalog, model: Neighborhood, direct: readonly Declaration[], width: number, page: number,
  peers: PageCache, states: Map<string, LinkState>): Drawing | undefined {
  const { incoming, outgoing, pagesByKey } = peers;
  const left = incoming.slice(page * 3, page * 3 + 3), right = outgoing.slice(page * 3, page * 3 + 3);
  const pageEdges = direct.filter(edge => usable(index, edge) && pagesByKey.get(edge.key) === page);
  const byPair = new Map<string, number>();
  for (const edge of pageEdges) {
    const key = JSON.stringify([edge.child, edge.parent]);
    byPair.set(key, (byPair.get(key) ?? 0) + 1);
  }
  if (pageEdges.some(edge => edge.child === model.focus && edge.parent === model.focus) ||
      [...byPair.values()].some(count => count > 1)) return undefined;
  const inset = Math.floor((width - 76) / 2);
  const incomingY = (slot: number) => left.length === 1 ? 3 : left.length === 2 ? slot * 6 : slot * 3;
  const boxes = [
    ...left.map((name, slot) => ({ name, x: inset, y: incomingY(slot), w: 20, h: 3 })),
    { name: model.focus, x: inset + 28, y: 3, w: 20, h: 3 },
    ...right.map((name, slot) => ({ name, x: inset + 56, y: slot * 3, w: 20, h: 3 })),
  ];
  const byName = new Map(boxes.map(box => [box.name, box] as const));
  const routes: Route[] = [];
  const add = (edge: Declaration, from: {x:number;y:number}, cells: {x:number;y:number}[], to: {x:number;y:number}) => {
    routes.push({ edge, from, cells, to });
    states.set(edge.key, "drawn");
  };
  for (const edge of pageEdges) {
    if (edge.parent === model.focus && edge.child !== model.focus) {
      const slot = left.indexOf(edge.child), child = byName.get(edge.child)!;
      const from = { x: child.x + 19, y: child.y + 1 };
      if (child.y === 3) {
        const to = { x: inset + 28, y: 4 };
        add(edge, from, Array.from({length:8},(_,i)=>({x:inset+20+i,y:4})), to);
      } else if (slot === 0) {
        const to = { x: inset + 32, y: 3 };
        const cells = [...Array.from({length:13},(_,i)=>({x:inset+20+i,y:1})),{x:inset+32,y:2}];
        add(edge, from, cells, to);
      } else {
        const to = { x: inset + 32, y: 5 };
        const cells = [...Array.from({length:13},(_,i)=>({x:inset+20+i,y:7})),{x:inset+32,y:6}];
        add(edge, from, cells, to);
      }
    } else if (edge.child === model.focus && edge.parent !== undefined && edge.parent !== model.focus) {
      const slot = right.indexOf(edge.parent), parent = byName.get(edge.parent)!;
      const to = { x: parent.x, y: parent.y + 1 };
      if (slot === 1) {
        const from = { x: inset + 47, y: 4 };
        add(edge, from, Array.from({length:8},(_,i)=>({x:inset+48+i,y:4})), to);
      } else if (slot === 0) {
        const from = { x: inset + 44, y: 3 };
        const cells = [{x:inset+44,y:2},...Array.from({length:12},(_,i)=>({x:inset+44+i,y:1}))];
        add(edge, from, cells, to);
      } else {
        const from = { x: inset + 44, y: 5 };
        const cells = [{x:inset+44,y:6},...Array.from({length:12},(_,i)=>({x:inset+44+i,y:7}))];
        add(edge, from, cells, to);
      }
    }
  }
  for (const edge of direct) if (usable(index, edge) && pagesByKey.get(edge.key) === page && states.get(edge.key) !== "drawn")
    states.set(edge.key, "list-only");
  const drawing: Drawing = { width, height: 9, boxes, routes, status: new Map(direct.map(edge => [edge.key,
    states.get(edge.key) === "drawn" ? "drawn" : edge.hidden ? "scope" : edge.issue ? "unresolved" : "list",
  ])), explored: 0 };
  if (validDrawing(drawing)) return drawing;
  for (const edge of pageEdges) states.set(edge.key, "list-only");
  return undefined;
}

/** Draw one bounded page and account for every direct declaration exactly once. */
export function layoutNeighborhood(index: RelationshipCatalog, model: Neighborhood, widthInput: number,
  heightInput: number, selectedKey?: string): NeighborhoodLayout {
  const width = Math.max(0, Math.min(240, Math.floor(widthInput)));
  const height = Math.max(0, Math.min(80, Math.floor(heightInput)));
  let peers = pagesFor.get(model);
  if (!peers || peers.index !== index) {
    peers = { index, ...peerLists(model, index) };
    pagesFor.set(model, peers);
  }
  const { incoming, outgoing, pagesByKey, last } = peers;
  const pages = Math.max(1, Math.ceil(incoming.length / 3), Math.ceil(outgoing.length / 3));
  const page = selectedKey === undefined ? 0 : pagesByKey.get(selectedKey) ?? 0;
  if (last && last.width === width && last.height === height && last.result.page === page) return last.result;
  const states = new Map<string, LinkState>();
  for (const edge of model.direct) states.set(edge.key, edge.hidden ? "hidden" : edge.issue ? "unresolved" : "list-only");
  let drawing: Drawing | undefined;
  if (width < 76) {
    drawing = { width, height: 0, boxes: [], routes: [], status: new Map(), explored: 0, reason: "List view · width below 76 cells" };
  } else if (height >= 9) {
    drawing = routeFixed(index, model, model.direct, width, page, peers, states);
  }
  if (!drawing) {
    const pageEdges = model.direct.filter(edge => usable(index, edge) && pagesByKey.get(edge.key) === page);
    const pageNodes = [...new Set([model.focus, ...pageEdges.flatMap(edge => [edge.child, edge.parent!])])];
    const result = routeProjection({ focus: model.focus, nodes: pageNodes, declarations: pageEdges,
      drawable: pageEdges, depth: 1 }, width, height);
    for (const edge of pageEdges) if (result.status.get(edge.key) === "drawn") states.set(edge.key, "drawn");
    for (const edge of pageEdges) if (states.get(edge.key) !== "drawn") states.set(edge.key, "list-only");
    drawing = { ...result, status: new Map(model.direct.map(edge => [edge.key,
      states.get(edge.key) === "drawn" ? "drawn" : edge.hidden ? "scope" : edge.issue ? "unresolved" : "list",
    ])) };
  }
  const ledger = emptyLedger();
  for (const state of states.values()) ledger[state]++;
  const result = { drawing, page, pages, ledger, states };
  peers.last = { width, height, result };
  return result;
}
