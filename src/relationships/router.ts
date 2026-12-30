import { compareNames, type Declaration, type Projection } from "./catalog";
import { validDrawing } from "./drawing-contract";
import { terminalText } from "../database/protocol";

type Cell = { x: number; y: number };
export type Box = Cell & { name: string; w: number; h: number };
export type Route = { edge: Declaration; cells: Cell[]; from: Cell; to: Cell };
export type Representation = "drawn" | "bundle" | "list" | "unresolved" | "scope";
export type Drawing = { width: number; height: number; boxes: Box[]; routes: Route[];
  status: Map<string, Representation>; explored: number; reason?: string };
const dx = [1,0,-1,0], dy = [0,1,0,-1];
const MaxCells = 240*80, PerEdge = 4096, MaxStates = 32768;
type Port = { x:number; y:number; heading:number; border:Cell };
type Entry = { id:number; g:number; f:number };
class Heap {
  a: Entry[] = [];
  private before(a: Entry, b: Entry) { return a.f < b.f || a.f === b.f && a.id < b.id; }
  add(e: Entry) {
    let i = this.a.length;
    this.a.push(e);
    while (i > 0) {
      const p = (i-1)>>1, prev = this.a[p]!;
      if (!this.before(e,prev)) break;
      this.a[i] = prev; i = p;
    }
    this.a[i] = e;
  }
  pop() {
    const out = this.a[0], last = this.a.pop();
    if (!this.a.length) return out;
    let i = 0;
    while (i*2+1 < this.a.length) {
      let j = i*2+1;
      if (this.a[j+1] && this.before(this.a[j+1]!,this.a[j]!)) j++;
      if (!this.before(this.a[j]!,last!)) break;
      this.a[i] = this.a[j]!; i = j;
    }
    this.a[i] = last!;
    return out;
  }
}
function ports(b: Box): Port[] {
  const p: Port[] = [];
  const mid = b.y+1;
  p.push({x:b.x+b.w,y:mid,heading:0,border:{x:b.x+b.w-1,y:mid}});
  p.push({x:b.x-1,y:mid,heading:2,border:{x:b.x,y:mid}});
  for (let off=2; off<b.w-1; off+=2) {
    const x=b.x+off;
    p.push({x,y:b.y-1,heading:3,border:{x,y:b.y}});
    p.push({x,y:b.y+b.h,heading:1,border:{x,y:b.y+b.h-1}});
  }
  return p;
}
function placement(project: Projection,width: number,height: number) {
  const {focus,nodes,drawable}=project;
  const incident=new Map<string,number>();
  for (const e of drawable) {
    if (e.parent === focus) incident.set(e.child,-1);
    if (e.child === focus && e.parent !== undefined && !incident.has(e.parent)) incident.set(e.parent,1);
  }
  const names=[...nodes].sort((a,b) => {
    const bias=(n:string)=>n===focus?0:incident.get(n)??1;
    return bias(a)-bias(b)||compareNames(a,b);
  });
  const w=12, h=3, pitch=18, rowPitch=7;
  const cols=Math.max(1,Math.floor((width-2)/pitch)), rows=Math.ceil(names.length/cols);
  if (rows*rowPitch > height) return undefined;
  const boxes=names.map((name,i):Box => {
    const row=Math.floor(i/cols), count=Math.min(cols,names.length-row*cols);
    return {name,w,h,x:Math.floor((width-(count*pitch-6))/2)+(i%cols)*pitch,y:2+row*rowPitch};
  });
  return {boxes,height:Math.max(0,rows*rowPitch)};
}
export function routeProjection(p: Projection, availableWidth: number, availableHeight: number): Drawing {
  const width=Math.max(0,Math.min(240,Math.floor(availableWidth))),
    height=Math.max(0,Math.min(80,Math.floor(availableHeight)));
  const eligible = new Set(p.drawable.map(d=>d.key));
  const status=new Map<string,Representation>(p.declarations.map(d=>[
    d.key,d.hidden || !eligible.has(d.key) && !d.issue ? "scope" : d.issue ? "unresolved" : "list",
  ]));
  const nope = (reason: string): Drawing => ({width,height:0,boxes:[],routes:[],status,explored:0,reason});
  if (!p.nodes.length) return nope("No tables in this scope");
  if (width<45 || height<7) return nope("List view · terminal drawing space too small");
  if (p.nodes.length>24 || p.drawable.length>48 || width*height>MaxCells) return nope("List view · drawing budget exceeded");
  const placed=placement(p,width,height);
  if (!placed) return nope("List view · component does not fit this terminal");
  const rects=placed.boxes, byName=new Map(rects.map(b=>[b.name,b] as const));
  const occupied=new Uint8Array(width*placed.height);
  const get=(x:number,y:number)=>y*width+x;
  const open=(x:number,y:number)=>x>=0 && y>=0 && x<width && y<placed.height && !occupied[get(x,y)];
  for (const b of rects) for (let y=b.y;y<b.y+b.h;y++) for(let x=b.x;x<b.x+b.w;x++) occupied[get(x,y)]=1;
  const routes:Route[]=[];
  let explored=0;
  // Tight loops and parallel lanes first, then long direct edges before adjacent edges.
  const edges=[...p.drawable].sort((a,b)=>{
    const distance=(e:Declaration)=>{
      const from=byName.get(e.child)!, to=byName.get(e.parent!)!;
      return e.child===e.parent?10000:Math.abs(from.x-to.x)+Math.abs(from.y-to.y);
    };
    return distance(b)-distance(a)||compareNames(a.child,b.child)||a.fk.id-b.fk.id;
  });
  const size=occupied.length*4;
  const dist=new Int32Array(size), prev=new Int32Array(size), source=new Int16Array(size);
  for (const edge of edges) {
    if (explored>=MaxStates) break;
    const a=byName.get(edge.child)!, b=byName.get(edge.parent!)!;
    const sources=ports(a).filter(port=>open(port.x,port.y));
    const ends=ports(b).filter(port=>open(port.x,port.y));
    if (!sources.length || !ends.length) continue;
    const goals=new Map(ends.map(port=>[get(port.x,port.y),port]));
    const minX=Math.min(...ends.map(v=>v.x)), maxX=Math.max(...ends.map(v=>v.x));
    const minY=Math.min(...ends.map(v=>v.y)), maxY=Math.max(...ends.map(v=>v.y));
    const h=(x:number,y:number)=>Math.max(0,minX-x,x-maxX)+Math.max(0,minY-y,y-maxY);
    const self=a===b, heap=new Heap();
    dist.fill(2147483647); prev.fill(-1);
    sources.forEach((port,i)=>{
      if(self && port.heading!==0) return; // leave right, return via a different border
      const id=get(port.x,port.y)*4+port.heading;
      dist[id]=0; source[id]=i;
      heap.add({id,g:0,f:2*h(port.x,port.y)});
    });
    let tried=0;
    for (let item; tried<PerEdge && explored<MaxStates && (item=heap.pop());) {
      const {id,g}=item;
      if(g!==dist[id]) continue;
      tried++; explored++;
      const cell=id>>2, x=cell%width, y=Math.floor(cell/width), heading=id&3;
      const start=sources[source[id]!]!, end=goals.get(cell);
      if(end && (start.x!==end.x || start.y!==end.y)) {
        const cells:Cell[]=[];
        for(let at=id;at>=0;at=prev[at]!) {
          const pos=at>>2;
          cells.push({x:pos%width,y:Math.floor(pos/width)});
        }
        cells.reverse();
        // A path cannot pass twice through a cell with different headings.
        if (new Set(cells.map(c=>get(c.x,c.y))).size !== cells.length) continue;
        for(const c of cells) occupied[get(c.x,c.y)]=1;
        routes.push({edge,cells,from:start.border,to:end.border}); status.set(edge.key,"drawn");
        break;
      }
      for(let d=0;d<4;d++) {
        const xx=x+dx[d]!,yy=y+dy[d]!;
        if(!open(xx,yy)) continue;
        const next=get(xx,yy)*4+d, cost=g+2+(d===heading?0:2);
        if(cost>=dist[next]!) continue;
        dist[next]=cost;prev[next]=id;source[next]=source[id]!;
        heap.add({id:next,g:cost,f:cost+2*h(xx,yy)});
      }
    }
  }
  const result={width,height:placed.height,boxes:rects,routes,status,explored};
  if(validDrawing(result))return result;
  for(const route of routes)status.set(route.edge.key,"list");
  return {...nope("List view · drawing validation could not establish safe connectors"),explored};
}
function clip(text:string,width:number) {
  let out="", cells=0;
  const clean=terminalText(text || '""');
  if(Bun.stringWidth(clean)<=width)return clean+" ".repeat(width-Bun.stringWidth(clean));
  const budget=Math.max(0,width-1);
  for (const {segment} of new Intl.Segmenter().segment(clean)) {
    const n=Bun.stringWidth(segment);
    if (cells+n>budget) break;
    out+=segment; cells+=n;
  }
  return out+"…"+" ".repeat(Math.max(0,width-cells-1));
}
const movement=(a:Cell,b:Cell) => a.x<b.x?0:a.y<b.y?1:a.x>b.x?2:3;
export function drawingCells(d: Drawing, focus?: string) {
  const out=Array.from({length:d.height},()=>Array(d.width).fill(" ") as string[]);
  for(const b of d.boxes) {
    const active=b.name===focus;
    out[b.y]!.splice(b.x,b.w,...[active?"╔":"┌",...Array(b.w-2).fill(active?"═":"─"),active?"╗":"┐"]);
    const middle=out[b.y+1]!;
    middle[b.x]=active?"║":"│"; middle[b.x+1]=clip(b.name,b.w-2);
    for(let x=b.x+2;x<b.x+b.w-1;x++) middle[x]="";
    middle[b.x+b.w-1]=active?"║":"│";
    out[b.y+2]!.splice(b.x,b.w,...[active?"╚":"└",...Array(b.w-2).fill(active?"═":"─"),active?"╝":"┘"]);
  }
  for(const r of d.routes) {
    for(let i=0;i<r.cells.length;i++) {
      const curr=r.cells[i]!, prev=r.cells[i-1]??r.from, next=r.cells[i+1]??r.to;
      const a=movement(curr,prev), b=movement(curr,next), pair=(1<<a)|(1<<b);
      out[curr.y]![curr.x]= i===r.cells.length-1 ? ["▶","▼","◀","▲"][b]! :
        ({5:"─",10:"│",3:"┌",6:"┐",9:"└",12:"┘"} as Record<number,string>)[pair]??"·";
    }
  }
  return out;
}

export const drawingRows = (d:Drawing) => drawingCells(d).map(row=>row.join("").trimEnd());
