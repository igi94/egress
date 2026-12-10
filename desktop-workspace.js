// Desktop layout only. Never persist scenario data, credentials or conversations here.
const KEY = "egress.desktop.layout.v2";
const LEGACY_KEY = "egress.desktop.layout.v1";
export const DESKTOP_MIN = 901, DUAL_MIN = 1440, CENTER_MIN = 480;
const panels = ["impact", "assistant"];
const clamp = (n,lo,hi) => Math.min(hi,Math.max(lo,n));
export function normalizeLayout(value={}) {
  const num = (v, fallback) => Number.isFinite(v) ? clamp(Math.round(v),300,620) : fallback;
  return {impact: value?.impact!==false, assistant: value?.assistant!==false,
    left: num(value?.left,360), right: num(value?.right,400),
    last: value?.last==="assistant"?"assistant":"impact"};
}
export function fitWorkspace(value, width) {
  const v=normalizeLayout(value);
  let impact=v.impact, assistant=v.assistant;
  if(width<DUAL_MIN&&impact&&assistant){impact=v.last==="impact";assistant=!impact;}
  const available=Math.max(0,Math.floor(width)-CENTER_MIN-(impact?6:0)-(assistant?6:0));
  let left=impact?Math.min(v.left,available):0, right=assistant?Math.min(v.right,available):0;
  if(impact&&assistant&&left+right>available){
    // Share space proportionally, preserving both minimum widths.
    left=clamp(Math.round(available*left/(left+right)),300,available-300);
    right=available-left;
  }
  return {impact,assistant,left,right};
}
export function createDesktopWorkspace(main, onViewport) {
  if(!document.body||!window.matchMedia)return null; // Node DOM harness
  const media=window.matchMedia("(min-width: "+DESKTOP_MIN+"px)");
  const $=s=>document.querySelector(s);
  let stored;try{
    const current=localStorage.getItem(KEY);
    if(current)stored=JSON.parse(current);
    else {const legacy=JSON.parse(localStorage.getItem(LEGACY_KEY)||"{}");stored={left:legacy?.left,right:legacy?.right};}
  }catch{}
  let state=normalizeLayout(stored), central="map", expanded="", effective=fitWorkspace(state,window.innerWidth);
  let previous=media.matches, ready=false;
  const persist=()=>{try{localStorage.setItem(KEY,JSON.stringify(state));}catch{}};
  const enabled=()=>media.matches;
  const active=()=>enabled()&&main.dataset.view!=="scenario"&&!document.body.dataset.library;
  const shown=side=>active()&&effective[side]&&(!expanded||expanded===side);
  function paint() {
    effective=fitWorkspace(state,main.clientWidth||window.innerWidth);
    const nav=$("#mobileNav"),impactTab=nav.querySelector('[data-view="impact"]'),viewSwitch=$("#centralViewSwitch"),assistantTab=nav.querySelector('[data-view="assistant"]');
    // Visual order and keyboard order agree on both layouts. Do not move focused elements on every resize.
    if(enabled()&&nav.firstElementChild!==impactTab)nav.insertBefore(impactTab,viewSwitch);
    if(!enabled()&&nav.firstElementChild===impactTab)nav.insertBefore(impactTab,assistantTab);
    if(expanded&&!effective[expanded])expanded="";
    if(enabled()&&panels.includes(main.dataset.view)&&!effective[main.dataset.view])main.dataset.view=central;
    if(!enabled()){
      delete main.dataset.desktop;delete main.dataset.central;delete main.dataset.impactOpen;delete main.dataset.assistantOpen;delete main.dataset.expanded;
      for(const s of ["#stage","#graphView","#impactSidebar","#aiCard"]){const el=$(s);if(el)el.inert=false;}
      return;
    }
    main.dataset.desktop="true";main.dataset.central=central;
    main.dataset.impactOpen=String(effective.impact);main.dataset.assistantOpen=String(effective.assistant);
    main.dataset.expanded=expanded;
    main.style.setProperty("--workspace-left",effective.left+"px");
    main.style.setProperty("--workspace-right",effective.right+"px");
    for(const [side,width] of [["impact",effective.left],["assistant",effective.right]]){
      const grip=$("#resize-"+side);
      grip.setAttribute("aria-valuenow",String(width));
      grip.setAttribute("aria-valuemax",String(Math.max(300,Math.min(620,(main.clientWidth||window.innerWidth)-CENTER_MIN-12-(side==="impact"?effective.right:effective.left)))));
      const control=$("#expand-"+side);
      control.setAttribute("aria-pressed",String(expanded===side));
      control.setAttribute("aria-label",expanded===side?"Restore "+side+" panel":"Expand "+side+" panel");
      control.title=control.getAttribute("aria-label");
      control.querySelector("span").textContent=expanded===side?"Restore":"Expand";
    }
    for(const b of document.querySelectorAll("#mobileNav button")){
      const v=b.dataset.view;
      b.setAttribute("aria-pressed",String(main.dataset.view!=="scenario"&&(panels.includes(v)?effective[v]:v===central)));
    }
    $("#stage").inert=!!expanded;$("#graphView").inert=!!expanded;
    $("#impactSidebar").inert=!!expanded&&expanded!=="impact";
    $("#aiCard").inert=!!expanded&&expanded!=="assistant";
    $("#resize-impact").inert=!!expanded;$("#resize-assistant").inert=!!expanded;
  }
  function show(view) {
    if(panels.includes(view)){
      state[view]=true;state.last=view;
      if(window.innerWidth<DUAL_MIN)state[view==="impact"?"assistant":"impact"]=false;
      if(expanded&&expanded!==view)expanded="";
    }else if(view==="map"||view==="graph"){central=view;expanded="";}
    main.dataset.view=view;paint();persist();
  }
  function close(side){
    state[side]=false;if(window.innerWidth<DUAL_MIN)state[side==="impact"?"assistant":"impact"]=false;if(expanded===side)expanded="";
    if(main.dataset.view===side)main.dataset.view=central;
    paint();persist();
  }
  function expand(side){
    if(!effective[side])return;
    expanded=expanded===side?"":side;
    main.dataset.view=expanded?side:central;paint();
  }
  function setWidth(side,width){
    const key=side==="impact"?"left":"right",other=side==="impact"?effective.right:effective.left;
    state[key]=clamp(Math.round(width),300,Math.max(300,Math.min(620,(main.clientWidth||window.innerWidth)-CENTER_MIN-12-other)));
    paint();
  }
  for(const side of panels){
    const grip=$("#resize-"+side);
    let drag=null;
    grip.addEventListener("pointerdown",e=>{
      if(e.button!==0||expanded)return;e.preventDefault();
      drag={id:e.pointerId,x:e.clientX,width:side==="impact"?effective.left:effective.right};
      grip.setPointerCapture(e.pointerId);main.classList.add("workspace-resizing");
    });
    grip.addEventListener("pointermove",e=>{
      if(drag?.id!==e.pointerId)return;setWidth(side,drag.width+(e.clientX-drag.x)*(side==="impact"?1:-1));
    });
    const finish=e=>{if(drag?.id!==e.pointerId)return;drag=null;main.classList.remove("workspace-resizing");persist();};
    for(const type of ["pointerup","pointercancel","lostpointercapture"])grip.addEventListener(type,finish);
    grip.addEventListener("keydown",e=>{
      if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;e.preventDefault();
      const delta=(e.key==="ArrowRight"?1:-1)*(side==="impact"?1:-1)*(e.shiftKey?48:16);
      setWidth(side,e.key==="Home"?300:e.key==="End"?620:(side==="impact"?effective.left:effective.right)+delta);persist();
    });
  }
  function viewport(){
    if(!ready)return;
    const was=previous;previous=enabled();
    if(was&&!previous){
      if(panels.includes(main.dataset.view)&&!effective[main.dataset.view])main.dataset.view=central;
      expanded="";paint();onViewport?.("mobile");
    }else if(!was&&previous){
      const target=main.dataset.view;paint();onViewport?.("desktop",target);
    }else if(previous){paint();onViewport?.("resize");}
  }
  window.addEventListener("resize",viewport);
  // WebKit can report a stale media.matches inside the resize event; the media query's own change event catches the crossing.
  media.addEventListener?.("change",viewport);
  ready=true;
  return {enabled,active,shown,central:()=>central,expanded:()=>expanded,paint,show,close,expand,
    setCentral:v=>{if(v==="map"||v==="graph")central=v;}};
}
