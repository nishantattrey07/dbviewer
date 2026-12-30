import type { Drawing } from "./router";

type Cell = { x:number; y:number };
const distance=(a:Cell,b:Cell)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
/** Validate final cell geometry, including arrow/port connectivity, before painting. */
export function validDrawing(d:Drawing) {
  const live=new Set<number>();
  const inside=(x:number,y:number)=>x>=0&&y>=0&&x<d.width&&y<d.height;
  const claim=(x:number,y:number)=>{
    const k=y*d.width+x;
    if(!inside(x,y)||live.has(k))return false;
    live.add(k);return true;
  };
  const byName=new Map(d.boxes.map(b=>[b.name,b]));
  for(const b of d.boxes)
    for(let y=b.y;y<b.y+b.h;y++)
      for(let x=b.x;x<b.x+b.w;x++)
        if(!claim(x,y))return false;
  const border=(name:string|undefined,p:Cell)=>{
    const b=name===undefined?undefined:byName.get(name);
    return !!b && p.x>=b.x && p.x<b.x+b.w && p.y>=b.y && p.y<b.y+b.h &&
      (p.x===b.x||p.x===b.x+b.w-1||p.y===b.y||p.y===b.y+b.h-1);
  };
  const ports=new Set<number>();
  for(const route of d.routes) {
    if(!route.cells.length||d.status.get(route.edge.key)!=="drawn"||
       !border(route.edge.child,route.from)||!border(route.edge.parent,route.to))return false;
    for(const p of [route.from,route.to]) {
      const k=p.y*d.width+p.x;
      if(ports.has(k))return false;
      ports.add(k);
    }
    let previous=route.from;
    for(const cell of route.cells){
      if(distance(previous,cell)!==1||!claim(cell.x,cell.y))return false;
      previous=cell;
    }
    if(distance(previous,route.to)!==1)return false;
  }
  return true;
}
