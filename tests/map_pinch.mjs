import assert from "node:assert/strict";
import {installMapPinch,pinchCamera} from "../web/map-pinch.js";
export function exerciseMapPinch(install,transform,assert){
  const handlers=new Map(),canvas={getBoundingClientRect:()=>({left:10,top:20,width:300,height:400})},stage={addEventListener:(type,fn,opts)=>{if(type!=="pointerdown")assert.equal(opts.passive,false);handlers.set(type,fn);}};
  const control={},overlay={};
  let view={s:1,ox:0,oy:0},cancelled=0,updates=0;
  const clamp=s=>Math.max(.5,Math.min(4,s));
  const controller=install({stage,canvas,isSurface:t=>t===canvas||t===overlay,ready:()=>true,getView:()=>view,clampScale:clamp,applyView:v=>{view=v;updates++;},cancelPointers:()=>{cancelled++;}});
  const t=(identifier,x,y,target=canvas)=>({identifier,clientX:x,clientY:y,target});
  function fire(type,touches=[],extra={}){const e={target:canvas,touches,cancelable:true,preventDefault(){this.prevented=true;},...extra};handlers.get(type)(e);return !!e.prevented;}
  assert.equal(fire("touchstart",[t(1,110,220)]),false);assert.equal(controller.active(),false);
  assert.equal(fire("touchstart",[t(1,110,220),t(2,210,220)]),true);assert.equal(controller.active(),true);assert.equal(cancelled,1);
  // Safari may emit GestureEvent as well as TouchEvent; it must not double zoom.
  assert.equal(fire("gesturestart",[],{scale:1}),true);
  assert.equal(fire("gesturechange",[],{scale:2}),true);assert.equal(updates,0);
  assert.equal(fire("touchmove",[t(1,60,220),t(2,260,220)]),true);assert.equal(view.s,2);assert.equal(view.ox,-150);assert.equal(view.oy,-200);
  assert.equal(fire("touchmove",[t(1,135,220),t(2,185,220)]),true);assert.equal(view.s,.5);
  assert.equal(fire("touchend",[t(1,135,220)]),true);assert.equal(controller.active(),true);
  assert.equal(fire("touchend",[]),true);assert.equal(controller.active(),false);
  fire("gestureend");
  assert.equal(fire("gesturestart",[],{clientX:160,clientY:220,scale:1}),true);
  fire("gesturechange",[],{scale:2});assert.equal(view.s,1);
  fire("gestureend");assert.equal(controller.active(),false);
  assert.equal(fire("gesturestart",[],{target:control,scale:1}),false);
  assert.equal(fire("touchstart",[t(1,100,200,control),t(2,200,200,control)],{target:control}),false);
  fire("touchstart",[t(1,100,200),t(2,200,200)]);fire("touchcancel");assert.equal(controller.active(),false);
  view={s:1,ox:0,oy:0};
  fire("touchstart",[t(1,100,200),t(2,200,200)]);fire("gesturestart",[],{scale:1});
  fire("touchmove",[t(1,75,200),t(2,225,200)]);fire("gesturechange",[],{scale:1.5});assert.equal(view.s,1.5);
  fire("touchcancel");assert.equal(controller.active(),true);fire("gesturechange",[],{scale:2});assert.equal(view.s,2);
  fire("gestureend");assert.equal(controller.active(),false);
  view={s:1,ox:0,oy:0};
  fire("touchstart",[t(1,100,200,overlay),t(2,200,200)]);fire("touchmove",[t(1,50,200,overlay),t(2,250,200)]);assert.equal(view.s,2);
  fire("touchend",[]);assert.equal(fire("click",[],{target:overlay,detail:1}),true);assert.equal(fire("click",[],{target:overlay,detail:0}),false);
  fire("touchstart",[t(3,100,200,overlay)]);assert.equal(fire("click",[],{target:overlay,detail:1}),false);
  assert.deepEqual(transform({s:1,ox:0,oy:0,x:100,y:100,d:100},{x:120,y:140,d:200},clamp),{s:2,ox:-80,oy:-60});
}
exerciseMapPinch(installMapPinch,pinchCamera,assert);
console.log("Map pinch: touch + Safari fallback, camera anchor, no duplicate zoom, no control interception PASS");
