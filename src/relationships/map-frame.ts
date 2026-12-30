import { terminalText } from '../database/protocol';
const segmenter=new Intl.Segmenter();
import type { DatabaseMap } from './map';

export function mapFrame(map:DatabaseMap, width:number, height:number, scrollX:number, scrollY:number) {
  const pitch=Math.min(32,Math.max(18,Math.floor(width/map.levels)));
  const step=height>=map.rows*4?4:height>=map.rows*3?3:1;
  const maxX=Math.max(0,map.levels-Math.max(1,Math.floor(width/pitch)));
  const maxY=Math.max(0,map.rows-Math.max(1,Math.floor(height/step)));
  const root=map.pending[0]?.row??0;
  const initialY=Math.max(0,root-Math.floor(height/step/2));
  const sx=Math.min(maxX,Math.max(0,scrollX)), sy=Math.min(maxY,scrollY<0?initialY:scrollY);
  const start=Math.max(0,Math.floor((width-map.levels*pitch)/2));
  const top=Math.max(0,Math.floor((height-step*map.rows)/2));
  const rows=Array.from({length:height},()=>Array<string>(width).fill(' '));
  const hits:{name:string,x:number,y:number,w:number,h:number}[]=[];
  const bw=pitch-5;
  const put=(x:number,y:number,s:string)=>{
    if(y<0||y>=height)return;
    for(const {segment} of segmenter.segment(s)) {
      const w=Bun.stringWidth(segment);
      if(!w)continue;
      if(x>=0 && x+w<=width){rows[y]![x]=segment;for(let j=1;j<w;j++)rows[y]![x+j]='';}
      x+=w;
    }
  };
  const marks=Array.from({length:height},()=>new Set<number>());
  const center=(row:number)=>top+(row-sy)*step+(step>1?1:0);
  for(const n of map.pending){
    const x=start+(n.level-sx)*pitch,y=center(n.row);
    if(x+bw<0||x+bw>width)continue;
    const children=map.branches.get(n)!;
    if(children.length && x+pitch+bw<=width){
      const first=center(children[0]!.row),last=center(children.at(-1)!.row);
      for(let i=Math.max(0,first);i<=Math.min(last,height-1);i++)put(x+bw+1,i,'│');
      if(first!==last)put(x+bw,y,'─┤');
      for(const child of children){
        const r=center(child.row), right=child.via!.edge.child===n.name;
        const joint=first===last?'─':r===y?(r===first?'┬':r===last?'┴':'┼'):r===first?'┌':r===last?'└':'├';
        put(x+bw+1,r,joint+(right?'──→':'←──'));
        if(first===last)put(x+bw,r,'─');
      }
    }
    if(y<0||y>=height)continue;
    if(n===map.pending[0]){
      for(let j=step>1?-1:0;j<=(step>1?1:0);j++){
        for(let i=x;i<x+bw;i++)marks[y+j]?.add(i);
      }
    }
    if(n.via?.from===map.pending[0])for(let i=x-4;i<x;i++)marks[y]?.add(i);
    const name=terminalText(n.name||'""');
    let text='';
    const limit=bw-2-(Bun.stringWidth(name)>bw-2?1:0);
    for(const {segment} of segmenter.segment(name)){
      if(Bun.stringWidth(text+segment)>limit){text+='…';break;}
      text+=segment;
    }
    if(Bun.stringWidth(text)>bw-2)text='…';
    const inner=text+' '.repeat(bw-2-Bun.stringWidth(text));
    if(step>1) {
      put(x,y-1,'┌'+'─'.repeat(bw-2)+'┐');put(x,y+1,'└'+'─'.repeat(bw-2)+'┘');
    }
    put(x,y,step===1?'['+inner+']':'│'+inner+'│');
    hits.push({name:n.name,x,y:y-(step>1?1:0),w:bw,h:step>1?3:1});
  }
  const lines=rows.map((r,y)=>{
    const parts:{text:string;mark:boolean}[]=[];
    r.forEach((ch,x)=>{
      const mark=marks[y]!.has(x),last=parts.at(-1);
      if(last?.mark===mark)last.text+=ch;
      else parts.push({mark,text:ch});
    });
    return parts;
  });
  return {lines,hits,sx,sy,maxX,maxY};
}
