import type { Page, Value, Request } from "../database/protocol";
import type { Context, State } from "../session/explorer";
import type { Action } from "./catalog";

export type Locator = {
  catalogId: string;
  revision: string;
  table: string;
  identity: string[];
  values: Value[];
};
export type DataDestination = { locator: Locator; context: Context };
type Origin = DataDestination & { selected: number };
type Step = {
  source: Locator;
  edgeKey: string;
  child: string;
  id: number;
  forward: boolean;
  target: string;
  offset: number;
  columnOffset: number;
  boundaries: number[];
  selected: number;
};
export type TrailState = {
  origin?: Origin;
  trail: readonly Step[];
  page?: Page;
  busy: boolean;
  blocked: boolean;
  notice: string;
};
const maxHops = 32;
const valid = (values?: Value[]) => !!values?.length &&
  values.every(v => v.kind !== "null" && !("truncated" in v && v.truncated));
const locator = (page: Page | undefined, table: string, selected: number): Locator | undefined => {
  const values = page?.identities[selected];
  if (!page?.catalogId || !page.revision || !page.stable || !values ||
      page.identityColumns.length !== values.length || !valid(values)) return;
  return { table, identity: page.identityColumns, values, catalogId: page.catalogId, revision: page.revision };
};
const key = (source: Locator) => JSON.stringify([source.catalogId,source.revision, source.table,source.identity,source.values]);
export const identityLabel = (names: string[], values: Value[] | undefined) =>
  values?.length
    ? names.slice(0,3).map((n,i) => {
        const v = values[i];
        return n + "=" + (!v || v.kind === "null" ? "NULL" : v.kind === "blob" ? "BLOB" : String(v.value).slice(0,32));
      }).join(", ") + (names.length > 3 ? ", …" : "")
    : "identity unavailable";

