import type { DBObject, ForeignKey } from "../database/protocol";

export const compareNames = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const sqliteKey = (name: string) => name.replace(/[A-Z]/g, c => c.toLowerCase());
const hidden = (o: DBObject) => o.kind === "internal" || o.kind === "shadow";

export type Declaration = Readonly<{
  key: string;
  fk: ForeignKey;
  child: string;
  parent?: string;
  declaredParent: string;
  mappings: ReadonlyArray<{ from: string; to: string | null }>;
  hidden: boolean;
  issue?: string;
}>;
export type Direction = "out" | "in";
export type Action = { edge: Declaration; direction: Direction; target: string };
export type Projection = {
  focus: string;
  nodes: readonly string[];
  declarations: readonly Declaration[];
  drawable: readonly Declaration[];
  depth: number;
};
export type RankLimits = Readonly<{ maxVisits: number; maxMs: number; now: () => number }>;
export type ConnectedGroup = Readonly<{ name: string; size: number; members: readonly string[]; connected: boolean }>;
export type SuggestedTable = Readonly<{ name: string; componentSize: number; distinctPeers: number }>;
export type DiscoverySummary = Readonly<{
  tables: number;
  views: number;
  connectedGroups: number;
  isolatedTables: number;
  unresolved: number;
  hidden: number;
  rankingComplete: boolean;
  rankingVisits: number;
  suggested?: SuggestedTable;
}>;
const defaultRankLimits: RankLimits = { maxVisits: 100_000, maxMs: 1_000, now: () => performance.now() };
export class RelationshipCatalog {
  readonly objects: ReadonlyMap<string, DBObject>;
  readonly declarations: readonly Declaration[];
  readonly byKey: ReadonlyMap<string, Declaration>;
  private counters = { components:0, isolated:0, unresolved:0, hidden:0 };
  private out = new Map<string, Declaration[]>();
  private in = new Map<string, Declaration[]>();
  private groups = new Map<string, { name: string; size: number }>();
  private tableGroups = new Map<string, ConnectedGroup>();
  private tablePeers = new Map<string, Set<string>>();
  private tablesWithUsableLinks = new Set<string>();
  private allTableGroups: ConnectedGroup[] = [];
  private discoveryState: DiscoverySummary = {
    tables: 0, views: 0, connectedGroups: 0, isolatedTables: 0,
    unresolved: 0, hidden: 0, rankingComplete: false, rankingVisits: 0,
  };
  private order: readonly DBObject[];
  constructor(readonly snapshot: string, objects: readonly DBObject[], readonly showHidden = false,
    defer = false, rankLimits: RankLimits = defaultRankLimits) {
    this.order = [...objects].sort((a,b) => compareNames(a.name,b.name));
    this.objects = new Map(this.order.map(o => [o.name, o]));
    this.declarations = [];
    this.byKey = new Map();
    if(!defer) {
      for(const _ of this.populate()) { /* small/synchronous or benchmark path */ }
      for(const _ of this.prepareDiscovery(rankLimits)) { /* bounded small-catalog path */ }
    }
  }
  static async prepare(snapshot:string, objects:readonly DBObject[], showHidden:boolean, cancelled:()=>boolean,
    rankLimits: RankLimits = defaultRankLimits) {
    await Promise.resolve();
    if(cancelled())return;
    const catalog=new RelationshipCatalog(snapshot,objects,showHidden,true);
    const build=catalog.populate();
    for(const _ of build) {
      if(cancelled())return;
      await new Promise<void>(r=>setTimeout(r,0));
    }
    const discovery = catalog.prepareDiscovery(rankLimits);
    for(const _ of discovery) {
      if(cancelled())return;
      await new Promise<void>(r=>setTimeout(r,0));
    }
    return cancelled()?undefined:catalog;
  }
  private *prepareDiscovery(limits: RankLimits) {
    const tables = this.order.filter(o => this.visible(o.name) && o.kind !== "view");
    const views = this.order.filter(o => this.visible(o.name) && o.kind === "view");
    const adjacency = new Map<string, Set<string>>();
    let sliceStart = performance.now();
    let prepVisits = 0;
    const edgeForTable = (edge: Declaration) => {
      if(edge.issue || edge.hidden || edge.parent === undefined) return false;
      const child=this.objects.get(edge.child), parent=this.objects.get(edge.parent);
      return !!child && !!parent && child.kind!=="view" && parent.kind!=="view" &&
        this.visible(child.name) && this.visible(parent.name);
    };
    for(const table of tables) adjacency.set(table.name,new Set());
    const yieldPreparationIfNeeded = () => prepVisits >= 256 || performance.now() - sliceStart >= 7;
    for(const edge of this.declarations) {
      prepVisits++;
      if(edgeForTable(edge)) {
        const peers = adjacency.get(edge.child);
        if(peers) peers.add(edge.parent!);
        const reverse = adjacency.get(edge.parent!);
        if(reverse) reverse.add(edge.child);
        this.tablesWithUsableLinks.add(edge.child);
        this.tablesWithUsableLinks.add(edge.parent!);
      }
      if(yieldPreparationIfNeeded()) {
        yield;
        prepVisits=0; sliceStart=performance.now();
      }
    }
    for(const table of tables) {
      prepVisits++;
      if(yieldPreparationIfNeeded()) {
        yield;
        prepVisits=0; sliceStart=performance.now();
      }
    }

    const assigned = new Set<string>();
    const allGroups: ConnectedGroup[] = [];
    const tableGroups = new Map<string,ConnectedGroup>();
    let connectedGroups=0, isolatedTables=0;
    for(const table of tables) {
      if(assigned.has(table.name))continue;
      const members=[table.name]; assigned.add(table.name);
      for(let i=0;i<members.length;i++) {
        const name=members[i]!;
        for(const peer of adjacency.get(name)??[]) {
          prepVisits++;
          if(!assigned.has(peer)){assigned.add(peer);members.push(peer);}
          if(yieldPreparationIfNeeded()) {
            yield;
            prepVisits=0; sliceStart=performance.now();
          }
        }
      }
      members.sort(compareNames);
      const hasDeclaration=members.some(name=>(adjacency.get(name)?.size??0)>0);
      const group=Object.freeze({name:members[0]!,size:members.length,members:Object.freeze(members),connected:hasDeclaration});
      for(const name of members)tableGroups.set(name,group);
      allGroups.push(group);
      if(hasDeclaration)connectedGroups++; else isolatedTables++;
    }
    allGroups.sort((a,b)=>compareNames(a.name,b.name));

    const started=limits.now();
    let rankingVisits=0, rankingComplete=true;
    let suggested:SuggestedTable|undefined;
    const withinBudget=()=>rankingVisits<limits.maxVisits && limits.now()-started<limits.maxMs;
    const better=(candidate:SuggestedTable,current:SuggestedTable|undefined)=>!current ||
      candidate.componentSize>current.componentSize ||
      candidate.componentSize===current.componentSize && candidate.distinctPeers>current.distinctPeers ||
      candidate.componentSize===current.componentSize && candidate.distinctPeers===current.distinctPeers &&
      compareNames(candidate.name,current.name)<0;
    let visitsSinceYield=0,rankSliceStart=performance.now();
    const rankYieldNeeded=()=>visitsSinceYield>=256 || performance.now()-rankSliceStart>=7;
    for(const table of tables) {
      if(!withinBudget()){rankingComplete=false;break;}
      const peers=new Set<string>();
      for(const edge of this.incident(table.name)) {
        if(!withinBudget()){rankingComplete=false;break;}
        rankingVisits++; visitsSinceYield++;
        if(edgeForTable(edge)) {
          const peer=edge.child===table.name?edge.parent!:edge.child;
          if(peer!==table.name)peers.add(peer);
        }
        if(rankYieldNeeded()) {
          yield;
          visitsSinceYield=0;rankSliceStart=performance.now();
          if(!withinBudget()){rankingComplete=false;break;}
        }
      }
      if(!rankingComplete)break;
      if(peers.size || (adjacency.get(table.name)?.has(table.name)??false)) {
        const group=tableGroups.get(table.name)!;
        const current={name:table.name,componentSize:group.size,distinctPeers:peers.size};
        if(better(current,suggested))suggested=current;
      }
    }
    if(!withinBudget())rankingComplete=false;
    this.tableGroups=tableGroups;
    this.tablePeers=adjacency;
    this.allTableGroups=allGroups;
    this.discoveryState={tables:tables.length,views:views.length,connectedGroups,isolatedTables,
      unresolved:this.counters.unresolved,hidden:this.counters.hidden,rankingComplete,
      rankingVisits,suggested:rankingComplete?suggested:undefined};
  }
  private *populate() {
    const byName = new Map<string,DBObject>();
    const entries=this.declarations as Declaration[];
    const byKey=this.byKey as Map<string,Declaration>;
    let deadline=performance.now()+7;
    const yieldNeeded=()=>{
      if(performance.now()<deadline)return false;
      return true;
    };
    for(const o of this.order){
      byName.set(sqliteKey(o.name),o);
      if(yieldNeeded()){yield;deadline=performance.now()+7;}
    }
    for (const o of this.order) {
      for (const fk of [...o.foreignKeys].sort((a,b) => a.id-b.id)) {
        const parent = byName.get(sqliteKey(fk.parent));
        const edge: Declaration = {
          key: JSON.stringify([this.snapshot, "main", o.name, fk.id]),
          fk, child: o.name, parent: parent?.name,
          declaredParent: fk.declaredParent ?? fk.parent,
          mappings: fk.from.map((from,i) => ({ from, to: fk.to[i] ?? null })),
          hidden: !this.showHidden && (hidden(o) || !!parent && hidden(parent)),
          issue: !fk.resolved || !parent
            ? !parent ? "Parent table missing" : fk.reason ?? "Parent key not verified"
            : undefined,
        };
        entries.push(edge);byKey.set(edge.key,edge);
        if(edge.issue)this.counters.unresolved++;
        if(edge.hidden)this.counters.hidden++;
        this.add(this.out, edge.child, edge);
        if (edge.parent !== undefined) this.add(this.in, edge.parent, edge);
        if(yieldNeeded()){yield;deadline=performance.now()+7;}
      }
    }
    const assigned = new Set<string>();
    for (const o of this.order) {
      if(yieldNeeded()){yield;deadline=performance.now()+7;}
      if (!this.visible(o.name) || assigned.has(o.name)) continue;
      const component = [o.name];
      assigned.add(o.name);
      for (let i = 0; i < component.length; i++) {
        for (const edge of this.incident(component[i]!)) {
          if(yieldNeeded()){yield;deadline=performance.now()+7;}
          if (edge.issue || edge.hidden || edge.parent === undefined) continue;
          const peer = edge.child === component[i] ? edge.parent : edge.child;
          if (!assigned.has(peer)) { assigned.add(peer); component.push(peer); }
        }
      }
      const group = { name: o.name, size: component.length };
      this.counters.components++;
      if(component.length===1&&!this.out.has(o.name)&&!this.in.has(o.name))this.counters.isolated++;
      for (const name of component) {
        this.groups.set(name, group);
        if(yieldNeeded()){yield;deadline=performance.now()+7;}
      }
    }
  }
  private add(idx: Map<string, Declaration[]>, id: string, d: Declaration) {
    const a = idx.get(id);
    if (a) a.push(d);
    else idx.set(id, [d]);
  }
  visible(name: string) {
    const o = this.objects.get(name);
    return !!o && (this.showHidden || !hidden(o));
  }
  component(name: string) { return this.groups.get(name); }
  components(input = "") {
    const q=input.toLowerCase();
    const all=new Set(this.groups.values());
    return [...all].filter(group=>group.name.toLowerCase().includes(q));
  }
  discoverySummary():DiscoverySummary { return this.discoveryState; }
  discoveryGroups(input="") {
    const q=input.toLowerCase();
    return this.allTableGroups.filter(group=>!q || group.name.toLowerCase().includes(q) ||
      group.members.some(name=>name.toLowerCase().includes(q)));
  }
  directDeclarations(name:string) {
    return this.declarations.filter(edge=>edge.child===name || edge.parent===name)
      .sort((a,b)=>compareNames(a.child,b.child)||a.fk.id-b.fk.id);
  }
  tableComponent(name:string) { return this.tableGroups.get(name); }
  tableHasUsableLink(name:string) {
    return this.tablesWithUsableLinks.has(name);
  }
  tablePeerCount(name:string) {
    let count=0;
    for(const peer of this.tablePeers.get(name)??[])if(peer!==name)count++;
    return count;
  }
  *incident(name:string) {
    yield* this.out.get(name)??[];
    for(const e of this.in.get(name)??[])if(e.child!==name)yield e;
  }
  adjacent(name: string) { return Array.from(this.incident(name)); }
  degree(name:string) {
    let count=0;for(const _ of this.incident(name))count++;
    return count;
  }
  actions(name: string): Action[] {
    return this.adjacent(name).flatMap(edge => {
      if (edge.issue || edge.hidden || edge.parent === undefined) return [];
      const actions: Action[] = [];
      if (edge.child === name) actions.push({ edge, direction: "out", target: edge.parent });
      if (edge.parent === name) actions.push({ edge, direction: "in", target: edge.child });
      return actions;
    });
  }
  search(input: string) {
    const q = input.toLowerCase();
    const results: DBObject[][] = [[],[],[]];
    for (const o of this.order) {
      if (!this.visible(o.name)) continue;
      const name = o.name.toLowerCase(), group = this.groups.get(o.name)?.name.toLowerCase();
      if (name === q) results[0]!.push(o);
      else if (name.startsWith(q)) results[1]!.push(o);
      else if (name.includes(q) || group?.includes(q)) results[2]!.push(o);
    }
    return results.flat();
  }
  summary() { return {...this.counters}; }
  project(focus: string, depth: 1 | 2): Projection {
    if (!this.visible(focus)) return { focus, nodes: [], declarations: [], drawable: [], depth };
    const nodes = [focus];
    const seen = new Set(nodes);
    let frontier = nodes.slice();
    for (let i = 0; i < depth; i++) {
      const next = [];
      for (const name of frontier) {
        for (const e of this.incident(name)) {
          if (e.issue || e.hidden || e.parent === undefined) continue;
          const peer = e.child === name ? e.parent : e.child;
          if (!seen.has(peer)) { nodes.push(peer); seen.add(peer); next.push(peer); }
        }
      }
      frontier = next;
    }
    const scoped = new Map<string,Declaration>();
    for(const n of nodes)for(const e of this.incident(n))scoped.set(e.key,e);
    const declarations = [...scoped.values()];
    declarations.sort((a,b) => compareNames(a.child,b.child) || a.fk.id-b.fk.id);
    return {
      focus, nodes, declarations, depth,
      drawable: declarations.filter(e => !e.issue && !e.hidden && e.parent !== undefined && seen.has(e.child) && seen.has(e.parent)),
    };
  }
}
