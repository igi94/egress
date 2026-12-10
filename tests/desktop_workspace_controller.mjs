// DOM-free interaction test using the real workspace controller and a minimal DOM double.
import assert from "node:assert/strict";
import {createDesktopWorkspace} from "../web/desktop-workspace.js";
export function exerciseWorkspace(create, assert) {
  function element(view){
    const attrs=new Map(), listeners=new Map(),span={textContent:""};
    return {dataset:view?{view}:{},style:{setProperty(k,v){this[k]=v;}},classList:{add(){},remove(){}},inert:false,
      setAttribute(k,v){attrs.set(k,v);},getAttribute(k){return attrs.get(k);},
      addEventListener(type,fn){listeners.set(type,fn);},fire(type,e){listeners.get(type)?.(e);},setPointerCapture(){},
      querySelector(){return span;}};
  }
  let width=1920,resize;
  const tabs=["map","graph","impact","assistant"].map(element);
  const nav=element();
  const viewSwitch=element();viewSwitch.children=tabs.slice(0,2);
  const order=[viewSwitch,...tabs.slice(2)];
  const buttons=()=>order.flatMap(x=>x===viewSwitch?viewSwitch.children:[x]);
  Object.defineProperty(nav,"firstElementChild",{get:()=>order[0]});
  nav.querySelector=s=>tabs.find(b=>s.includes('"'+b.dataset.view+'"'));
  nav.insertBefore=(a,b)=>{order.splice(order.indexOf(a),1);order.splice(order.indexOf(b),0,a);};
  const main=element();main.dataset.view="map";Object.defineProperty(main,"clientWidth",{get:()=>width});
  const dom=new Map([["#mobileNav",nav],["#centralViewSwitch",viewSwitch],["main",main]]);
  for(const s of ["#stage","#graphView","#impactSidebar","#aiCard","#resize-impact","#resize-assistant","#expand-impact","#expand-assistant"])dom.set(s,element());
  const doc={body:{dataset:{}},querySelector:s=>dom.get(s),querySelectorAll:()=>buttons()};
  const win={matchMedia:()=>({get matches(){return width>=901;}}),get innerWidth(){return width;},addEventListener:(type,fn)=>{if(type==="resize")resize=fn;}};
  const storage=new Map(),ls={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
  const original=[globalThis.document,globalThis.window,globalThis.localStorage];
  globalThis.document=doc;globalThis.window=win;globalThis.localStorage=ls;
  try {
    let events=[];
    const w=create(main,(mode,target)=>events.push({mode,target}));
    w.show("map");assert.equal(main.dataset.central,"map");
    assert.deepEqual(buttons().map(x=>x.dataset.view),["impact","map","graph","assistant"]);
    assert.equal(w.shown("impact"),true);assert.equal(w.shown("assistant"),true);
    w.show("impact");w.show("assistant");assert.equal(w.shown("impact"),true);assert.equal(w.shown("assistant"),true);
    w.show("graph");assert.equal(w.central(),"graph");assert.equal(tabs[0].getAttribute("aria-pressed"),"false");assert.equal(tabs[1].getAttribute("aria-pressed"),"true");assert.equal(w.shown("impact"),true);assert.equal(w.shown("assistant"),true);
    w.expand("impact");assert.equal(w.expanded(),"impact");assert.ok(dom.get("#stage").inert);assert.ok(dom.get("#aiCard").inert);assert.equal(w.shown("assistant"),false);
    w.expand("impact");assert.equal(w.expanded(),"");assert.ok(!dom.get("#aiCard").inert);
    const old=parseInt(main.style["--workspace-left"]);
    dom.get("#resize-impact").fire("keydown",{key:"ArrowRight",preventDefault(){}});assert.equal(parseInt(main.style["--workspace-left"]),old+16);
    const right=parseInt(main.style["--workspace-right"]),grip=dom.get("#resize-assistant");
    grip.fire("pointerdown",{button:0,pointerId:1,clientX:1500,preventDefault(){}});grip.fire("pointermove",{pointerId:1,clientX:1440});grip.fire("pointerup",{pointerId:1});assert.equal(parseInt(main.style["--workspace-right"]),right+60);
    assert.ok([...storage.values()].every(s=>Object.keys(JSON.parse(s)).every(k=>["impact","assistant","left","right","last"].includes(k))));
    width=1280;resize();assert.equal(w.shown("impact"),false);assert.equal(w.shown("assistant"),true);
    width=1920;resize();assert.equal(w.shown("impact"),true);assert.equal(w.shown("assistant"),true);
    width=390;resize();assert.equal(main.dataset.desktop,undefined);assert.deepEqual(buttons().map(x=>x.dataset.view),["map","graph","impact","assistant"]);assert.equal(events.at(-1).mode,"mobile");
    // Open a panel on mobile that had been closed in the desktop layout.
    main.dataset.view="assistant";
    width=1920;resize();assert.deepEqual(events.at(-1),{mode:"desktop",target:"assistant"});
    w.show(events.at(-1).target);assert.equal(w.shown("assistant"),true);
    w.close("impact");assert.equal(w.shown("impact"),false);assert.equal(w.shown("assistant"),true);
    w.close("assistant");assert.equal(main.dataset.view,"graph");assert.equal(w.shown("assistant"),false);
    const saved=JSON.parse([...storage.values()][0]);assert.equal(saved.impact,false);assert.equal(saved.assistant,false);assert.equal(saved.left,old+16);assert.equal(saved.right,right+60);
    const restored=create(main,()=>{});restored.show("map");assert.equal(restored.shown("impact"),false);assert.equal(restored.shown("assistant"),false);restored.show("impact");assert.equal(parseInt(main.style["--workspace-left"]),saved.left);
    storage.clear();storage.set("egress.desktop.layout.v1",JSON.stringify({impact:false,assistant:false,left:420,right:460,last:"assistant"}));
    const migrated=create(main,()=>{});migrated.show("map");assert.equal(migrated.shown("impact"),true);assert.equal(migrated.shown("assistant"),true);assert.equal(parseInt(main.style["--workspace-left"]),420);assert.equal(parseInt(main.style["--workspace-right"]),460);
    migrated.close("impact");const afterMigration=create(main,()=>{});afterMigration.show("map");assert.equal(afterMigration.shown("impact"),false);assert.equal(afterMigration.shown("assistant"),true);
    return 40;
  }finally{[globalThis.document,globalThis.window,globalThis.localStorage]=original;}
}
exerciseWorkspace(createDesktopWorkspace,assert);
console.log("Desktop workspace controller: PASS");