/** The Data context stays put. Match queries use separate state and never fall back to Data. */
export class RecordTrail {
  state: TrailState = { trail: [], busy: false, blocked: false, notice: "Choose a record in Data to begin" };
  private token = 0;
  private listeners = new Set<(state: TrailState) => void>();
  constructor(private readonly read: (request: Request) => Promise<Page | undefined>) {}
  subscribe(fn: (s: TrailState) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => { this.listeners.delete(fn); };
  }
  private put(patch: Partial<TrailState>) {
    this.state = {...this.state, ...patch};
    for (const fn of this.listeners) fn(this.state);
  }
  start(s: State, viewport?: { x: number; y: number }) {
    if (this.state.busy) return false;
    const row = locator(s.page,s.context.table,s.selected);
    if (!row || s.catalogId !== row.catalogId) {
      this.reset("Reliable source identity unavailable. Choose a record in Data.");
      return false;
    }
    this.put({origin: { locator: row, context: structuredClone({...s.context, viewport}), selected:s.selected },
      trail: [], page: undefined, blocked:false, notice:"Choose a foreign key and direction"});
    return true;
  }
  reset(notice = "Choose a record in Data to begin") {
    this.token++;
    this.put({origin:undefined, trail:[], page:undefined, busy:false, blocked:false, notice});
  }
  cancel() {
    if (!this.state.busy) return;
    this.token++;
    this.put({busy:false, blocked:true, notice:"Cancelled. Refresh and choose the source again."});
  }
  invalidate() {
    this.token++;
    this.put({busy:false, blocked:true, notice:"Database changed. Refresh and choose the source again."});
  }
  get active() { return this.state.trail.at(-1); }
  get source(): Locator | undefined {
    const step = this.active;
    return step ? locator(this.state.page, step.target, step.selected) : this.state.origin?.locator;
  }
  select(index: number) {
    if (this.state.busy || !this.state.page || !this.active) return;
    const next = Math.max(0,Math.min(index,this.state.page.rows.length-1));
    this.put({trail:[...this.state.trail.slice(0,-1), {...this.active,selected:next}]});
  }
  private async run(trail: readonly Step[]) {
    if (this.state.busy || this.state.blocked) return false;
    const step = trail.at(-1)!;
    const tick = ++this.token;
    this.put({busy:true, notice:"Reading related records…"});
    try {
      const p = await this.read({
        op:"page", table:step.target, offset:step.offset, columnOffset:step.columnOffset,
        catalogId:step.source.catalogId, revision:step.source.revision, positionRevision:step.source.revision,
        relation:{ child:step.child, id:step.id, forward:step.forward, source:step.source.table,
          identity:step.source.identity, values:step.source.values, revision:step.source.revision },
      });
      if (tick !== this.token) return false;
      if (!p || p.diagnostic || p.catalogId !== step.source.catalogId || p.revision !== step.source.revision ||
          p.offset !== step.offset || (p.columnOffset ?? 0) !== step.columnOffset) {
        this.put({busy:false, blocked:true, notice:p?.diagnostic ??
          "Related records not refreshed. Refresh and choose the source again."});
        return false;
      }
      this.put({page:p, trail:[...trail.slice(0,-1),
        {...step, selected:Math.max(0,Math.min(step.selected,p.rows.length-1))}],
        busy:false, notice:p.rows.length ? "Matches observed on this revision" :
          step.forward ? "No parent match observed" : "No matching children on this revision"});
      return true;
    } catch (err) {
      if (tick === this.token) this.put({busy:false,blocked:true,notice:(err as Error).message});
      return false;
    }
  }
  async follow(action: Action) {
    const source = this.source;
    const { edge, direction, target } = action;
    if (!source || edge.hidden || edge.issue || !this.state.origin) return false;
    const forward = direction === "out";
    if (edge.key !== JSON.stringify([source.catalogId, "main",edge.child,edge.fk.id]) ||
        (forward ? edge.child !== source.table || edge.parent !== target :
          edge.parent !== source.table || edge.child !== target)) return false;
    if (this.state.trail.length >= maxHops) {
      this.put({notice:"Path limit (32 hops). Go back to continue."});
      return false;
    }
    const steps = this.state.trail;
    const earlier = [this.state.origin.locator, ...steps.map(x => x.source)];
    const repeated = steps.length > 0 ? earlier.findIndex(x => key(x) === key(source)) : -1;
    if (repeated >= 0) {
      this.put({notice:"Already on this path. Use Back to return to the earlier record."});
      return false;
    }
    if (JSON.stringify([...steps.map(x => x.source), source]).length * 3 > 1024 * 1024) {
      this.put({notice:"Path identity budget reached. Go back to continue."});
      return false;
    }
    return this.run([...steps, {source, edgeKey:edge.key,child:edge.child,id:edge.fk.id,
      forward,target,offset:0,columnOffset:0,boundaries:[],selected:0}]);
  }
  async page(delta: 1 | -1 | 0) {
    const last = this.active, page = this.state.page;
    if (!last || !page) return false;
    if (delta === 1 && (!page.hasMore || !page.rows.length)) return false;
    if (this.state.busy || this.state.blocked) return false;
    if (delta === 0 && !last.offset) return true;
    if (delta === -1 && !last.boundaries.length) {
      if(last.offset)this.put({notice:"Previous history limit reached. Use Home / First Page."});
      return false;
    }
    return this.run([...this.state.trail.slice(0,-1), {...last,
      offset:delta === 1 ? page.offset+page.rows.length : delta === 0 ? 0 : last.boundaries.at(-1)!,
      boundaries:delta === 1 ? [...last.boundaries.slice(-63),page.offset] : delta === 0 ? [] : last.boundaries.slice(0,-1),
      selected:0 }]);
  }
  async columns(delta: 1 | -1) {
    const last = this.active, page = this.state.page;
    if (!last || !page) return false;
    const columnOffset = last.columnOffset + 32*delta;
    if (columnOffset < 0 || columnOffset >= (page.totalColumns ?? page.columns.length)) return false;
    return this.run([...this.state.trail.slice(0,-1), {...last,columnOffset}]);
  }
  private async transfer(destination: DataDestination|undefined, open: (d:DataDestination)=>Promise<void>, origin: boolean) {
    if(this.state.busy||this.state.blocked)return false;
    if(!destination){
      this.put({notice:origin?"No verified origin is available":"Cannot open in Data: this match has no complete record identity"});
      return false;
    }
    const tick=++this.token;
    this.put({busy:true,notice:origin?"Verifying original source…":"Verifying selected match…"});
    try{
      await open(destination);
      if(tick!==this.token)return false;
      // A successful Data transfer pauses the investigation; it does not pop its breadcrumbs.
      this.put({busy:false,notice:origin?"Original source verified · F3 resumes Records":"Matching record verified · F3 resumes Records"});
      return true;
    }catch(err){
      if(tick===this.token)this.put({busy:false,notice:(err as Error).message});
      return false;
    }
  }
  returnToSource(open: (d:DataDestination)=>Promise<void>) {
    return this.transfer(this.state.origin,open,true);
  }
  openMatch(open: (d:DataDestination)=>Promise<void>) {
    const step=this.active, match=step?this.source:undefined;
    if(!step||!match)return this.transfer(undefined,open,false);
    return this.transfer({
      locator:match,
      context:{
        table:step.target,offset:step.offset,columnOffset:step.columnOffset,search:"",
        boundaries:[...step.boundaries],
        relation:{child:step.child,id:step.id,forward:step.forward,source:step.source.table,
          identity:step.source.identity,values:step.source.values,revision:step.source.revision},
      },
    },open,false);
  }
  async back() { return this.backTo(this.state.trail.length-1); }
  async backTo(hops: number) {
    if (this.state.busy || !this.active || hops < 0 || hops >= this.state.trail.length) return false;
    const prior = this.state.trail.slice(0,hops);
    if (!prior.length) return false; // Source return needs a separately verified Data restore.
    return this.run(prior);
  }
}
