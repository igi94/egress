const $ = (selector) => document.querySelector(selector);
const read = async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
};

const main = $("main");
const context = $("#scenarioContext");
const share = $("#openShare");
const trigger = $("#openScenarios");
const title = $("#libraryTitle");
const places = $("#territories");
const presets = $("#scenarios");
// Pointers for first-time visitors (judges): both scenarios contain two or more active obstacles, so Impact can compare restorations and combined effects.
const FIRST_SCENARIO = { "monterosso/flood-2011": "Suggested first scenario", "paradise/camp-fire": "Suggested first scenario", "villasimius/punta-molentis": "Suggested first scenario" };
const back = $("#libraryBack");
const status = $("#libraryStatus");
const retry = $("#retryLoad");
const country = { IT: "Italy", US: "USA" };
const territoryThemes={paradise:"Wildfire & road access",villasimius:"Coastal access & wildfire",monterosso:"Floods & landslides"};
const scenarioLists = new Map();
let active, dataset, returnView = "map", selected, renderVersion = 0, switching=false;
const sessionPrefix="egress:simulation:v1:";
const conversationPrefix="egress:conversation:v1:";
const newSession=()=>globalThis.crypto?.randomUUID?.()??Date.now().toString(36)+Math.random().toString(36).slice(2);
let sessionId=history.state?.egressSession??null;
const currentAddress=()=>location.pathname+location.search+location.hash;
function readSession(){
  if(!sessionId)return null;
  try {
    const record=JSON.parse(sessionStorage.getItem(sessionPrefix+sessionId)??"null");
    if(!(record?.address===currentAddress()&&typeof record.setup==="string"&&record.setup.length<=200000))return null;
    try{record.conversations=JSON.parse(sessionStorage.getItem(conversationPrefix+sessionId)??"null");}catch{}
    return record;
  }catch{return null;}
}
function persistSession(){
  if(!active||!sessionId||switching)return;
  try{
    sessionStorage.setItem(sessionPrefix+sessionId,JSON.stringify({address:currentAddress(),setup:active.snapshot(),metadata:active.sessionMetadata(),baseline:active.baseline(),dirty:active.dirty(),view:document.body.dataset.library?returnView:main.dataset.view,central:active.central(),mapSession:active.mapSession()}));
  }catch{/* Storage may be disabled or full: the URL and in-memory simulation remain usable. */}
  try{sessionStorage.setItem(conversationPrefix+sessionId,JSON.stringify(active.conversation()));}catch{/* Chat storage must never prevent saving the scenario. */}
}
window.addEventListener("egress:state",persistSession);
window.addEventListener("pagehide",persistSession);
const savedView=readSession()?.view;
if(["map","graph","impact","assistant"].includes(savedView))returnView=savedView;
const catalog = read("./data/catalog.json");
catalog.catch(() => {}); // Direct links have their own load error state.

function mapCard(image, heading, subtitle, current, extension="webp") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "library-card";
  const picture = document.createElement("img");
  picture.alt = "";
  picture.loading = "lazy";
  picture.decoding = "async";
  picture.width = 800;
  picture.height = 450;
  picture.src = `./previews/${image}.${extension}`;
  picture.addEventListener("error", () => { picture.hidden = true; });
  const caption = document.createElement("span");
  caption.className = "library-caption";
  const label = document.createElement("strong");
  label.textContent = heading;
  const meta = document.createElement("span");
  meta.textContent = subtitle;
  const arrow = document.createElement("span");
  arrow.setAttribute("aria-hidden", "true");
  arrow.className = "library-arrow";
  arrow.textContent = "›";
  caption.append(label, meta, arrow);
  button.append(picture, caption);
  if (current) button.setAttribute("aria-current", "true");
  return button;
}

function libraryState(level, replace = false, direct = false) {
  history[replace ? "replaceState" : "pushState"]({ ...(sessionId?{egressSession:sessionId}:{}), egressLibrary: level, ...(direct?{egressLibraryDirect:true}:{}) }, "");
  renderLibrary(level);
}

