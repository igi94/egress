import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import * as SH from "../web/secondary-hazards.js";
const fixture="\nfunction element(){return {hidden:false,value:\"\",textContent:\"\",children:[],dataset:{},style:{},getBoundingClientRect(){return {top:360}},append(...e){this.children.push(...e)},replaceChildren(){this.children=[]},classList:{toggle(){}},setAttribute(){}}}\nconst els=new Map(),$=s=>{if(!els.has(s))els.set(s,element());return els.get(s);};\nconst document={createElement:()=>element(),querySelectorAll:()=>[]};\nconst isAreaHazard=t=>[\"fire\",\"flood\",\"zone\"].includes(t),HINTS={};\nlet tool=null,penDraft=null,curveEdit=null,areaShape=\"circle\",hazards=[{id:\"f\",kind:\"fire\",label:\"Fire 1\",lat:100,lon:100,r:450,eventKey:\"event-f\"},{id:\"w\",kind:\"flood\",label:\"Flood 1\",lat:100,lon:100,r:450,eventKey:\"event-w\"}];\nlet writes=[],next=0,hintTimeout;\nconst cv={getBoundingClientRect:()=>({top:0})},view={s:1,ox:0,oy:0},W=400,H=600;\nfunction toXY(lat,lon){return [lon,lat];} function toWorld(x,y){return [x,y];} function toScreen(p){return p;} function keepStudyInView(){} function curveCentre(){return [0,0];}\nfunction clearTimeout(){} function setMapHint(){} function draw(){} function redraw(){} function syncPenControls(){syncHazardEditor();} function markCustomScenario(){}\nfunction addHazard(kind,i,r,ks){const id=\"h\"+(++next);writes.push({kind,i,r,ks});hazards.push({id,kind,r,label:kind});return id;}\nfunction addFloodDamage(parent,type,data){const id=\"h\"+(++next);writes.push({parent,type,data});hazards.push({id,kind:\"zone\",r:data.radius,label:\"Damage\",secondary:{parent:hazards.find(p=>p.id===parent).eventKey,parentLabel:\"Flood 1\",type}});return id;}\nfunction setSmoke(parent,params){writes.push({parent,params});}\nfunction removeHazard(id){hazards=hazards.filter(h=>h.id!==id);}\n";

export function exerciseEditor(src,SH,assert){
  const block=src.slice(src.indexOf("let selectedHazardId = null, previewRadius"),src.indexOf("function drawHazardMarkers()"));
  const tools=src.slice(src.indexOf("function selectTool(t) {"),src.indexOf("function setEditing(editing) {"));
  const e=new Function("SH",fixture+"\n"+block+"\n"+tools+"\nreturn {els,$,writes,selectTool,selectHazard,showPlacement,applyPlacement,openSecondaryDialog,saveSecondaryDialog,closeSecondaryPanel,startFloodDamage,aimSmoke,rotateSmoke,returnToDamageSource,editorState,syncHazardEditor,get hazards(){return hazards;}};")(SH);
  const el=id=>e.$("#"+id);el("radius").value="450";el("secondaryDamageRadius").value="450";
  e.selectTool(null);assert.equal(e.editorState(),"choose");assert.equal(el("hazardChooser").hidden,false);assert.equal(el("hazardEditorHint").textContent,"Tap an obstacle on the map to edit it.");assert.equal(e.els.has("#hazardList"),false);
  e.selectTool("fire");assert.equal(e.editorState(),"place");assert.equal(el("hazardChooser").hidden,true);
  e.showPlacement(3);assert.equal(el("placementConfirm").hidden,false);assert.equal(e.writes.length,0);
  e.showPlacement(5);el("cancelPlacement").onclick();assert.equal(e.writes.length,0);assert.equal(el("placementConfirm").hidden,true);
  e.showPlacement(7);e.applyPlacement();assert.equal(e.writes.length,1);assert.equal(e.writes[0].i,7);assert.equal(e.editorState(),"selected");
  e.selectTool(null);e.selectHazard(e.hazards.find(h=>h.id==="f"));e.openSecondaryDialog();assert.equal(e.editorState(),"secondary");assert.equal(el("secondaryDialog").hidden,false);
  el("secondaryDistance").value="3000";el("secondaryWidth").value="900";el("secondaryIntensity").value="1";el("secondaryDistance").oninput();assert.equal(el("secondaryDistanceValue").textContent,"3,000 m");assert.equal(e.writes.length,1);
  e.closeSecondaryPanel();assert.equal(e.editorState(),"selected");assert.equal(e.writes.length,1);
  e.hazards.push({id:"smoke",kind:"smoke",secondary:{parent:"event-f",type:"smoke",params:{direction:300,distance:2500,width:1400,intensity:.5}}});
  e.openSecondaryDialog();assert.equal(el("secondaryDirection").value,"300","arbitrary preset direction is preserved");
  e.rotateSmoke(45);assert.equal(el("secondaryDirection").value,"345");
  e.aimSmoke(3100,100);assert.equal(el("secondaryDirection").value,"90");assert.equal(el("secondaryDistance").value,"3000");assert.equal(e.writes.length,1,"map aim is a draft");
  e.saveSecondaryDialog();assert.equal(e.writes.length,2);assert.equal(e.writes[1].params.distance,3000);assert.equal(e.writes[1].params.direction,90);assert.equal(e.editorState(),"selected");
  e.selectTool(null);e.selectHazard(e.hazards.find(h=>h.id==="w"));e.openSecondaryDialog();e.startFloodDamage("bridge_damage");
  assert.equal(e.editorState(),"damage");assert.equal(el("shapeControl").hidden,true);assert.equal(el("damageApply").disabled,true);
  e.returnToDamageSource();assert.equal(e.editorState(),"secondary");assert.equal(e.writes.length,2);
  e.startFloodDamage("debris");assert.equal(el("shapeControl").hidden,false);assert.equal(el("secondaryDamageRadiusLabel").hidden,false);
  el("secondaryDamageRadius").value="600";el("secondaryDamageRadius").oninput();assert.equal(e.editorState(),"damage");assert.equal(e.writes.length,2);
  e.showPlacement(8);assert.equal(el("damageApply").disabled,false);assert.equal(el("placementConfirm").hidden,true);el("damageApply").onclick();
  assert.equal(e.writes.length,3);assert.equal(e.writes[2].data.radius,600);assert.equal(e.editorState(),"selected");assert.equal(el("secondaryParent").hidden,false);
  e.selectTool(null);assert.equal(el("hazardChooser").hidden,false);
}
const src=await readFile(new URL("../web/app.js",import.meta.url),"utf8");exerciseEditor(src,SH,assert);console.log("Hazard editor controller PASS");
