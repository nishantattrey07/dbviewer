import type { Declaration, RelationshipCatalog } from './catalog';

export type MapDepth = 0 | 1 | 2 | 3; // 0 is the full visible schema
export type MapNode = {
  name: string; level: number; row: number;
  via?: { from: MapNode; edge: Declaration };
};

/** A shortest-path forest. Keep non-tree declarations separate, never fabricate
 * shortcuts. The cap bounds planning, independently of terminal dimensions. */
export function databaseMap(index: RelationshipCatalog, start: string, depth: MapDepth) {
  const nodes = new Map<string,MapNode>();
  const pending: MapNode[] = [];
  const links = new Map<string,Declaration>();
  const branches = new Map<MapNode,MapNode[]>();
  let limited = false, visits = 0;
  function add(name:string, level:number, via?:MapNode['via']) {
    if (nodes.size >= 512) { limited = true; return; }
    const n:MapNode = { name, level, via, row:0 };
    nodes.set(name,n); pending.push(n); branches.set(n,[]);
    if(via) branches.get(via.from)!.push(n);
  }
  const visible = (n:string) => index.visible(n) && index.objects.get(n)?.kind !== 'view';
  if (visible(start)) add(start,0);
  let cursor = 0;
  function walk() {
    while (cursor < pending.length && !limited) {
      const from = pending[cursor++]!;
      for (const edge of index.incident(from.name)) {
        if (++visits > 4096) { limited=true; break; }
        if(edge.issue || edge.hidden || edge.parent===undefined) continue;
        const target=edge.child===from.name?edge.parent:edge.child;
        if(!visible(target)) continue;
        if(!nodes.has(target) && (!depth || from.level<depth)) add(target,from.level+1,{from,edge});
        if(nodes.has(target)) links.set(edge.key,edge);
        if(limited) break;
      }
    }
  }
  walk();
  if(!depth) for(const name of index.objects.keys()) {
    if(limited) break;
    if(!nodes.has(name) && visible(name)) { add(name,0); walk(); }
  }
  let rows=0;
  function place(n:MapNode) {
    const children=branches.get(n)!;
    if(!children.length) n.row=rows++;
    else {
      for(const child of children) place(child);
      n.row=Math.floor((children[0]!.row+children.at(-1)!.row)/2);
    }
  }
  for(const n of pending) if(!n.via) place(n);
  const levels=1+Math.max(0,...pending.map(n=>n.level));
  const treeKeys=new Set(pending.map(n=>n.via?.edge.key));
  const extra=[...links.values()].filter(e=>!treeKeys.has(e.key));
  return { pending, nodes, links:[...links.values()], branches, rows, levels, extra, limited };
}
export type DatabaseMap=ReturnType<typeof databaseMap>;