async function renderLibrary(level) {
  const version = ++renderVersion;
  selected = level || null;
  main.dataset.view = "scenario";
  document.body.dataset.library = "true";
  document.body.dataset.libraryLevel = level ? "presets" : "home";
  $("#libraryHero").hidden = !!level;
  $("#previewOverlayCredit").hidden = !level;
  share.hidden = true;
  trigger.setAttribute("aria-pressed", "true");
  back.hidden = !level && !active;
  back.textContent = level ? "‹ Territories" : "‹ Simulation";
  back.setAttribute("aria-label",level?"Back to territories":"Back to simulation");
  places.hidden = !!level;
  presets.hidden = !level;
  title.textContent = level ? "Choose a scenario" : "Explore a territory";
  $("#libraryRegion").hidden = !level;
  const credits = $("#libraryCredits");
  credits.hidden = level !== "villasimius";
  if (!credits.hidden) {
    credits.innerHTML = 'Punta Molentis overlay adapted from Regione Autonoma della Sardegna – CFVA (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>).';
  }
  status.textContent = "";
  retry.hidden = true;
  try {
    const { territories } = await catalog;
    if (version !== renderVersion) return;
    if (!level) {
      places.replaceChildren(...territories.map((entry) => {
        const card = mapCard(`${entry.id}-blank`, entry.label,
          `${entry.region}, ${country[entry.country] ?? entry.country}`, dataset === entry.id);
        card.dataset.territory = entry.id;
        const theme=territoryThemes[entry.id];
        if(theme){const note=document.createElement("span");note.className="library-theme";note.textContent=theme;card.querySelector(".library-caption").append(note);}
        card.onclick = () => libraryState(entry.id);
        return card;
      }));
      title.focus({ preventScroll: true });
      return;
    }
    const entry = territories.find(({ id }) => id === level);
    if (!entry) return libraryState("", true);
    title.textContent = entry.label;
    $("#libraryRegion").textContent = entry.region + ", " + (country[entry.country] ?? entry.country);
    title.focus({ preventScroll: true });
    presets.replaceChildren();
    status.textContent = "Loading scenarios…";
    if (!scenarioLists.has(level)) {
      scenarioLists.set(level, read("./data/" + entry.manifest).then(({ files }) =>
        read("./data/" + entry.manifest.replace(/[^/]+$/, "") + files.scenarios)));
    }
    const scenarios = await scenarioLists.get(level);
    if (version !== renderVersion) return;
    status.textContent = "";
    presets.replaceChildren(...scenarios.map((scenario) => {
      const blank = scenario.type === "blank";
      const historical = scenario.type === "historically-inspired";
      const year = historical && scenario.referenceDate?.match(/^\d{4}/)?.[0];
      const subtitle = blank ? "Create your own scenario" :
        historical ? `Historically inspired${year && !scenario.title.includes(year) ? " · " + year : ""}` : "Hypothetical"
      const hint = FIRST_SCENARIO[`${level}/${scenario.id}`];
      const card = mapCard(`${level}-${scenario.id}`, scenario.title, hint ? subtitle + " · " + hint : subtitle,
        dataset === level && active?.scenario() === scenario.id, blank ? "webp" : "svg");
      card.dataset.id = scenario.id;
      card.onclick = () => launch(entry, scenario);
      return card;
    }));
  } catch {
    if (version !== renderVersion) return;
    scenarioLists.delete(level);
    status.textContent = "The scenario library could not load.";
    retry.hidden = false;
    retry.onclick = () => level ? renderLibrary(level) : location.reload();
  }
}

function launch(entry, scenario) {
  if (active?.dirty() && !window.confirm("Replace your current position and obstacles?")) return;
  const params = new URLSearchParams({ t: entry.id, scenario: scenario.id });
  if (active && dataset === entry.id) {
    persistSession();
    switching=true;
    sessionId=newSession();
    history.replaceState({egressSession:sessionId}, "", `?${params}`);
    try{leave("map");active.load(scenario.id);}finally{switching=false;}
    persistSession();
    return;
  }
  status.textContent = `Loading ${entry.label} · ${scenario.title}…`;
  location.assign(`?${params}`);
}

function leave(view = returnView) {
  renderVersion++;
  delete document.body.dataset.library;
  delete document.body.dataset.libraryLevel;
  context.hidden = false;
  share.hidden = false;
  active.show(view);
  persistSession();
  trigger.focus();
}

