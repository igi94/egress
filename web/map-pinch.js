// A two-finger gesture must change the map camera, not the document viewport.
// TouchEvent is authoritative on touch devices; Safari GestureEvent is a fallback.
// Pointer events still handle normal taps, drags and mouse interaction.
export function pinchCamera(base, current, clampScale){
  const s=clampScale(base.s*current.d/Math.max(1,base.d)),f=s/base.s;
  return {s,ox:current.x-(base.x-base.ox)*f,oy:current.y-(base.y-base.oy)*f};
}
export function installMapPinch({stage,gestureTarget=stage,touchTarget=stage,canvas,isSurface,ready,getView,clampScale,applyView,cancelPointers}){
  let touch=null,native=null,suppressClick=false;
  const local=(x,y)=>{const rect=canvas.getBoundingClientRect();return {x:x-rect.left,y:y-rect.top};};
  const touches=e=>Array.from(e.touches??[]).filter(t=>isSurface(t.target??e.target));
  const pair=(a,b)=>{
    const p=local(a.clientX,a.clientY),q=local(b.clientX,b.clientY);
    return {d:Math.max(1,Math.hypot(p.x-q.x,p.y-q.y)),x:(p.x+q.x)/2,y:(p.y+q.y)/2};
  };
  const stop=e=>{if(e.cancelable)e.preventDefault();};
  function beginTouch(list){
    suppressClick=true;cancelPointers();
    touch={ids:[list[0].identifier,list[1].identifier],base:{...getView(),...pair(list[0],list[1])}};
  }
  function handleTouch(e,move){
    if(!ready()){touch=null;native=null;return;}
    const list=touches(e);
    if(!touch&&list.length<2)return;
    if(!touch)beginTouch(list);
    // Keep ownership until all map fingers are lifted. Never convert the
    // remaining finger into a position/obstacle tap after a pinch.
    stop(e);
    if(list.length<2){touch.base=null;if(!list.length){touch=null;native=null;}return;}
    const a=list.find(t=>t.identifier===touch.ids[0]),b=list.find(t=>t.identifier===touch.ids[1]);
    if(!a||!b||!touch.base){beginTouch(list);return;}
    if(move)applyView(pinchCamera(touch.base,pair(a,b),clampScale));
  }
  const opts={capture:true,passive:false};
  touchTarget.addEventListener("touchstart",e=>{
    // A genuinely new single-finger interaction can activate controls again.
    if(!touch&&!native&&(e.touches?.length??0)===1)suppressClick=false;
    handleTouch(e,false);
  },opts);
  touchTarget.addEventListener("touchmove",e=>handleTouch(e,true),opts);
  touchTarget.addEventListener("touchend",e=>handleTouch(e,false),opts);
  touchTarget.addEventListener("touchcancel",e=>{
    if(!touch)return;
    stop(e);touch=null;cancelPointers();
    // Safari can cancel TouchEvents after announcing a native gesture.
    // Rebase the already-owned gesture on the current camera to continue smoothly.
    if(native)native={...native,...getView(),d:native.lastScale};
  },opts);
  // Safari also reports relative scale in GestureEvent. Use it only when the
  // two-touch path is not active, otherwise both event streams double zoom.
  gestureTarget.addEventListener("gesturestart",e=>{
    if(!ready()||(!touch&&!isSurface(e.target)&&!(Number.isFinite(e.clientX)&&Number.isFinite(e.clientY)&&isSurface(gestureTarget.elementFromPoint?.(e.clientX,e.clientY)))))return;
    stop(e);if(!touch)cancelPointers();suppressClick=true;
    const rect=canvas.getBoundingClientRect();
    const p=Number.isFinite(e.clientX)&&Number.isFinite(e.clientY)?local(e.clientX,e.clientY):{x:rect.width/2,y:rect.height/2};
    const scale=Math.max(.001,Number(e.scale)||1);
    native={...getView(),...p,d:scale,lastScale:scale};
  },opts);
  gestureTarget.addEventListener("gesturechange",e=>{
    if(!touch&&!native)return;
    stop(e);if(!native||!ready()||!Number.isFinite(e.scale)||e.scale<=0)return;
    native.lastScale=e.scale;if(touch)return;
    // Use the initial midpoint for Safari's trackpad/native gesture.
    const relative=e.scale/native.d;
    applyView(pinchCamera({...native,d:1},{x:native.x,y:native.y,d:relative},clampScale));
  },opts);
  gestureTarget.addEventListener("gestureend",e=>{if(touch||native)stop(e);native=null;},opts);
  // Capture before button handlers: a pinch starting on a route label, zoom
  // button or obstacle control must never become an accidental click. Keyboard
  // activation and the next fresh pointer/touch interaction remain available.
  stage.addEventListener("pointerdown",e=>{if(!touch&&!native&&e.pointerType!=="touch")suppressClick=false;},{capture:true});
  stage.addEventListener("click",e=>{if((touch||native||suppressClick)&&e.detail!==0){stop(e);e.stopImmediatePropagation?.();}},{capture:true,passive:false});
  return {active:()=>!!touch||!!native,reset:()=>{touch=null;native=null;suppressClick=false;}};
}
