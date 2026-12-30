import { databaseMap, type MapDepth } from "../relationships/map";
import { mapFrame } from "../relationships/map-frame";
import { MapViewer } from "../relationships/browser";
import { For, Show, createMemo, createSignal, createEffect, onCleanup, onMount } from "solid-js";
import type { Accessor } from "solid-js";
import type { BoxRenderable } from "@opentui/core";
import { RelationshipCatalog, type Action, type Declaration } from "../relationships/catalog";
import { layoutNeighborhood, neighborhood } from "../relationships/neighborhood";
import { RecordTrail, identityLabel } from "../relationships/records";
import { drawingCells } from "../relationships/router";
import type { Explorer, State } from "../session/explorer";
import { display, terminalText } from "../database/protocol";
import { theme } from "./theme";

export type WorkspaceKey = { name:string; sequence:string; shift?:boolean; preventDefault():void };
const segmenter = new Intl.Segmenter();
const kNavigation = (name:string)=>["up","down","return","space","tab","pageup","pagedown"].includes(name);
const label = (x:string) => terminalText(x || '""');
function clipped(x:string,w:number) {
  const t=terminalText(x);
  if(Bun.stringWidth(t)<=w)return t;
  let out="", n=0;
  for(const {segment} of segmenter.segment(t)) {
    n+=Bun.stringWidth(segment);
    if(n>=w)break;
    out+=segment;
  }
  return out+"…";
}
type Mark = { mode: 1|2|3; focus?:string; direct?:string; depth:1|2; panel:"direct"|"further"; further?:string; listOpen:boolean };
export function RelationshipWorkspace(props:{
  explorer:Explorer; state:Accessor<State>; width:Accessor<number>; height:Accessor<number>;
  active:Accessor<boolean>; openTable:(name:string,view:0|1)=>void;
  status:(message:string)=>void; returnToData:()=>void; register:(fn: (key:WorkspaceKey)=>boolean)=>()=>void;
}) {
  const viewer=new MapViewer();
  onCleanup(()=>viewer.close());
  const [radius,setRadius]=createSignal<MapDepth>(0);
  const [panX,setPanX]=createSignal(0),[panY,setPanY]=createSignal(-1);
  const [mapTrail,setMapTrail]=createSignal<string[]>([]);
  const [directory,setDirectory]=createSignal(false);
  const [mode,setMode]=createSignal<1|2|3>(1);
  const [scope,setScope]=createSignal(false);
  const [query,setQuery]=createSignal("");
  const [searching,setSearching]=createSignal(false);
  const [focus,setFocus]=createSignal<string>();
  // Positions are derived from identities in the current list, never transferred
  // between Overview, Direct and Further. The keys include the catalog snapshot.
  const [overviewKey,setOverviewKey]=createSignal<string>();
  const [directKey,setDirectKey]=createSignal<string>();
  const [furtherKey,setFurtherKey]=createSignal<string>();
  const [depth,setDepth]=createSignal<1|2>(1);
  const [panel,setPanel]=createSignal<"direct"|"further">("direct");
  const [listOpen,setListOpen]=createSignal(false);
  const [detail,setDetail]=createSignal(false);
  const [issues,setIssues]=createSignal(false);
  const [groups,setGroups]=createSignal(false);
  const [picking,setPicking]=createSignal(true);
  const [recordInspect,setRecordInspect]=createSignal(false);
  const [pathOpen,setPathOpen]=createSignal(false);
  const [pathCursor,setPathCursor]=createSignal(0);
  const [recordFocus,setRecordFocus]=createSignal(0);
  const [mapOffset,setMapOffset]=createSignal(0);
  const [detailX,setDetailX]=createSignal(0);
  const [history,setHistory]=createSignal<Mark[]>([]);
  const [recordAction,setRecordAction]=createSignal(0);
  const [notice,setNotice]=createSignal("");
  let workspaceBox:BoxRenderable|undefined;
  const [measured,setMeasured]=createSignal({width:0,height:0});
  const catalogId=createMemo(()=>props.state().catalogId ?? "");
  const objects=createMemo(()=>props.state().objects);
  const [index,setIndex]=createSignal(new RelationshipCatalog("",[]));
  const [indexBusy,setIndexBusy]=createSignal(false);
  createEffect(()=>{
    const id=catalogId(), items=objects(), show=scope();
    if(items.length<=400 && items.reduce((n,o)=>n+o.foreignKeys.length,0)<=1200) {
      setIndexBusy(false);setIndex(new RelationshipCatalog(id,items,show));return;
    }
    let cancelled=false;
    onCleanup(()=>{cancelled=true;});
    setIndexBusy(true);setIndex(new RelationshipCatalog(id,[],show));
    void RelationshipCatalog.prepare(id,items,show,()=>cancelled).then(result=>{
      if(result&&!cancelled){setIndex(result);setIndexBusy(false);}
    });
  });
  const trail=new RecordTrail(req=>props.explorer.readRelationshipPage(req));
  const [record,setRecord]=createSignal(trail.state);
  onCleanup(trail.subscribe(setRecord));
  const tableName=()=>focus() ?? props.state().context.table;
  const matches=createMemo(()=>mode()===1 && props.active()?index().search(query()):[]);
  const groupRows=createMemo(()=>props.active()&&mode()===1&&groups()?index().discoveryGroups(query()):[]);
  const summary=createMemo(()=>props.active()?index().discoverySummary():{
    tables:0,views:0,connectedGroups:0,isolatedTables:0,unresolved:0,hidden:0,
    rankingComplete:false,rankingVisits:0,
  });
  const issueRows=createMemo(()=>props.active()&&mode()===1&&issues()?index().declarations.filter(e=>e.issue||e.hidden):[]);
  const model=createMemo(()=>mode()===2&&props.active()?neighborhood(index(),tableName()):undefined);
  const overviewKeys=createMemo(()=>issues()?issueRows().map(e=>e.key):
    groups()?groupRows().map(g=>g.name):matches().map(o=>o.name));
  const overviewCursor=createMemo(()=>overviewKey()===undefined?0:overviewKeys().indexOf(overviewKey()!));
  const selectOverview=(position:number)=>setOverviewKey(overviewKeys()[position]);
  const positions=createMemo(()=>({
    direct:new Map(model()?.direct.map((edge,i)=>[edge.key,i])),
    further:new Map(model()?.further.map((edge,i)=>[edge.key,i])),
  }));
  const directCursor=()=>positions().direct.get(directKey()??"")??-1;
  const furtherCursor=()=>furtherKey()===undefined?0:positions().further.get(furtherKey()!)??-1;
  const workspaceWidth=()=>measured().width||workspaceBox?.width||Math.max(0,props.width()-2);
  const workspaceHeight=()=>measured().height||workspaceBox?.height||0;
  const contentWidth=()=>Math.max(0,workspaceWidth()-2);
  const graphWidth=()=>contentWidth();
  const graphHeight=()=>contentWidth()<76?0:workspaceHeight()>=13?9:workspaceHeight()>=11?7:0;
  const bodyRows=()=>Math.max(1,workspaceHeight()-4);
  const layout=createMemo(()=>{
    const p=model();
    return p?layoutNeighborhood(index(),p,graphWidth(),graphHeight(),directKey()):undefined;
  });
  const drawing=createMemo(()=>layout()?.drawing);
  const raster=createMemo(()=>drawing()?drawingCells(drawing()!,tableName()):[]);
  const directEntries=()=>model()?.direct??[];
  const entries=()=>panel()==="direct"?directEntries():model()?.further??[];
  const currentIndex=()=>panel()==="direct"?directCursor():furtherCursor();
  const currentEdge=()=>entries()[currentIndex()];
  const selectedDirect=()=>directEntries()[directCursor()];
  const selectedRoute=createMemo(()=>drawing()?.routes.find(r=>r.edge.key===selectedDirect()?.key));
  const lines=createMemo(()=>{
    const route=selectedRoute();
    const mask=new Set(route?.cells.map(p=>p.y*graphWidth()+p.x));
    const width=graphWidth();
    return raster().map((row,y)=>{
      const chunks=[];
      let pending="",color=false;
      for(let x=0;x<row.length;x++){
        const mark=mask.has(y*width+x);
        if(mark!==color&&pending){chunks.push({text:pending,marked:color});pending="";}
        color=mark;pending+=row[x];
      }
      if(pending.trimEnd())chunks.push({text:pending.trimEnd(),marked:color});
      return chunks;
    });
  });
  const recordPage=()=>record().page;
  const sourceTable=()=>record().trail.at(-1)?.target ?? record().origin?.locator.table;
  const actions=createMemo(()=>{
    const n=sourceTable();
    return props.active() && mode()===3 && n!==undefined ? index().actions(n) : [];
  });
  const recordEntry=()=>record().trail.at(-1);
  const recordMapping=createMemo(()=>{
    const step=recordEntry();
    if(!step || !props.active() || mode()!==3)return "";
    const edge=index().directDeclarations(step.child).find(e=>e.key===step.edgeKey);
    if(!edge)return label(step.child)+" #"+step.id;
    return label(edge.child)+"."+label(edge.mappings[0]?.from??"?")+" → "+
      label(edge.parent??edge.declaredParent)+"."+label(edge.mappings[0]?.to??"?")+
      (edge.mappings.length>1?" +"+(edge.mappings.length-1)+" pairs":"");
  });
  const recordRow=()=>recordPage()?.rows[recordEntry()?.selected??0];
  const recordRecord=()=>record().origin;
  const visibleRows=()=>Math.max(2, Math.min(18, workspaceHeight()-8));
  const detailMappingRows=()=>Math.max(1,Math.min(12,bodyRows()-5));
  const actionRows=()=>Math.max(2,visibleRows()-1);
  // Four fixed rows: tabs, title, accounting, then the selected mapping.
  // Charge the fallback explanation and paging row before allocating any list.
  const isView=()=>index().objects.get(tableName())?.kind==="view";
  const graphVisible=()=>!isView()&&!listOpen()&&!!drawing()&&!drawing()?.reason&&graphHeight()>0;
  const fallbackReason=()=>isView()?"Saved query · s Structure for SQL · d Data for results":panel()==="direct"&&!listOpen()&&!graphVisible()?
    drawing()?.reason??"List view · not enough height":"";
  const edgeRows=()=>Math.max(0,Math.min(16,bodyRows()-(graphVisible()?drawing()!.height:0)-(fallbackReason()?1:0)));
  const extraRows=()=>graphVisible()&&panel()==="direct"&&edgeRows()>=2?edgeRows():0;
  const extraFurther=()=>depth()===2&&extraRows()>=4?Math.min(model()?.further.length??0,Math.floor(extraRows()/2)-1):0;
  const extraDirect=()=>Math.max(0,extraRows()-1-(extraFurther()?1+extraFurther():0));
  const listRows=()=>Math.max(1,edgeRows()-(entries().length>edgeRows()?1:0));
  const listHasPages=()=>edgeRows()>0&&entries().length>listRows();
  const list=(n:number)=>Array.from({length:n},(_,i)=>i);
  const cursorWindow=(length:number,c:number,budget:number)=>{
    const start=Math.floor(Math.max(0,c)/budget)*budget;
    return list(Math.min(budget,Math.max(0,length-start))).map(i=>i+start);
  };
  const short=(x:string)=>clipped(x,Math.max(20,props.width()-6));
  const detailLine=(x:string)=>{
    const limit=Math.max(20,props.width()-8);
    if(Bun.stringWidth(x)<=limit)return x;
    const segments=Array.from(segmenter.segment(x),part=>part.segment);
    const offset=Math.min(detailX(),Math.max(0,segments.length-1));
    return (offset?"‹ ":"")+clipped(segments.slice(offset).join(""),limit);
  };
  const panDetail=(direction:number)=>setDetailX(x=>Math.max(0,x+direction*Math.max(8,Math.floor(props.width()/3))));
  const moveRecordAction=(delta:number)=>setRecordAction(i=>Math.max(0,Math.min(actions().length-1,i+delta)));
  const switchMode=(m:1|2|3)=>{
    setMode(m);setListOpen(false);
    setSearching(false);setDetail(false);setMapOffset(0);setDetailX(0);setNotice("");setPathOpen(false);
  };
  const mark=():Mark=>({mode:mode(),focus:focus(),direct:directKey(),depth:depth(),panel:panel(),further:furtherKey(),listOpen:listOpen()});
  const jump=(name:string,selected?:string)=>{
    if(!index().visible(name))return;
    setHistory(h=>[...h.slice(-31),mark()]);
    const declarations=index().directDeclarations(name);
    const first=declarations.find(edge=>!edge.hidden&&!edge.issue&&edge.parent!==undefined)??declarations[0];
    setFocus(name);setDepth(1);setPanel("direct");setFurtherKey(undefined);
    setDirectKey(selected??first?.key);switchMode(2);
  };
  const returnHistory=()=>{
    const h=history().at(-1);
    if(!h){switchMode(1);return;}
    setHistory(history().slice(0,-1));switchMode(h.mode);
    setFocus(h.focus);setDirectKey(h.direct);setDepth(h.depth);setPanel(h.panel);setFurtherKey(h.further);setListOpen(h.listOpen);
  };
  const chooseSource=()=>{
    const active=props.state();
    if (active.busy || record().busy) return;
    if(!trail.start(active,props.explorer.relationshipViewport())) {
      switchMode(3);
      return;
    }
    switchMode(3);
    setRecordAction(0);setPicking(true);setRecordInspect(false);
  };
  // Manual lookup never changes Data's current source, selection or filters.
  const follow=async (action:Action)=>{
    if(await trail.follow(action)){setPicking(false);setRecordInspect(false);setRecordFocus(0);setRecordAction(0);}
  };
  const fromEdge=(out:boolean)=>{
    const edge=currentEdge();
    if(!edge||edge.issue||edge.hidden||edge.parent===undefined){
      setNotice(!edge?emptyMessage():edge.hidden?"Endpoint hidden · change scope":"Unresolved key · see Detail");return;
    }
    const t=out?edge.child:edge.parent;
    if(props.state().context.table!==t) {
      props.openTable(t,0);
      return;
    }
    chooseSource();
    const target=out?edge.parent:edge.child;
    const i=index().actions(t).findIndex(a=>a.edge.key===edge.key && a.target===target && a.direction===(out?"out":"in"));
    if(i>=0) setRecordAction(i);
  };
  const returnSource=async ()=>{
    if(await trail.returnToSource(d=>props.explorer.restoreVerifiedData(d))){
      setPathOpen(false);setRecordInspect(false);props.returnToData();
    }
  };
  const openMatch=async (column?:string)=>{
    if(await trail.openMatch(d=>props.explorer.restoreVerifiedData(d))){
      props.returnToData();
      if(column!==undefined)await props.explorer.inspect(column);
    }
  };
  const recordBack=async ()=>{
    if (pathOpen()) { setPathOpen(false);return; }
    if (recordInspect()) { setRecordInspect(false);return; }
    if (picking() && recordEntry()) {setPicking(false);return;}
    if(record().trail.length<=1){await returnSource();return;}
    if(await trail.back())setPicking(false);
  };
  let previousCatalog="";
  let previousRevision:string|undefined, previousPath="";
  createEffect(()=>{
    const s=props.state(), path=s.path,c=catalogId(), revision=s.page?.revision;
    if (previousCatalog && (c!==previousCatalog || path!==previousPath)) {
      setFocus(undefined);setHistory([]);switchMode(1);trail.reset();
      viewer.close();setMapTrail([]);setDirectory(false);setRadius(0);
      setOverviewKey(undefined);setDirectKey(undefined);setFurtherKey(undefined);
      setDepth(1);setPanel("direct");setScope(false);setIssues(false);setGroups(false);setQuery("");
      setPicking(true);setRecordAction(0);setRecordInspect(false);setRecordFocus(0);
      if(path===previousPath)setNotice("Catalog changed · choose a relationship again");
    } else if (previousRevision && revision && revision!==previousRevision && trail.state.origin) {
      trail.invalidate();
    }
    previousCatalog=c;previousPath=path;previousRevision=revision;
  });
  const jumpPath=async (hops:number)=>{
    if(hops===record().trail.length){setPathOpen(false);return;}
    if(hops===0){await returnSource();return;}
    if(await trail.backTo(hops)){
      setPathOpen(false);setRecordInspect(false);setPicking(!trail.active);

    }
  };
  const inspectRecordMapping=()=>{
    const step=recordEntry();
    if(!step||!index().visible(step.child))return;
    const target=index().directDeclarations(step.child).findIndex(edge=>edge.key===step.edgeKey);
    if(target<0)return;
    jump(step.child,step.edgeKey);setDetail(true);
  };
  const maxCursor=()=>Math.max(0,(mode()===1?(issues()?issueRows().length:groups()?groupRows().length:matches().length):entries().length)-1);
  const selectEdge=(which:"direct"|"further",edge:Declaration)=>{
    if(which==="direct")setDirectKey(edge.key);else setFurtherKey(edge.key);
    setMapOffset(0);setDetailX(0);
  };
  const move=(delta:number)=>{
    const position=mode()===1?overviewCursor():currentIndex();
    const next=Math.max(0,Math.min(maxCursor(),position+delta));
    if(mode()===1)selectOverview(next);
    else if(entries()[next])selectEdge(panel(),entries()[next]!);
  };
  // Keyboard, click and Enter resolve the same active list, never a parallel
  // list at the same numeric position. Hidden endpoints stay out of scope.
  const activeOverview=()=>{
    if (issues()) {
      const edge=issueRows()[overviewCursor()];
      if (!edge) return;
      const name=index().visible(edge.child)?edge.child:
        edge.parent!==undefined && index().visible(edge.parent)?edge.parent:undefined;
      return {kind:"issue", name} as const;
    }
    if (groups()) return {kind:"component", name:groupRows()[overviewCursor()]?.name} as const;
    return {kind:"table", name:matches()[overviewCursor()]?.name} as const;
  };
  let initialized:RelationshipCatalog|undefined;
  createEffect(()=>{
    const idx=index();
    if(!props.active()||indexBusy())return;
    if(mode()===2 && (focus()===undefined||!idx.visible(focus()!))){
      setFocus(undefined);setHistory([]);switchMode(1);
      setNotice("Table hidden by scope · choose another object");
    }
    if(mode()===2){
      if((directKey()!==undefined&&directCursor()<0) || furtherCursor()<0){
        setDetail(false);setListOpen(false);setPanel("direct");setFurtherKey(undefined);
        if(directCursor()<0)setDirectKey(undefined);
        setNotice("Selection no longer in scope · select a link");
      }
      if(furtherKey()===undefined&&model()?.further.length)setFurtherKey(model()!.further[0]!.key);
    }
    if(mode()!==1)return;
    if(initialized===idx){
      if(overviewKey()===undefined && overviewKeys().length)selectOverview(0);
      return;
    }
    initialized=idx;
    if(overviewKey()!==undefined&&overviewCursor()>=0)return;
    const current=props.state().context.table;
    const target=idx.tableHasUsableLink(current)?current:idx.discoverySummary().suggested?.name??current;
    selectOverview(Math.max(0,overviewKeys().indexOf(target??"")));
  });
  const filteredCounts=createMemo(()=>{
    const rows=matches();
    return {objects:rows.length,tables:rows.filter(o=>o.kind!=="view").length,
      views:rows.filter(o=>o.kind==="view").length};
  });
  const previewFocus=()=>activeOverview()?.name;
  const allPreviewEdges=createMemo(()=>{
    const name=previewFocus();
    if(name===undefined)return [];
    return index().directDeclarations(name);
  });
  const previewEdges=createMemo(()=>allPreviewEdges().slice(0,workspaceHeight()<11?1:4));
  const mapTable=createMemo(()=>{
    if(!props.active()||mode()!==1||indexBusy()||directory()||groups()||issues()||searching()||query())return;
    const name=previewFocus();
    if(name!==undefined && index().objects.get(name)?.kind!=="view" && summary().tables)return name;
  });
  const plan=createMemo(()=>{
    const name=mapTable();
    return name===undefined?undefined:databaseMap(index(),name,radius());
  });
  createEffect(()=>{plan();setPanX(0);setPanY(-1);});
  const [directionInfo,setDirectionInfo]=createSignal(false);
  const toggleDirectionInfo=()=>setDirectionInfo(open=>!open);
  createEffect(()=>{if(!plan())setDirectionInfo(false);});
  const mapPreviews=createMemo(()=>{
    const name=mapTable();
    if(name===undefined)return [];
    const groups=[
      {title:"IN · Referenced by",color:theme.identity,edges:[] as Declaration[]},
      {title:"OUT · References",color:theme.reference,edges:[] as Declaration[]},
      {title:"SELF · Same table",color:theme.accent,edges:[] as Declaration[]},
    ];
    for(const e of allPreviewEdges())groups[e.child!==name?0:e.parent===name?2:1]!.edges.push(e);
    let left=workspaceHeight()<11?1:workspaceHeight()<13?2:radius()===1&&workspaceHeight()===13?3:4;
    const active=groups.filter(g=>g.edges.length);
    return active.flatMap(({title,color,edges},i)=>{
      // Reserve a line for each remaining direction before filling the preview.
      const take=Math.min(left,edges.length,Math.max(1,left-(active.length-i-1)));
      left-=take;
      const count=take===edges.length?String(take):take+"/"+edges.length;
      return edges.slice(0,take).map((edge,j)=>({edge,color,heading:j?"":title+" ("+count+")"}));
    });
  });
  const mapHeight=()=>Math.max(1,Math.min(65,workspaceHeight()-6-(directionInfo()?4:mapPreviews().length)));
  const tables=createMemo(()=>matches().filter(o=>o.kind!=="view"));
  const tablePosition=createMemo(()=>tables().findIndex(o=>o.name===mapTable()));
  const railWidth=()=>contentWidth()>=100&&mapHeight()>=5?Math.min(34,Math.floor(contentWidth()/4)):0;
  const tableRows=createMemo(()=>{
    const count=Math.max(1,mapHeight()-2);
    const start=Math.max(0,Math.min(tables().length-count,tablePosition()-Math.floor(count/2)));
    return tables().slice(start,start+count);
  });
  const frame=createMemo(()=>{
    const m=plan();
    return m?mapFrame(m,Math.min(240,contentWidth()-railWidth()),mapHeight(),panX(),panY()):undefined;
  });
  const pan=(dx:number,dy:number)=>{
    const f=frame();if(!f)return;
    setPanX(Math.max(0,Math.min(f.maxX,f.sx+dx)));setPanY(Math.max(0,Math.min(f.maxY,f.sy+dy)));
  };
  const mapSelect=(name:string,following=false)=>{
    if(!following)setMapTrail([]);
    const pos=overviewKeys().indexOf(name);
    if(pos<0)return;
    setDirectory(false);selectOverview(pos);
  };
  const wideHeader=()=>!!plan()&&contentWidth()>=120;
  const mapSummary=()=>{
    const {tables,views,connectedGroups,unresolved,hidden}=summary();
    const issues=unresolved+hidden;
    return tables+" tables · "+views+" views · "+connectedGroups+(connectedGroups===1?" group":" groups")+" · "+issues+(issues===1?" issue":" issues");
  };
  const mapGuide=()=>{
    const n=mapTable();if(n===undefined)return "";
    const obj=index().objects.get(n)!;
    if(obj.diagnostic)return label(n)+" · Metadata unavailable";
    const keys=obj.columns.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>label(c.name));
    return "› "+label(n)+" · "+
      (index().tablePeerCount(n)===0&&index().tableHasUsableLink(n)?"self-reference":index().tablePeerCount(n)+(index().tablePeerCount(n)===1?" neighbor":" neighbors"))+
      (contentWidth()>100?" · "+obj.columns.length+(obj.columns.length===1?" column · ":" columns · ")+(keys.length?"PK "+keys.join(", "):"No declared PK"):"")+(plan()?.limited?" · partial map":"");
  };
  const guideNext=createMemo(()=>{
    const n=mapTable(),m=plan();if(n===undefined||!m)return;
    // Prefer an unseen connecting table, not an inferred business relationship.
    const visited=new Set(mapTrail());
    let best:string|undefined,bestScore=-1;
    for(const child of m.branches.get(m.nodes.get(n)!)??[]){
      if(visited.has(child.name))continue;
      // Prefer an incoming join table with a second outward destination on ties.
      const forward=m.branches.get(child)?.some(next=>next.via?.edge.child===child.name);
      const bridge=child.via?.edge.child===child.name && forward;
      const score=2*index().tablePeerCount(child.name)+Number(bridge);
      if(score>bestScore){best=child.name;bestScore=score;}
    }
    return best;
  });
  const guideStep=(back:boolean)=>{
    const target=back?mapTrail().at(-1):guideNext();
    if(target===undefined||!index().visible(target))return;
    setMapTrail(back?mapTrail().slice(0,-1):[...mapTrail().slice(-31),mapTable()!]);
    mapSelect(target,true);
  };
  const changeTable=(delta:number)=>{
    setMapTrail([]);
    const all=matches(),origin=overviewCursor();
    for(let i=1;i<=all.length;i++){
      const pos=(origin+delta*i+all.length)%all.length;
      if(all[pos]?.kind!=="view"){selectOverview(pos);break;}
    }
  };
  const openBrowser=async()=>{
    const name=mapTable(),idx=index();if(name===undefined)return;
    try {
      await viewer.open(idx,name,radius());
      if(index()===idx)setNotice("Opened local schema snapshot · no records · not live");
    } catch(error){if(index()===idx)setNotice(error instanceof Error?error.message:"Cannot open browser");}
  };
  const displayMap=()=>{
    if(mode()!==1)switchMode(1);
    const idx=index(),choice=idx.discoverySummary().suggested?.name;
    setSearching(false);setIssues(false);setGroups(false);setDirectory(false);setQuery("");
    const current=previewFocus();
    const name=current!==undefined&&idx.objects.get(current)?.kind!=="view"?current:choice??matches().find(o=>o.kind!=="view")?.name;
    if(name!==undefined)mapSelect(name);
  };
  const mapHint=()=>{
    const m=plan(),f=frame();if(!m||!f)return "";
    const self=m.extra.filter(e=>e.child===e.parent).length;
    const current=props.state().context.table;
    const guide=mapTable()===current&&index().tableHasUsableLink(current)?"Current connected Data table: "+label(current):
      mapTable()===summary().suggested?.name?"Suggested start: "+label(mapTable()!)+" · Data: "+label(current)+" · "+tableLabel(current):"";
    const detail=(m.limited?"Partial map · ":"")+m.nodes.size+" tables · "+(m.links.length-m.extra.length)+" paths"+
      (m.extra.length?" · +"+m.extra.length+" off tree"+(self?" ("+self+" self)":""):"")+
      (f.maxX||f.maxY?" · pan ←→ PgUp/Dn":" · arrows point to referenced tables");
    return guide?(contentWidth()>115?guide+"  /  "+detail:guide):detail;
  };
  const overviewRows=()=>Math.max(1,Math.min(18,workspaceHeight()-(groups()||issues()?6:7+Math.max(1,previewEdges().length))));
  const tableLabel=(name:string)=>{
    const object=index().objects.get(name);
    return object?.kind==="view"?"view":object?.kind==="virtual"?"virtual table":object?.kind??"table";
  };
  const currentObjectLabel=()=>{
    const name=props.state().context.table;
    const object=name?index().objects.get(name):undefined;
    const first=name?index().tableComponent(name):undefined;
    const status=!object?"unavailable":object.kind==="view"?"not part of the FK diagram":
      index().tableHasUsableLink(name!)?"has usable declared links":"no usable declared relationship";
    return (name?"Data: "+label(name)+" · "+tableLabel(name)+" · "+status:"No current Data object")+
      (first?" · Group: "+label(first.name)+" ("+first.size+")":"");
  };
  const recommendationText=()=>{
    const name=activeOverview()?.name;
    if(name===undefined)return "Choose an object to preview its declared links";
    if(focus()===name)return "Selected object: "+label(name);
    if(name===props.state().context.table&&index().tableHasUsableLink(name))return "Current connected Data table: "+label(name);
    if(name===summary().suggested?.name)return "Suggested start: "+label(name)+" · Enter to accept";
    if(!summary().rankingComplete&&!index().tableHasUsableLink(props.state().context.table))
      return "Suggestion unavailable · choose a table manually";
    return "Selected object: "+label(name);
  };
  const triggerOverview=(tab?:0|1)=>{
    const name=activeOverview()?.name;
    if(name===undefined){setNotice("No available table in this scope");return;}
    if(tab===undefined)jump(name,issues()?issueRows()[overviewCursor()]?.key:undefined);else props.openTable(name,tab);
  };
  const openPreviewEdge=(edge:Declaration)=>{
    const name=activeOverview()?.name;
    if(name===undefined)return;
    jump(name,edge.key);setDetail(true);
  };
  const modeShortcut=(next:1|2|3)=>{
    if(indexBusy())return;
    // Seed choices only. A resumed trail must never be replaced or queried here.
    if(next===3 && !record().origin && !record().blocked && !props.state().busy){
      chooseSource();return;
    }
    if(next===mode()){setSearching(false);return;}
    if(next===2 && mode()===1){triggerOverview();return;}
    if(next===2 && focus()===undefined){
      const table=props.state().context.table;
      const target=index().tableHasUsableLink(table)?table:index().discoverySummary().suggested?.name??table;
      jump(target);return;
    }
    switchMode(next);
  };
  const back=()=>{
    if(mode()===1)return;
    if(mode()===3)void recordBack();
    else if(mode()===2&&detail())setDetail(false);
    else if(mode()===2&&listOpen())setListOpen(false);
    else returnHistory();
  };
  const toggleDetail=()=>{
    if(!currentEdge())return;
    setDetail(x=>!x);setListOpen(false);setMapOffset(0);setDetailX(0);
  };
  const showPanel=(next:"direct"|"further")=>{
    if(next==="further")setDepth(2);
    setPanel(next);setListOpen(false);setDetail(false);setMapOffset(0);setDetailX(0);
  };
  const toggleDepth=()=>{
    if(depth()===2){setDepth(1);showPanel("direct");}else setDepth(2);
  };
  const scrollMappings=(delta:number)=>{
    setMapOffset(x=>Math.max(0,Math.min(Math.max(0,(currentEdge()?.mappings.length??1)-1),x+delta)));
  };
  const toggleScope=()=>{setScope(x=>!x);setMapOffset(0);setDetailX(0);};
  const help=()=>setNotice(notice()?"":mode()===1
    ? "g follow · b back · Enter links · t depth · m map · v list · d Data · s Structure · c groups · x issues · h scope"
    : mode()===2 ? "↑↓ links · Enter detail · Space depth · ←→ panel · l list"
    : "v path · s source · o open match · Home first · n/p pages · comma/period columns · i inspect · b Back · Esc Cancel");
  onMount(()=>onCleanup(props.register(key=>{
    if(!props.active())return false;
    if(indexBusy()&&kNavigation(key.name))return true;
    const k=key.name, char=key.sequence, wasSearching=searching();
    if(wasSearching && k!=="escape" && k!=="return" && k!=="tab")return true;
    if (record().busy && (k==="escape"||k==="c")) {
      trail.cancel();void props.explorer.cancel();key.preventDefault();return true;
    }
    if(notice())setNotice("");
    let used=true;
    if(plan()&&(k==="i"||(k==="escape"&&directionInfo())))toggleDirectionInfo();
    else if(k==="escape" && mode()===2 && detail())setDetail(false);
    else if(k==="escape"&&mode()===2&&listOpen())setListOpen(false);
    else if(k==="escape"&&mode()===3&&pathOpen())setPathOpen(false);
    else if(k==="escape"&&mode()===3&&recordInspect())setRecordInspect(false);
    else if(wasSearching && (k==="escape"||k==="tab"))setSearching(false);
    else if(wasSearching && k==="return"){setSearching(false);triggerOverview();}
    else if(["1","2","3"].includes(char)) modeShortcut(Number(char) as 1|2|3);
    else if(char==="?"||k==="?") help();
    else if(k==="h")toggleScope();
    else if(k==="r" && mode()===3 && !record().busy){
      trail.invalidate();void props.explorer.refresh();
    }
    else if(k==="b"&&plan())guideStep(true);
    else if(k==="b")back();
    else if(k==="tab" && mode()===2)toggleDetail();
    else if(k==="tab" && mode()===3 && recordPage()){setRecordInspect(false);setPicking(x=>!x);}
    else if(mode()===1){
      if(k==="m")displayMap();
      else if(k==="v"){setDirectory(true);setIssues(false);setGroups(false);}
      else if(char==="B"&&plan())void openBrowser();
      else if(k==="g"&&plan())guideStep(false);
      else if(k==="t"&&plan())setRadius(((radius()+1)%4) as MapDepth);
      else if((k==="up"||k==="down")&&plan())changeTable(k==="down"?1:-1);
      else if((k==="left"||k==="right")&&plan())pan(k==="left"?-1:1,0);
      else if((k==="pageup"||k==="pagedown")&&plan())pan(0,k==="pageup"?-1:1);
      else if(char==="/"){if(issues())setOverviewKey(undefined);setIssues(false);setSearching(true);}
      else if(k==="x"){setIssues(x=>!x);setGroups(false);setOverviewKey(undefined);}
      else if(k==="c"){setGroups(x=>!x);setIssues(false);setOverviewKey(undefined);}
      else if(k==="return")triggerOverview();
      else if(k==="up"||k==="down")move(k==="down"?1:-1);
      else if(k==="pageup"||k==="pagedown")move((k==="pagedown"?1:-1)*overviewRows());
      else if(k==="d"||k==="s")triggerOverview(k==="d"?0:1);
      else used=false;
    } else if(mode()===2) {
      if(k==="m")displayMap();
      else if(k==="up"||k==="down"){if(detail())scrollMappings(k==="down"?1:-1);else move(k==="down"?1:-1);}
      else if(k==="pageup"||k==="pagedown")move((k==="pagedown"?1:-1)*listRows());
      else if(detail()&&(k==="left"||k==="right"))panDetail(k==="right"?1:-1);
      else if(k==="left"||k==="right"){
        if(depth()===2){showPanel(k==="right"?"further":"direct");}
        else used=false;
      }
      else if(k==="return")toggleDetail();
      else if(k==="space"||char===" ")toggleDepth();
      else if(k==="l"){setListOpen(x=>!x);setDetail(false);}
      else if(k==="j"||k==="k") {
        const d=currentEdge(), name=k==="j"?d?.child:d?.parent;
        if(name!==undefined && name!==tableName())jump(name);
      } else if(k==="d"||k==="s")props.openTable(tableName(),k==="d"?0:1);
      else if(k==="f"||k==="g")fromEdge(k==="f");
      else used=false;
    } else {
      const step=recordEntry();
      if(k==="a")chooseSource();
      else if(k==="d")props.returnToData();
      else if(k==="s")void returnSource();
      else if(k==="o")void openMatch();
      else if(k==="home"&&!picking())void trail.page(0);
      else if(k==="e"&&recordEntry())inspectRecordMapping();
      else if(k==="v"&&recordRecord()){setPathCursor(record().trail.length);setPathOpen(x=>!x);}
      else if(pathOpen()&&k==="return")void jumpPath(pathCursor());
      else if(k==="up"||k==="down"){
        const delta=k==="down"?1:-1;
        if(pathOpen())setPathCursor(i=>Math.max(0,Math.min(record().trail.length,i+delta)));
        else if(recordInspect())setRecordFocus(i=>Math.max(0,Math.min((recordPage()?.columns.length??1)-1,i+delta)));
        else if(picking())moveRecordAction(delta);
        else if(step)trail.select(step.selected+delta);
      } else if(k==="return"&&recordInspect()&&recordPage()?.columns[recordFocus()]!==undefined)void openMatch(recordPage()!.columns[recordFocus()]!);
      else if(k==="return"&&picking()){const a=actions()[recordAction()];if(a)void follow(a);}
      else if((k==="return"||k==="i")&&recordRow()){setRecordInspect(x=>!x);setRecordFocus(0);}
      else if(k==="m"&&recordPage()){setPicking(x=>!x);setRecordInspect(false);setRecordAction(0);}
      else if(picking()&&(k==="pageup"||k==="pagedown"))moveRecordAction((k==="pagedown"?1:-1)*actionRows());
      else if(k==="n"||k==="p"||k==="pageup"||k==="pagedown")void trail.page(k==="n"||k==="pagedown"?1:-1);
      else if(char===","||char===".")void trail.columns(char==="."?1:-1);
      else used=false;
    }
    if(used)key.preventDefault();
    return used;
  })));
  let graphBox:BoxRenderable|undefined;
  const edgeDirection=(e:Declaration)=>{
    const n=mode()===1?previewFocus():tableName();
    return e.child===n&&e.parent===n?"SELF":e.child===n?"OUT":e.parent===n?"IN":"VIA";
  };
  const edgeTitle=(e:Declaration)=>edgeDirection(e)+"  "+label(e.child)+" #"+e.fk.id+" → "+label(e.parent??e.declaredParent);
  const edgeStatus=(e:Declaration)=>layout()?.states.get(e.key)??(e.hidden?"hidden":e.issue?"unresolved":"list-only");
  const unavailable=()=>!!index().objects.get(tableName())?.diagnostic;
  const emptyMessage=()=>unavailable()?"Relationship metadata unavailable":entries().length?"Select a relationship":panel()==="further"?"No further connections":"No declared foreign keys";
  const mapping=(e:Declaration)=>edgeDirection(e)+" "+mappingPair(e);
  const mappingPair=(e:Declaration)=>label(e.child)+"."+label(e.mappings[0]?.from??"?")+" → "+
    label(e.parent??e.declaredParent)+"."+label(e.mappings[0]?.to??"?")+
    (e.mappings.length>1?" +"+(e.mappings.length-1)+" pairs":"")+(e.hidden?" · hidden":e.issue?" · unresolved":"");
  // Leave room for all three actions. Never split a count or show half an FK id.
  const linkCounts=createMemo(()=>{
    const n=directEntries().length, ledger=layout()?.ledger;
    const budget=graphWidth()-" [Direct] [Further ] [List]".length-String(model()?.further.length??0).length;
    const drawn=(ledger?.drawn??0)+" drawn";
    const extra=[ledger?.["list-only"] && ledger["list-only"]+" in list", ledger?.unresolved && ledger.unresolved+" unresolved",
      ledger?.hidden && ledger.hidden+" hidden"].filter(Boolean).join(" · ");
    const counts=drawn+(extra?" · "+extra:"");
    const full=n+" declarations · "+counts;
    const key=selectedRoute()&&graphVisible()&&!detail()&&panel()==="direct"?" · FK highlighted #"+selectedDirect()!.fk.id:"";
    const compact=n+" declarations · "+drawn+(ledger?.["list-only"]?" L"+ledger["list-only"]:"")+
      (ledger?.unresolved?" U"+ledger.unresolved:"")+(ledger?.hidden?" H"+ledger.hidden:"");
    return [full+key,compact+key,full,compact,counts].find(value=>value.length<=budget)??n+" links · "+drawn;
  });
  const caption=()=>currentEdge()?(currentIndex()+1)+"/"+entries().length+" "+mapping(currentEdge()!):emptyMessage();
  createEffect(()=>{
    if(!props.active())return;
    props.status(notice() || (mode()===2?label(tableName())+" · "+(panel()==="direct"?"Direct":"Further")+
      " · ↑↓ links · Enter detail · Space depth · b Back":mode()===1?(plan()?"↑↓ table · g/b guide · ←→ PgUp/Dn pan · v list · B browser":"Overview · / search · m map · d Data · s Structure"):""));
  });
  return <box ref={box=>workspaceBox=box} onSizeChange={function(this:BoxRenderable){setMeasured({width:this.width,height:this.height});}} id="relationship-workspace" minHeight={0} minWidth={0} flexGrow={1}
    flexDirection="column" paddingX={1} overflow="hidden">
    <box flexDirection="row" height={1} flexShrink={0} gap={wideHeader()?3:1}>
      <text height={1} flexShrink={0} id="rel-overview" fg={mode()===1?theme.accent:theme.reference} onMouseDown={()=>modeShortcut(1)}>[1 Overview]</text>
      <text height={1} flexShrink={0} id="rel-neighborhood" fg={mode()===2?theme.accent:theme.reference} onMouseDown={()=>modeShortcut(2)}>[2 Neighborhood]</text>
      <text height={1} flexShrink={0} id="rel-records" fg={mode()===3?theme.accent:theme.reference} onMouseDown={()=>modeShortcut(3)}>[3 Records]</text>
      <text height={1} flexShrink={0} fg={theme.muted} onMouseDown={help}>[? Help]</text>
      <Show when={plan()}><text height={1} flexShrink={0} fg={theme.identity} onMouseDown={toggleDirectionInfo}>
        {contentWidth()<75?"[i]":directionInfo()?"[i Close]":"[i IN / OUT]"}</text></Show>
      <Show when={wideHeader()}>
        <box flexGrow={1}/><text height={1} fg={theme.muted}>{mapSummary()}</text>
      </Show>
      <Show when={(mode()===1&&!plan())||(mode()===2&&isView())}><text height={1} fg={theme.reference} onMouseDown={displayMap}>[Map]</text></Show>
    </box>
    <Show when={!indexBusy()} fallback={<text fg={theme.reference}>Indexing relationships…</text>}>
    {/* Overview stays mounted while hidden: remounting rebuilds rel-search, whose native editor memory OpenTUI 0.5.x never frees. */}
    <box visible={mode()===1} flexDirection="column" flexShrink={0} minWidth={0}>
      <box flexDirection="row" height={1} flexShrink={0} gap={wideHeader()?3:1}>
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>{if(issues())setOverviewKey(undefined);setIssues(false);setSearching(true);}}>{wideHeader()?"[/] Find ":"/ Find"}</text>
        <input id="rel-search" width={Math.max(12,Math.min(40,props.width()-52))}
          backgroundColor={theme.selected} placeholder="Table or component" value={query()} focused={props.active()&&mode()===1&&searching()}
          onMouseDown={()=>{if(issues())setOverviewKey(undefined);setIssues(false);setSearching(true);}}
          onInput={q=>{setQuery(q);setOverviewKey(undefined);}} />
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>{setIssues(x=>!x);setGroups(false);setOverviewKey(undefined);}}>[x Issues]</text>
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>{setGroups(x=>!x);setIssues(false);setOverviewKey(undefined);}}>[c Groups]</text>
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={toggleScope}>{scope()?"[Hide internal]":"[Show internal]"}</text>
      </box>
      <Show when={!!plan()}><box flexDirection="column" flexShrink={0}>
        <Show when={!wideHeader()}><text height={1} fg={theme.muted}>{short(mapSummary())}</text></Show>
        <box flexDirection="row" gap={wideHeader()?3:1} height={1} flexShrink={0}>
          <Show when={wideHeader()}><text fg={theme.identity} onMouseDown={()=>setRadius(((radius()+1)%4) as MapDepth)}>[t] Depth</text></Show>
          <For each={[1,2,3,0] as MapDepth[]}>{d=><text bg={radius()===d?theme.selected:theme.background} fg={radius()===d?theme.accent:theme.reference} onMouseDown={()=>setRadius(d)}>{d===0?"[All]":d===1?"[Direct]":"["+d+" hops]"}</text>}</For>
          <text fg={theme.reference} onMouseDown={()=>setDirectory(true)}>{contentWidth()<70?"[Tables]":"[v Tables & views]"}</text>
          <text fg={theme.reference} onMouseDown={()=>void openBrowser()}>{contentWidth()<70?"[Browser B]":"[Open in browser]"}</text>
          <Show when={contentWidth()>=100}>
            <Show when={guideNext()!==undefined}><text fg={theme.identity} onMouseDown={()=>guideStep(false)}>{"[g Follow "+clipped(guideNext()!,Math.min(20,Math.max(4,contentWidth()-(wideHeader()?117:89))))+"]"}</text></Show>
            <Show when={mapTrail().length}><text fg={theme.reference} onMouseDown={()=>guideStep(true)}>[b Back]</text></Show>
          </Show>
        </box>
        <Show when={wideHeader()}><text height={1} fg={theme.border}>{"─".repeat(contentWidth())}</text></Show>
        <box height={1} backgroundColor={theme.selected} flexDirection="row" gap={wideHeader()?3:1}>
          <text fg={theme.reference} onMouseDown={()=>changeTable(-1)}>[↑ Prev]</text>
          <text fg={theme.reference} onMouseDown={()=>changeTable(1)}>[↓ Next]</text>
          <text height={1} fg={theme.accent} onMouseDown={()=>triggerOverview()}>{clipped(mapGuide(),Math.max(1,contentWidth()-(wideHeader()?46:35)))}</text>
          <box flexGrow={1}/>
          <text fg={theme.text} onMouseDown={()=>triggerOverview()}>[Enter Explore]</text>
        </box>
        <box height={mapHeight()} flexShrink={0} flexDirection="row">
          <Show when={railWidth()>0}>
            <box width={railWidth()} flexShrink={0} flexDirection="column" onMouseScroll={ev=>{
              const d=ev.scroll?.direction;
              if(d==="up"||d==="down"){ev.stopPropagation();changeTable(d==="up"?-1:1);}
            }}>
              <text height={1} fg={theme.identity}>{"Tables · "+(tablePosition()+1)+"/"+tables().length}</text>
              <text height={1} fg={theme.muted}>Click or ↑↓ to select</text>
              <For each={tableRows()}>{obj=><text height={1} width={railWidth()-1}
                fg={obj.name===mapTable()?theme.accent:theme.text} onMouseDown={()=>mapSelect(obj.name)}>
                {(obj.name===mapTable()?"› ":"  ")+clipped(label(obj.name),railWidth()-3)}</text>}</For>
            </box>
          </Show>
          <box flexGrow={1} minWidth={0} flexDirection="column">
          <For each={frame()?.lines}>{(line,y)=><text height={1} flexShrink={0} fg={theme.reference}
            onMouseDown={ev=>{
              const hit=frame()?.hits.find(b=>ev.x-2-railWidth()>=b.x&&ev.x-2-railWidth()<b.x+b.w&&y()>=b.y&&y()<b.y+b.h);
              if(hit)mapSelect(hit.name);
            }}><For each={line}>{part=>part.mark?<b style={{fg:theme.accent}}>{part.text}</b>:<span>{part.text}</span>}</For></text>}</For>
          </box>
        </box>
        <text height={1} fg={theme.muted}>{short(mapHint())}</text>
        <Show when={directionInfo()} fallback={
          <For each={mapPreviews()}>{row=><box height={1} flexDirection="row">
            <text width={contentWidth()<90?24:30} fg={row.color} onMouseDown={()=>openPreviewEdge(row.edge)}>{row.heading}</text>
            <text height={1} fg={theme.text} onMouseDown={()=>openPreviewEdge(row.edge)}>{clipped(mappingPair(row.edge),contentWidth()-(contentWidth()<90?24:30))}</text>
          </box>}</For>
        }>
          <text height={1} fg={theme.accent} onMouseDown={toggleDirectionInfo}>Foreign keys: the arrow starts at the key.  [Esc Close]</text>
          <text height={1} fg={theme.identity}>IN   Another table has a key pointing to this table.</text>
          <text height={1} fg={theme.reference}>OUT  This table has a key pointing to another table.</text>
          <text height={1} fg={theme.text}>SELF This table points to itself. No data moves.</text>
        </Show>
      </box></Show>
      <Show when={!plan()}>
      <text height={1} flexShrink={0} fg={theme.muted}>{short(summary().tables+" tables · "+summary().views+" views · components: "+summary().connectedGroups+
        (summary().connectedGroups===1?" connected group":" connected groups")+" · "+summary().isolatedTables+
        (summary().isolatedTables===1?" isolated table":" isolated tables")+" · "+summary().unresolved+" unresolved · "+summary().hidden+" hidden FKs")}</text>
      <text height={1} flexShrink={0} fg={theme.identity}>{issues()?issueRows().length+" declarations with issues":groups()?groupRows().length+" table groups · search does not change group totals":
        filteredCounts().objects+" objects: "+filteredCounts().tables+" tables, "+filteredCounts().views+" views · Enter opens Neighborhood"}</text>
      <Show when={!issues()&&!groups()}>
        <text height={1} flexShrink={0} fg={theme.muted}>{short(currentObjectLabel())}</text>
        <text height={1} flexShrink={0} fg={theme.accent}>{short(recommendationText())}</text>
      </Show>
      <Show when={!issues()} fallback={
        <For each={cursorWindow(issueRows().length,overviewCursor(),overviewRows())}>{i=>{
          const e=()=>issueRows()[i]!;
          return <text height={1} flexShrink={0} id={"rel-issue-"+i} fg={i===overviewCursor()?theme.accent:theme.text}
            onMouseDown={()=>{selectOverview(i);triggerOverview();}}>{short((i===overviewCursor()?"› ":"  ")+label(e().child)+" #"+e().fk.id+" → "+label(e().declaredParent)+" · "+(e().hidden?"hidden":e().issue))}</text>;
        }}</For>
      }>
        <Show when={!groups()} fallback={
          <For each={cursorWindow(groupRows().length,overviewCursor(),overviewRows())}>{i=>{
            const group=()=>groupRows()[i]!;
            return <text height={1} flexShrink={0} fg={i===overviewCursor()?theme.accent:theme.text}
              onMouseDown={()=>{selectOverview(i);triggerOverview();}}>{short((i===overviewCursor()?"› ":"  ")+label(group().name)+" · "+group().size+
                (group().connected?" connected tables":" isolated table"))}</text>;
          }}</For>
        }>
        <For each={cursorWindow(matches().length,overviewCursor(),overviewRows())}>{i=>{
          const o=()=>matches()[i]!;
          const group=()=>index().tableComponent(o().name);
          const peers=()=>index().tablePeerCount(o().name);
          return <text height={1} flexShrink={0} id={"rel-table-"+i} fg={i===overviewCursor()?theme.accent:theme.text}
            onMouseDown={()=>{selectOverview(i);triggerOverview();}}>{short((i===overviewCursor()?"› ":"  ")+label(o().name)+
            (o().diagnostic?" · unavailable":o().kind==="view"?" · view":!index().tableHasUsableLink(o().name)?" · isolated table":peers()===0?" · self-reference":
              " · "+group()?.size+" connected · "+peers()+" peers"))}</text>;
        }}</For>
        <Show when={!matches().length}><text height={1} flexShrink={0}>{summary().tables+summary().views===0?"No user objects":query()?"No matching objects · clear search":"No objects in this scope"}</text></Show>
        </Show>
      </Show>
      <Show when={!issues()&&!groups()}>
        <Show when={previewEdges().length>0} fallback={
          <text height={1} flexShrink={0} fg={theme.muted}>{index().declarations.length===0?(objects().some(o=>o.diagnostic)?"Incomplete schema · no known declarations":"No declared foreign keys · use Structure or Data"):
            summary().unresolved+summary().hidden>0?"No usable link in this scope · see Issues or Show internal":"Selected object has no declared relationships"}</text>
        }>
          <For each={previewEdges()}>{(edge,i)=><text height={1} flexShrink={0} id={"rel-preview-"+i()} fg={theme.reference}
            onMouseDown={()=>openPreviewEdge(edge)}>{short((edge.child===previewFocus()?"OUT ":edge.parent===previewFocus()?"IN  ":"LINK ")+label(edge.child)+"."+
              label(edge.mappings[0]?.from??"?")+" → "+label(edge.parent??edge.declaredParent)+"."+
              label(edge.mappings[0]?.to??"?")+(edge.mappings.length>1?" · +"+(edge.mappings.length-1)+" pairs":"")+
              (edge.issue?" · unresolved":edge.hidden?" · hidden":""))}</text>}</For>
        </Show>
      </Show>
      <Show when={activeOverview()?.name!==undefined}>
        <box flexDirection="row" height={1} flexShrink={0} gap={1}>
          <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>triggerOverview(0)}>[d Data]</text>
          <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>triggerOverview(1)}>[s Structure]</text>
          <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>move(overviewRows())}>[Next list page]</text>
          <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>move(-overviewRows())}>[Previous]</text>
        </box>
      </Show>
      <Show when={(issues()||groups())&&activeOverview()?.name===undefined}>
        <box flexDirection="row" height={1} gap={1}>
          <text onMouseDown={()=>move(-overviewRows())}>[Prev list]</text>
          <text onMouseDown={()=>move(overviewRows())}>[Next list]</text>
        </box>
      </Show>
      </Show>
    </box>
    <Show when={mode()===2}>
      <box flexDirection="row" height={1} flexShrink={0} minWidth={0} gap={1}>
        <text height={1} flexShrink={0} fg={theme.accent}>{clipped(tableName(),Math.max(8,graphWidth()-38))}</text>
        <text height={1} flexShrink={0} id="rel-depth" fg={theme.reference} onMouseDown={toggleDepth}>[Depth {depth()}]</text>
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={toggleDetail}>[Detail]</text>
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={back}>[b Back]</text>
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={toggleScope}>[Scope]</text>
      </box>
      <Show when={!detail()} fallback={
        <Show when={currentEdge()} keyed fallback={<text height={1} flexShrink={0}>{emptyMessage()}</text>}>
          {(e:Declaration)=><box height={bodyRows()} flexShrink={0} flexDirection="column" overflow="hidden">
            <text height={1} flexShrink={0} fg={theme.accent}>{detailLine(edgeTitle(e))}</text>
            <text height={1} flexShrink={0} fg={theme.muted}>{detailLine(e.issue??(e.hidden?"Endpoint hidden in current scope":"Resolved · "+(e.fk.implicitParentKey?"implicit parent PK":"verified eligible parent key")+" · parent 0..1 / children 0..many"))}</text>
            <text height={1} flexShrink={0} fg={theme.muted}>{detailLine("Update "+e.fk.onUpdate+" · Delete "+e.fk.onDelete+" · MATCH "+e.fk.match+(e.parent!==e.declaredParent?" · declared as "+label(e.declaredParent):""))}</text>
            <For each={e.mappings.slice(mapOffset(),mapOffset()+detailMappingRows())}>{(m,i)=>
              <text height={1} flexShrink={0}>{detailLine((mapOffset()+i()+1)+". "+label(m.from)+" → "+(m.to===null?"unavailable":label(m.to))+(e.fk.declaredTo?.[mapOffset()+i()]!==undefined&&e.fk.declaredTo[mapOffset()+i()]!==m.to?" (declared "+label(e.fk.declaredTo[mapOffset()+i()]!)+")":"")+(e.fk.keyCollations?.[mapOffset()+i()]?" · "+label(e.fk.keyCollations[mapOffset()+i()]!):""))}</text>}</For>
            <Show when={e.mappings.length>detailMappingRows()}>
              <box flexDirection="row" height={1} flexShrink={0} gap={1}><text height={1} flexShrink={0} onMouseDown={()=>scrollMappings(-1)}>[↑ pairs]</text><text height={1} flexShrink={0} onMouseDown={()=>scrollMappings(1)}>[↓ pairs]</text></box>
            </Show>
            <box flexDirection="row" height={1} flexShrink={0} gap={1}>
              <text height={1} flexShrink={0} onMouseDown={()=>jump(e.child)}>[j Child]</text>
              <text height={1} flexShrink={0} onMouseDown={()=>panDetail(-1)}>[←]</text>
              <text height={1} flexShrink={0} onMouseDown={()=>panDetail(1)}>[→]</text>
              <Show when={e.parent!==undefined&&!e.hidden}><text height={1} flexShrink={0} onMouseDown={()=>jump(e.parent!)}>[k Parent]</text></Show>
              <Show when={!e.issue&&!e.hidden}>
                <text height={1} flexShrink={0} onMouseDown={()=>fromEdge(true)}>[f Child record]</text>
                <text height={1} flexShrink={0} onMouseDown={()=>fromEdge(false)}>[g Parent record]</text>
              </Show>
            </box>
          </box>}
        </Show>
      }>
        <Show when={graphVisible()}>
          <box ref={graphBox} id="rel-graph" height={drawing()!.height} width={graphWidth()} flexShrink={0}
            flexDirection="column" onMouseDown={event=>{
              const d=drawing();if(!d||!graphBox)return;
              const x=event.x-graphBox.x,y=event.y-graphBox.y;
              const route=d.routes.find(r=>r.cells.some(c=>c.x===x&&c.y===y));
              if(route){selectEdge("direct",route.edge);showPanel("direct");setDetail(true);return;}
              const box=d.boxes.find(b=>x>=b.x&&x<b.x+b.w&&y>=b.y&&y<b.y+b.h);
              if(box&&box.name!==tableName())jump(box.name);
            }}>
            <For each={lines()}>{row=><text height={1} flexShrink={0} fg={theme.reference}><For each={row}>{chunk=>chunk.marked?<b style={{fg:theme.accent}}>{chunk.text}</b>:<span>{chunk.text}</span>}</For></text>}</For>
          </box>
        </Show>
        <Show when={extraDirect()>0 && directEntries().length}>
          <text height={1} flexShrink={0} fg={theme.muted}>Direct relationships · {directEntries().length}</text>
          <For each={cursorWindow(directEntries().length,directCursor(),Math.max(1,extraDirect()))}>{i=>{
            const edge=()=>directEntries()[i]!;
            return <text height={1} flexShrink={0} fg={i===directCursor()?theme.accent:theme.text}
              onMouseDown={()=>{selectEdge("direct",edge());setDetail(true);}}>
              {short((i===directCursor()?"› ":"  ")+mapping(edge())+" · "+edgeStatus(edge()))}
            </text>;
          }}</For>
        </Show>
        <Show when={extraFurther()>0}>
          <text height={1} flexShrink={0} fg={theme.muted}>Further connections · {model()?.further.length} · → to explore</text>
          <For each={model()?.further.slice(0,extraFurther())}>{edge=>
            <text height={1} flexShrink={0} fg={theme.reference}
              onMouseDown={()=>{selectEdge("further",edge);showPanel("further");}}>{short("  "+mapping(edge))}</text>
          }</For>
        </Show>
        <Show when={!graphVisible()||panel()==="further"}>
          <Show when={panel()==="further"&&edgeRows()>0}><For each={cursorWindow(entries().length,furtherCursor(),listRows())}>{i=>{
            const e=()=>entries()[i]!;
            return <text height={1} flexShrink={0} id={"rel-further-"+i} fg={i===furtherCursor()?theme.accent:theme.text}
              onMouseDown={()=>{selectEdge("further",e());setDetail(true);}}>{short((i===furtherCursor()?"› ":"  ")+edgeTitle(e())+" · "+edgeStatus(e()))}</text>;
          }}</For></Show>
          <Show when={listHasPages()}>
            <box flexDirection="row" height={1} flexShrink={0} gap={1}>
              <text id="rel-list-prev" height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>move(-listRows())}>[Prev page]</text>
              <text id="rel-list-next" height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>move(listRows())}>[Next page]</text>
            </box>
          </Show>
          <Show when={panel()==="direct"&&edgeRows()>0&&!graphVisible()}>
            <For each={cursorWindow(directEntries().length,directCursor(),listRows())}>{i=>{
              const e=()=>directEntries()[i]!;
              return <text height={1} flexShrink={0} id={"rel-edge-"+i} fg={i===directCursor()?theme.accent:theme.text}
                onMouseDown={()=>{selectEdge("direct",e());setDetail(true);}}>{short((i===directCursor()?"› ":"  ")+edgeTitle(e())+" · "+edgeStatus(e()))}</text>;
            }}</For>
          </Show>
          <Show when={!entries().length&&(edgeRows()>0||listOpen())}><text height={1} flexShrink={0}>{unavailable()?"Relationship metadata unavailable":panel()==="further"?"No further connections":"No declared foreign keys for this table"}</text></Show>
          <Show when={fallbackReason()}><text height={1} flexShrink={0} fg={theme.muted}>{fallbackReason()}</text></Show>
        </Show>
        <Show when={!directEntries().length&&graphVisible()&&edgeRows()>0&&panel()==="direct"}><text height={1} flexShrink={0} fg={theme.muted}>{unavailable()?"Relationship metadata unavailable":"No declared foreign keys · use Overview or Structure"}</text></Show>
      </Show>
      <box flexGrow={1} minHeight={0}/>
      <box flexDirection="row" height={1} flexShrink={0} minWidth={0} gap={1}>
        <text id="rel-link-counts" height={1} flexShrink={1} fg={theme.muted}>{linkCounts()}</text>
        <text id="rel-direct" height={1} flexShrink={0} fg={panel()==="direct"?theme.accent:theme.reference} onMouseDown={()=>showPanel("direct")}>[Direct]</text>
        <text id="rel-further" height={1} flexShrink={0} fg={panel()==="further"?theme.accent:theme.reference} onMouseDown={()=>showPanel("further")}>[Further {model()?.further.length??0}]</text>
        <text id="rel-list" height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>{setListOpen(x=>!x);setDetail(false);}}>[List]</text>
      </box>
      <box flexDirection="row" height={1} flexShrink={0} minWidth={0}>
        <text id="rel-prev" width={7} height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>move(-1)}>[Prev]</text>
        <text id="rel-mapping" width={Math.max(0,graphWidth()-13)} height={1} flexShrink={1} fg={theme.accent} onMouseDown={()=>{if(!detail())toggleDetail();}}>
          {clipped(caption(),Math.max(0,graphWidth()-13))}
        </text>
        <text id="rel-next" width={6} height={1} flexShrink={0} fg={theme.reference} onMouseDown={()=>move(1)}>[Next]</text>
      </box>
    </Show>
    <Show when={mode()===3}>
      <box flexDirection="row" height={1} flexShrink={0} gap={1}>
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={chooseSource}>[a Start]</text>
        <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={props.returnToData}>[d Pause]</text>
        <text height={1} flexShrink={0} id="rel-source-return" fg={theme.reference} onMouseDown={()=>void returnSource()}>[s Source]</text>
        <text height={1} flexShrink={0} onMouseDown={()=>void recordBack()}>[b Back]</text>
        <Show when={record().busy}><text height={1} flexShrink={0} onMouseDown={()=>{trail.cancel();void props.explorer.cancel();}}>[Cancel]</text></Show>
        <Show when={recordPage()}>
          <text height={1} flexShrink={0} onMouseDown={()=>{setPicking(p=>!p);setRecordInspect(false);}}>[m FK]</text>
          <text height={1} flexShrink={0} id="rel-open-match" onMouseDown={()=>void openMatch()}>[o Match]</text>
        </Show>
      </box>
      <text height={1} flexShrink={0} fg={record().blocked?theme.accent:theme.muted}>{short(record().notice)}</text>
      <Show when={recordRecord()}>
        <text height={1} flexShrink={0} fg={theme.identity} onMouseDown={()=>{setPathCursor(record().trail.length);setPathOpen(x=>!x);}}>{short("[v Path] Source "+label(recordRecord()!.locator.table)+" {"+identityLabel(recordRecord()!.locator.identity,recordRecord()!.locator.values)+"} · "+record().trail.length+(record().trail.length===1?" hop":" hops"))}</text>
        <Show when={recordEntry()}>
          <text height={1} flexShrink={0} fg={theme.reference} onMouseDown={inspectRecordMapping}>{short("Via "+recordMapping()+" · [e Detail]")}</text>
        </Show>
      </Show>
      <Show when={pathOpen()} fallback={
      <Show when={recordInspect() && recordRow()} fallback={
        <Show when={!picking() && recordPage()} fallback={
          <Show when={recordRecord()}>
            <For each={cursorWindow(actions().length,recordAction(),actionRows())}>{i=>{
              const a=()=>actions()[i]!;
              return <text height={1} flexShrink={0} id={"rel-action-"+i} fg={recordAction()===i?theme.accent:theme.text}
                onMouseDown={()=>{setRecordAction(i);void follow(a());}}>{short((recordAction()===i?"› ":"  ")+
                (a().direction==="out"?"Parent in ":"Children in ")+label(a().target)+" · "+
                label(a().edge.mappings[0]?.from??"?")+" → "+label(a().edge.mappings[0]?.to??"?")+
                (a().edge.mappings.length>1?" +"+(a().edge.mappings.length-1)+" pairs":"")+" · #"+a().edge.fk.id)}</text>;
            }}</For>
            <Show when={actions().length>actionRows()}>
              <box flexDirection="row" height={1} gap={1}>
                <text onMouseDown={()=>moveRecordAction(-actionRows())}>[Prev FKs]</text>
                <text id="rel-actions-next" onMouseDown={()=>moveRecordAction(actionRows())}>[Next FKs]</text>
              </box>
            </Show>
            <Show when={!actions().length}><text height={1} flexShrink={0}>No eligible relationships for this source</text></Show>
          </Show>
        }>
          <text height={1} flexShrink={0} fg={theme.muted}>{short((record().blocked?"Previous result · ":"")+"Matches: "+
            (recordPage()!.rows.length?(recordPage()!.offset+1)+"–"+(recordPage()!.offset+recordPage()!.rows.length)+" shown":"0 observed")+
            (recordPage()!.hasMore?" · more available (total not counted)":" · last page")+
            (recordPage()!.truncated?" · response byte limit":""))}</text>
          <For each={cursorWindow(recordPage()!.rows.length,recordEntry()?.selected??0,Math.max(1,visibleRows()-3))}>{i=>{
            const p=()=>recordPage()!;
            return <text height={1} flexShrink={0} id={"rel-match-"+i} fg={i===recordEntry()?.selected?theme.accent:theme.text}
              onMouseDown={()=>{trail.select(i);setRecordInspect(true);setRecordFocus(0);}}>{short((i===recordEntry()?.selected?"› ":"  ")+
                (p().offset+i+1)+"  "+identityLabel(p().identityColumns,p().identities[i])+"  |  "+
                p().rows[i]?.slice(0,4).map(display).join(" · "))}</text>;
          }}</For>
          <box flexDirection="row" height={1} gap={1}>
            <text id="rel-first-page" height={1} flexShrink={0} onMouseDown={()=>void trail.page(0)}>[Home First]</text>
            <text height={1} flexShrink={0} onMouseDown={()=>void trail.page(-1)}>[p Prev]</text>
            <text height={1} flexShrink={0} onMouseDown={()=>void trail.page(1)}>[n Next]</text>
            <text height={1} flexShrink={0} onMouseDown={()=>void trail.columns(-1)}>[, Prev fields]</text>
            <text height={1} flexShrink={0} onMouseDown={()=>void trail.columns(1)}>[. Next fields]</text>
          </box>
        </Show>
      }>
        <text height={1} flexShrink={0} fg={theme.accent}>Record fields · Enter for full value in Data</text>
        <For each={cursorWindow(recordRow()!.length,recordFocus(),Math.max(1,visibleRows()-3))}>{i=>
          <text height={1} flexShrink={0} fg={i===recordFocus()?theme.accent:theme.text} onMouseDown={()=>setRecordFocus(i)}>
            {short(label(recordPage()!.columns[i]!)+" · "+recordRow()![i]!.kind+" · "+display(recordRow()![i]!))}
          </text>}</For>
      </Show>
      }>
        <For each={cursorWindow(record().trail.length+1,pathCursor(),Math.max(1,visibleRows()-1))}>{i=>{
          const step=()=>record().trail[i-1], next=()=>record().trail[i];
          return <text height={1} flexShrink={0} fg={i===pathCursor()?theme.accent:theme.text} onMouseDown={()=>void jumpPath(i)}>
            {short((i===pathCursor()?"› ":"  ")+i+". "+(step()?
              label(step()!.target)+" via "+label(step()!.child)+" #"+step()!.id+(step()!.forward?" out":" in"):
              label(recordRecord()?.locator.table??""))+
              (next()?" {"+identityLabel(next()!.source.identity,next()!.source.values)+"}":
                i===record().trail.length?" · current":""))}
          </text>;
        }}</For>
      </Show>
    </Show>
    </Show>

  </box>;
}