back.onclick = () => { if(selected&&history.state?.egressLibraryDirect){libraryState("",true);return;} if (selected && !active && new URLSearchParams(location.search).has("library")) { history.replaceState({egressLibrary:""}, "", location.pathname); renderLibrary(""); } else history.back(); };
trigger.onclick = () => {
  if (document.body.dataset.library) {
    if (selected || active) history.back();
    return;
  }
  returnView = main.dataset.view;
  persistSession();
  active?.show("scenario");
  // Always open the three-territory landing page, regardless of the active simulation or tab.
  libraryState("");
  persistSession();
};
window.addEventListener("popstate", () => {
  if (history.state?.egressSession && history.state.egressSession!==sessionId && active) { location.reload(); return; }
  if (history.state?.egressLibrary !== undefined) renderLibrary(history.state.egressLibrary);
  else if (active) leave();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.body.dataset.library && !$("#shareDialog").open && (selected || active)) back.click();
});

const shareDialog=$("#shareDialog"),shareField=$("#shareUrl"),shareStatus=$("#shareStatus");
$("#libraryShare").onclick=()=>{
 const url=new URL(location.pathname,location.origin);
 if(selected)url.searchParams.set("library",selected);
 shareField.value=url.href;
 $("#shareTitle").textContent=selected?"Share this territory":"Share Egress";
 $("#shareDescription").textContent=selected?"Open this territory’s scenario collection.":"Open the territory library.";
 shareStatus.textContent="";shareDialog.showModal();
};
$("#copyShare").onclick=async()=>{
 try{await navigator.clipboard.writeText(shareField.value);shareStatus.textContent="Link copied.";}
 catch{shareField.focus();shareField.select();shareStatus.textContent="Link selected. Copy it using your browser.";}
};
shareDialog.onclick=event=>{if(event.target===shareDialog)shareDialog.close();};
// The same dialog is available before the runtime is imported, during loading and after Ready.
share.onclick=()=>{
 const setup=active?.snapshot()??readSession()?.setup;
 const url=new URL(location.href);
 if(setup){url.hash="s="+setup;url.searchParams.set("t",active?.territory??url.searchParams.get("t")??"paradise");url.searchParams.delete("scenario");}
 shareField.value=url.href;
 $("#shareTitle").textContent=setup?"Share this setup":"Share this scenario";
 $("#shareDescription").textContent=setup?"Share the current position and obstacles.":"Open the selected scenario.";
 shareStatus.textContent="";shareDialog.showModal();
};
const params = new URLSearchParams(location.search);
const explicit = params.has("t") || location.hash.startsWith("#s=");
if (!explicit || history.state?.egressLibrary !== undefined) {
  trigger.disabled = false;
  libraryState(history.state?.egressLibrary ?? params.get("library") ?? "", true);
}
if (explicit) {
  const saved=readSession();
  if(!sessionId){sessionId=newSession();history.replaceState({...history.state,egressSession:sessionId},"");}
  if (history.state?.egressLibrary === undefined) {
    main.dataset.view = "map";
    delete document.body.dataset.library;
    share.hidden=false;
    share.disabled=false;
  }
  import("./app.js").then(async ({ start }) => {
    const runtime = await start(saved);
    if (!runtime) return;
    active = runtime;
    dataset = runtime.territory;
    if (history.state?.egressLibrary === undefined) {
      context.hidden = false;
      share.hidden = false;
      if(saved&&runtime.isDesktop()&&["map","graph"].includes(saved.central))runtime.show(saved.central);
      if(saved&&["map","graph","impact","assistant"].includes(saved.view))runtime.show(saved.view);
    } else {
      renderLibrary(history.state.egressLibrary);
    }
    persistSession();
  }).catch((error) => {
    $("#status").textContent = "Error: " + error.message;
    $("#loadBar").hidden = true;
    $("#retrySimulation").hidden = false;
    $("#retrySimulation").onclick = () => location.reload();
    $("#loadingLibrary").hidden = false;
    $("#loadingLibrary").onclick = () => location.assign(location.pathname);
  });
}
