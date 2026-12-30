import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RelationshipCatalog } from './catalog';
import type { MapDepth } from './map';
import { databaseMap } from './map';
import template from './canvas.html.txt' with { type: 'text' };

export function snapshot(index:RelationshipCatalog, start:string, depth:MapDepth) {
  const map=databaseMap(index,start,0);
  if(map.limited||!map.nodes.has(start))throw Error('Map too large or unavailable · use terminal');
  let budget=512*1024;
  function field(s:string){
    budget-=s.length+16;
    if(budget<0)throw Error('Schema exceeds browser budget');
    return s;
  }
  const ids=new Map(map.pending.map((n,i)=>[n.name,i]));
  const nodes=map.pending.map(n=>({name:field(n.name),x:n.level,y:n.row,
    unavailable:!!index.objects.get(n.name)!.diagnostic,
    columns:index.objects.get(n.name)!.columns.map(c=>[field(c.name),field(c.type),c.pk])}));
  const edges=map.links.map(e=>[ids.get(e.child),ids.get(e.parent!),e.mappings.map(m=>[field(m.from),field(m.to??'?')])]);
  const payload=JSON.stringify({nodes,edges,depth}).replaceAll('<','\\u003c');
  if(Buffer.byteLength(payload)>1048576)throw Error('Schema exceeds browser budget');
  return template.replace('/*DATA*/null',()=>payload);
}
async function systemOpen(path:string){
  if(process.platform!=='darwin') throw Error('Browser launch requires macOS');
  const p=Bun.spawn(['/usr/bin/open',path],{stdout:'ignore',stderr:'ignore',stdin:'ignore'});
  if(await p.exited)throw Error('Unable to open browser');
}
export class MapViewer {
  private dirs=new Set<string>();
  constructor(private launch=systemOpen){}
  async open(index:RelationshipCatalog,name:string,depth:MapDepth){
    if(this.dirs.size>=8)throw Error('Browser snapshot limit reached · reopen database');
    const html=snapshot(index,name,depth);
    const dir=mkdtempSync(join(tmpdir(),'db-map-'));this.dirs.add(dir);
    const path=join(dir,'map.html');
    try {
      writeFileSync(path,html,{mode:0o600,flag:'wx'});
      await this.launch(path);
    } catch {
      this.remove(dir);throw Error('Browser unavailable · continue in terminal');
    }
  }
  private remove(dir:string){rmSync(dir,{recursive:true,force:true});this.dirs.delete(dir);}
  close(){for(const dir of this.dirs)this.remove(dir);}
}
