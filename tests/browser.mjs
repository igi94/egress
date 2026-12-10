// Real-browser smoke test (Chromium/Chrome via playwright-core): every territory loads, presets switch, territory switch
// isolates state, share links round-trip (incl. legacy Paradise links), mobile viewport renders. Tiles are blocked on purpose.
// Setup (outside the repo): npm i playwright-core ; CHROME_PATH=/path/to/chrome node tests/browser.mjs
import assert from "node:assert/strict";
import { startServer } from "./static_server.mjs";
import { createRequire } from "node:module";
const require = createRequire(process.env.PW_DIR ? process.env.PW_DIR + "/" : import.meta.url);
const pw = require("playwright-core");
const engineName = process.env.ENGINE === "webkit" ? "webkit" : "chromium";
const { server, base: serverBase } = await startServer();
const base = serverBase;
const browser = await pw[engineName].launch(engineName === "chromium" ? { executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ["--enable-unsafe-swiftshader"] } : {});
console.log("Engine:", engineName, browser.version());
const timings = {};
async function open(url, viewport = { width: 1280, height: 800 }) {
  const page = await browser.newPage({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route(/tiles\.openfreemap\.org/, (r) => r.abort());
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForFunction(() => /^(Ready|Error)/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120000 }).catch(async () => { await page.waitForLoadState("load"); await page.waitForFunction(() => /^(Ready|Error)/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120000 }); });
  assert.equal(await page.textContent("#status"), "Ready");
  return { page, errors, ms: Date.now() - t0 };
}
const pick = async (page, id) => {
  const territory = await page.evaluate(() => window.__egress.territory.territoryId);
  await page.click("#openScenarios");
  await page.locator("#territories .library-card").last().waitFor();
  assert.equal(await page.locator("#territories .library-card").count(),3);
  await page.click(`#territories [data-territory="${territory}"]`);
  await page.locator("#scenarios .library-card").first().waitFor();
  await page.click(`#scenarios [data-id="${id}"]`);
};
try {
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const requested = [];
    page.on("request", (request) => requested.push(request.url()));
    await page.route(/tiles\.openfreemap\.org/, (route) => route.abort());
    await page.goto(base);
    await page.locator("#territories .library-card").last().waitFor();
    assert.equal(await page.locator("#territories .library-card").count(),3);
    assert.ok(await page.isHidden(".app-header"));
    assert.ok(await page.isHidden("#mobileNav"));
    assert.ok(await page.isVisible("#libraryHero"));
    assert.ok(await page.isVisible("#libraryShare"));
    assert.ok(await page.isHidden("#libraryBack"));
    const shareStyle=()=>page.evaluate(()=>{
      const keys=["fontFamily","fontSize","fontWeight","lineHeight","color","backgroundColor","borderTopColor","borderTopWidth","borderRadius","minHeight","paddingTop","paddingRight","paddingBottom","paddingLeft","columnGap","alignItems","justifyContent"];
      const iconKeys=["width","height","borderTopWidth","borderRightWidth","borderBottomWidth","color","marginTop"];
      const read=(el,props,pseudo)=>{const cs=getComputedStyle(el,pseudo);return Object.fromEntries(props.map(k=>[k,cs[k]]));};
      const snapshot=id=>{const el=document.querySelector(id),icon=el.querySelector(".share-mark");return {button:read(el,keys),icon:read(icon,iconKeys),before:read(icon,["width","height","backgroundColor","top","left"],"::before"),after:read(icon,["width","height","transform","borderTopWidth","top","left"],"::after")};};
      const header=document.querySelector(".app-header"),old=header.getAttribute("style");
      try{
        // The library deliberately hides this header. Chromium resolves pseudo-element
        // transforms to none for non-rendered descendants, so render it off-layout for comparison.
        header.style.setProperty("display","grid","important");
        header.style.setProperty("position","fixed","important");
        header.style.setProperty("visibility","hidden","important");
        return [snapshot("#openShare"),snapshot("#libraryShare")];
      }finally{if(old===null)header.removeAttribute("style");else header.setAttribute("style",old);}
    });
    for(const viewport of [{width:390,height:620},{width:320,height:560},{width:390,height:844}]){
      await page.setViewportSize(viewport);
      const [headerShare,libraryShare]=await shareStyle();
      // Pseudo-element transforms resolve differently across Chrome builds for the off-layout header (matrix vs none), so they are not compared.
      const noTransform=(x)=>JSON.parse(JSON.stringify(x,(k,v)=>k==="transform"?undefined:v));
      assert.deepEqual(noTransform(libraryShare),noTransform(headerShare),"Share appearance matches header at "+viewport.width+"px");
      assert.ok(await page.locator("#territories .library-card").evaluateAll(cards=>cards.every(c=>{const r=c.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight+1&&r.left>=0&&r.right<=innerWidth+1;})),"All three territories visible in "+viewport.width+"x"+viewport.height);
    }
    await page.locator('[data-territory="villasimius"]').focus();
    await page.keyboard.press("Enter");
    await page.locator("#scenarios .library-card").last().waitFor();
    assert.equal(await page.locator("#scenarios .library-card").count(), 4);
    assert.ok(!requested.some((url) => /(?:app\.js|roads\.json|\.wasm)/.test(url)));
    await page.goBack();
    await page.getByRole("heading", { name: "Explore a territory" }).waitFor();
    await page.click('[data-territory="villasimius"]');
    await page.click('[data-id="coastal-closure"]');
    await page.locator("#openShare").waitFor();
    assert.ok(await page.isEnabled("#openShare"),"Share is available during boot");
    await page.click("#openShare");
    assert.equal(new URL(await page.inputValue("#shareUrl")).searchParams.get("t"),"villasimius");
    await page.locator("#shareDialog .dialog-close").click();
    await page.waitForFunction(() => document.querySelector("#status").textContent === "Ready", null, { timeout: 90000 });
    const save = () => page.evaluate(() => window.__egress.shareState());
    await page.evaluate(() => window.__egress.setOrigin(1));
    const edited = await save();
    const hazardMetadataBefore=await page.evaluate(()=>window.__egress.q("MATCH (h:Hazard) RETURN h.label AS label, h.scenario_id AS scenario_id ORDER BY label"));
    await page.click("#openScenarios");
    await page.locator("#territories .library-card").last().waitFor();
    await page.click('[data-territory="villasimius"]');
    await page.locator("#scenarios .library-card").first().waitFor();
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.click('[data-id="coastal-closure"]');
    assert.equal(await save(), edited, "cancel preserves current edits");
    await page.keyboard.press("Escape");
    await page.locator("#territories button").first().waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#map").waitFor();
    assert.equal(await save(), edited);
    await page.reload();
    await page.waitForFunction(()=>document.querySelector("#status").textContent==="Ready",null,{timeout:90000});
    assert.equal(await page.evaluate(()=>window.__egress.state.origin),1,"edited origin restored after reload");
    assert.deepEqual(await page.evaluate(()=>window.__egress.q("MATCH (h:Hazard) RETURN h.label AS label, h.scenario_id AS scenario_id ORDER BY label")),hazardMetadataBefore,"hazard provenance and labels survive reload");
    for(const view of ["map","graph","impact","assistant"]){
      await page.locator(`#mobileNav [data-view="${view}"]`).click();
      await page.click("#openScenarios");
      await page.locator("#territories .library-card").last().waitFor();
      assert.equal(await page.locator("#territories .library-card").count(),3);
      assert.ok(await page.isHidden("#scenarios"));
      assert.ok(await page.isVisible("#libraryBack"));
      assert.match(await page.textContent("#libraryBack"),/Simulation/);
      assert.equal(await save(),edited,"opening library preserves edits");
      await page.click("#libraryBack");
      await page.waitForFunction(v=>document.querySelector("main").dataset.view===v,view);
    }
    await page.close();
  }
  {
    const page=await browser.newPage({viewport:{width:390,height:640},isMobile:true,hasTouch:true});
    await page.goto(base);
    await page.locator("#territories .library-card").last().waitFor();
    await page.click("#libraryShare");
    assert.equal(await page.inputValue("#shareUrl"),base);
    await page.locator("#shareDialog .dialog-close").click();
    await page.click('[data-territory="villasimius"]');
    await page.locator("#scenarios .library-card").last().waitFor();
    await page.click("#libraryShare");
    const link=await page.inputValue("#shareUrl");
    assert.equal(new URL(link).searchParams.get("library"),"villasimius");
    await page.goto(link);
    await page.locator("#scenarios .library-card").last().waitFor();
    assert.equal(await page.evaluate(()=>typeof window.__egress),"undefined");
    await page.click("#libraryBack");
    await page.locator("#territories .library-card").last().waitFor();
    await page.close();
  }
  for (const t of ["paradise", "villasimius", "monterosso"]) {
    const { page, errors, ms } = await open(`${base}?t=${t}`);
    timings[t] = ms;
    const label = await page.textContent("#studyName");
    assert.ok(label.length > 5, "study label set");
    const presets = await page.evaluate(() => window.__egress.scenarios.map(({ id }) => id));
    assert.equal(presets.length, 4);
    await page.click("#openScenarios");
    await page.locator("#territories .library-card").last().waitFor();
    await page.click(`#territories [data-territory="${t}"]`);
    await page.locator("#scenarios .library-card").last().waitFor();
    const images = await page.locator("#scenarios img").evaluateAll((pictures) =>
      Promise.all(pictures.map(async (picture) => {
        picture.loading = "eager";
        await picture.decode();
        return [picture.naturalWidth, picture.naturalHeight];
      })));
    assert.deepEqual(images, Array.from({ length: 4 }, () => [800, 450]));
    await page.keyboard.press("Escape");
    await page.locator("#territories button").first().waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#map").waitFor();
    // each preset loads and changes the impact numbers; Blank resets
    for (const id of presets) {
      await pick(page, id);
      const iso = Number(await page.textContent("#isolatedCount"));
      if (id === "blank") assert.equal(iso, 0, `${t}/blank is clean`);
      else assert.ok(await page.evaluate(() => window.__egress.state.hazards.length) > 0, `${t}/${id} has hazards`);
    }
    // share link round trip
    await pick(page, presets[0]);
    await page.click("#openShare");
    const url = await page.inputValue("#shareUrl");
    await page.close();
    const again = await open(url);
    assert.equal(await again.page.evaluate(() => window.__egress.territory.territoryId), t);
    assert.ok(await again.page.evaluate(() => window.__egress.state.hazards.length) > 0, "shared hazards restored");
    assert.deepEqual(again.errors, [], `${t}: no page errors after reload from share link`);
    assert.deepEqual(errors, [], `${t}: no page errors`);
    await again.page.close();
  }
  // The graph, comparison, preview, and assistant consume the same simulation in a real browser.
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const { page, errors } = await open(`${base}?t=villasimius`, viewport);
    await pick(page, "coastal-closure");
    // Tapping an obstacle marker on the canvas is a map gesture. Graph opens via an explicit control.
    const [x, y] = await page.evaluate(() => {
      const { lat, lon } = window.__egress.state.hazards[0];
      return window.__egress.screenOf(lat, lon);
    });
    const map = await page.locator("#map").boundingBox();
    if (viewport.width < 500) await page.touchscreen.tap(map.x + x, map.y + y);
    else await page.mouse.click(map.x + x, map.y + y);
    assert.equal(await page.locator("main").getAttribute("data-view"), "map", "a tap on an obstacle must stay on Map");
    assert.match(await page.textContent("#hint"), /Position set/);
    const before = await page.evaluate(() => window.__egress.shareState());
    const mapControls=await page.locator("#zoomBtns").boundingBox(),stageBounds=await page.locator("#stage").boundingBox();
    const credit=await page.locator("#attr").boundingBox(),obstacles=await page.locator("#editMap").boundingBox();
    assert.ok(Math.abs(stageBounds.y+stageBounds.height-mapControls.y-mapControls.height-12)<1,"map controls bottom inset");
    assert.ok(Math.abs(stageBounds.x+stageBounds.width-mapControls.x-mapControls.width-12)<1,"map controls right inset");
    const noOverlap=(a,b)=>a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y;
    assert.ok(credit&&noOverlap(mapControls,credit),"credits outside navigation controls");
    assert.ok(obstacles&&noOverlap(mapControls,obstacles),"obstacles outside navigation controls");
    await page.locator("#mapLegend > summary").click();
    assert.match(await page.textContent("#mapLegend"), /Model exits/);
    await page.locator("#mapLegend > summary").click();
    await page.click('[data-view="graph"]');
    await page.locator("#roadGraph canvas").first().waitFor();
    await page.waitForFunction(()=>window.__egress.graphViewInfo().represented_segments>0&&window.__egress.graphViewInfo().nodes>0);
    assert.ok(await page.isHidden("#dependencyGraph"));
    assert.equal(await page.locator("#graphOptions, #graphPicker, #showNetwork, #networkPanel, #relationCanvas").count(),0);
    const graphControls=await page.locator("#graphZoomBtns").boundingBox(),graphBounds=await page.locator("#graphView").boundingBox();
    assert.ok(Math.abs(graphBounds.y+graphBounds.height-graphControls.y-graphControls.height-12)<1,"graph controls bottom inset");
    assert.ok(Math.abs(graphBounds.x+graphBounds.width-graphControls.x-graphControls.width-12)<1,"graph controls right inset");
    assert.ok(Math.abs(graphControls.height-mapControls.height)<1,"matching control stack heights");
    const fit=page.locator("#fitRelations");
    assert.ok(await fit.evaluate(b=>{const a=b.getBoundingClientRect(),s=b.querySelector("svg").getBoundingClientRect();return Math.abs(a.x+a.width/2-s.x-s.width/2)<1&&Math.abs(a.y+a.height/2-s.y-s.height/2)<1;}));
    const graphInfo=await page.evaluate(()=>window.__egress.graphViewInfo());
    for(const [mapId,graphId] of [["zin","graphZoomIn"],["zout","graphZoomOut"],["zfit","fitRelations"]]){
      const styles=await page.evaluate(([m,g])=>[m,g].map(id=>{const el=document.getElementById(id),s=getComputedStyle(el);return {style:["width","height","minWidth","minHeight","backgroundColor","borderRadius","borderTopColor","borderTopWidth","padding","color","display"].map(k=>s[k]),icon:el.innerHTML};}),[mapId,graphId]);
      assert.deepEqual(styles[0],styles[1],"Matching map and graph controls");
    }
    await page.click("#graphZoomIn");
    await page.waitForFunction(r=>window.__egress.graphViewInfo().camera_ratio<r*.8,graphInfo.camera_ratio);
    await page.waitForTimeout(200);
    const zoomed=await page.evaluate(()=>window.__egress.graphViewInfo().camera_ratio);
    await page.click("#graphZoomOut");
    await page.waitForFunction(r=>window.__egress.graphViewInfo().camera_ratio>r*1.2,zoomed);
    await page.waitForTimeout(200);
    await page.click("#fitRelations");await page.waitForTimeout(200);
    assert.equal(graphInfo.min_camera_ratio,.0015);
    await page.locator("#roadGraph").focus();
    for(let i=0;i<16;i++){await page.locator("#roadGraph").press("+");await page.waitForTimeout(180);}
    assert.ok((await page.evaluate(()=>window.__egress.graphViewInfo().camera_ratio))<.009,"can zoom beyond old limit");
    await page.click("#fitRelations");await page.waitForTimeout(200);
    assert.ok(graphInfo.edges>0);
    assert.ok(graphInfo.retained_road_junctions<await page.evaluate(()=>window.__egress.N),"geometry-only road junctions removed");
    assert.equal(graphInfo.represented_segments,await page.evaluate(()=>window.__egress.closedEdges.length));
    const p=await page.evaluate(()=>{const h=window.__egress.state.hazards[0];return window.__egress.graphScreenOf("hazard",h.id);});
    const box=await page.locator("#roadGraph").boundingBox();
    await page.mouse.click(box.x+p.x,box.y+p.y);
    assert.ok(await page.isVisible("#dependencyGraph"));
    await page.click("#graphMore");
    assert.ok(await page.isVisible("#graphDetails"));
    await page.locator("#graphDetails > details > summary").click();
    assert.match(await page.textContent("#graphEvidenceContent"),/Source & limitations/);
    await page.locator("#graphEvidenceContent .graph-technical summary").click();
    assert.ok((await page.locator("#graphEvidenceContent pre").textContent()).includes("evidence"));
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),before);
    await page.click("#dependencyMap");
    assert.equal(await page.getAttribute("main","data-view"),"map");
    await page.click('[data-view="graph"]');
    const info=await page.evaluate(()=>window.__egress.scenarioInformation());
    assert.equal(info.territorial.buildings.value,465); // Villasimius "Coastal access disrupted" (current preset); also equal to the Relate query below
    const expected=await page.evaluate(()=>window.__egress.q("MATCH (a:Asset) WHERE a.building AND a.isolated RETURN a.id AS id ORDER BY id").length);
    assert.equal(info.territorial.buildings.value,expected);
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),before);

    if(await page.locator('main[data-desktop="true"]').count()&&await page.getAttribute('#mobileNav [data-view="impact"]','aria-pressed')==="true")await page.click('#mobileNav [data-view="impact"]');await page.click('#mobileNav [data-view="impact"]');
    assert.equal(await page.textContent("#buildingImpact"), "465");
    await page.click('[data-impact-panel="mobility"]');assert.ok(await page.isVisible("#exitsCard"));await page.click("#closeImpactDetails");
    assert.equal(await page.locator("#exits li").count(),info.mobility.total_exits);
    assert.equal(await page.evaluate(()=>window.__agent.callTool("get_scenario",{}).information.territorial.buildings.value),465);
    assert.equal(await page.locator('#siteMetrics button, #serviceAccessStats button').count(), 0);
    assert.equal(await page.locator("#impactContent #interventionTools").count(),0);
    if(await page.locator('main[data-desktop="true"]').count()&&await page.getAttribute('#mobileNav [data-view="assistant"]','aria-pressed')==="true")await page.click('#mobileNav [data-view="assistant"]');await page.click('#mobileNav [data-view="assistant"]');
    assert.equal(await page.locator("#interventionTools,#advancedAnalysis,#closureForm").count(),0);
    assert.ok(await page.isVisible("#aiForm"));
    assert.equal(await page.locator("#aiCard .chat-header").count(),0);
    assert.ok(await page.isHidden("#assistantMode"));
    assert.ok(await page.isHidden("#aiQ")&&await page.isDisabled("#aiQ")&&await page.isHidden("#aiGo")&&await page.isVisible("#aiConnect"),"Guided mode hides the composer and offers AI connection");
    await page.click('.aiChip[data-intent="single"]');
    await page.locator("#aiOut .chat-assistant > details").waitFor();
    assert.match(await page.textContent("#aiOut .chat-assistant"),/895 road nodes/);
    await page.getByRole("button",{name:"Explore evidence",exact:true}).click();await page.waitForSelector("#analysisDialog[open] .ev-svg");assert.equal(await page.getAttribute("main","data-view"),"assistant");await page.getByRole("button",{name:"Preview on map",exact:true}).click();
    assert.ok(await page.isVisible("#mapPreview"));
    assert.match(await page.textContent("#mapPreviewLabel"),/Hypothetical/);
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),before);
    await page.click("#closePreview");await page.waitForSelector("#analysisDialog[open] .ev-svg");await page.getByRole("button",{name:"Back to Assistant"}).click();
    assert.equal(await page.getAttribute("main","data-view"),"assistant");
    assert.ok(await page.isVisible("#aiOut .chat-assistant"));
    await page.click('.aiChip[data-intent="route"]');
    await page.waitForFunction(()=>document.querySelectorAll("#aiOut .chat-assistant").length===2&&!document.querySelector("#aiGo").dataset.busy);
    assert.match(await page.locator("#aiOut .chat-assistant").last().textContent(),/Current:/);
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),before);
    assert.deepEqual(errors, [], `preview and assistant at ${viewport.width}px`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "layout fits viewport");
    await page.close();
  }
  // Multiple candidates remain available through assistant tools, with no mutation.
  {
    const {page,errors}=await open(`${base}?t=villasimius&scenario=summer-emergency`,{width:320,height:700});
    const before=await page.evaluate(()=>window.__egress.shareState());
    await page.tap('[data-view="assistant"]');
    const report=await page.evaluate(()=>window.__agent.callTool("compare_restorations",{metric:"nodes"}));
    assert.equal(report.results.length,2);
    await page.click('.aiChip[data-intent="single"]');
    await page.getByRole("button",{name:"Explore evidence",exact:true}).click();await page.waitForSelector("#analysisDialog[open] .ev-svg");assert.equal(await page.getAttribute("main","data-view"),"assistant");await page.getByRole("button",{name:"Preview on map",exact:true}).click();
    await page.tap("#closePreview");await page.waitForSelector("#analysisDialog[open] .ev-svg");await page.getByRole("button",{name:"Back to Assistant"}).click();
    assert.equal(await page.getAttribute("main","data-view"),"assistant");
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),before);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  // An unobstructed scenario distinguishes zero from unavailable and needs no origin.
  {
    const { page } = await open(`${base}?t=monterosso&scenario=blank`, { width: 390, height: 844 });
    const checkNav=async(view)=>{
      const tabs=await page.locator("#mobileNav button[data-view]").evaluateAll(buttons=>buttons.map(b=>({
        view:b.dataset.view,pressed:b.getAttribute("aria-pressed"),color:getComputedStyle(b).color,
        textColor:getComputedStyle(b.querySelector("span")).color,iconColor:b.dataset.view==="assistant"?getComputedStyle(b.querySelector("svg path")).fill:getComputedStyle(b.querySelector("svg")).stroke,
        bg:getComputedStyle(b).backgroundColor,border:getComputedStyle(b).borderTopColor
      })));
      assert.equal(tabs.length,4);
      for(const t of tabs){
        const selected=t.view===view,expected=selected?"rgb(62, 166, 255)":"rgb(230, 235, 240)";
        assert.equal(t.pressed,String(selected));
        assert.equal(t.color,expected);assert.equal(t.textColor,expected);assert.equal(t.iconColor,expected);
        assert.equal(t.bg,"rgba(0, 0, 0, 0)");assert.equal(t.border,"rgba(0, 0, 0, 0)");
      }
    };
    await page.tap('[data-view="map"]');await checkNav("map");
    await page.tap('[data-view="assistant"]');await checkNav("assistant");
    await page.tap('[data-view="impact"]');await checkNav("impact");
    assert.equal(await page.locator("#interventionTools").count(),0);
    assert.equal(await page.textContent("#buildingImpact"), "0");
    assert.equal(await page.textContent("#isolatedCount"), "0");
    assert.match(await page.textContent("#routeCard"), /^(No position set\.|Normal road)/); // the default scenario may already show a modeled route (this assertion failed on the base commit 673da55 before any resilience change)
    assert.match(await page.textContent("#serviceAccessStats"), /Fuel\s*Unavailable/);
    await page.tap('[data-view="graph"]');await checkNav("graph");
    assert.ok(await page.isHidden("#dependencyGraph"));
    // The alternate provider uses its own credentials, the same engine, and actual artifact DOM.
    const before=await page.evaluate(()=>window.__egress.shareState());
    const requests=[];
    await page.route("https://api.anthropic.com/v1/messages",async route=>{
      const cors={"access-control-allow-origin":"*","access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"content-type,x-api-key,anthropic-version,anthropic-dangerous-direct-browser-access"};
      if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
      requests.push({body:route.request().postDataJSON(),headers:route.request().headers()});
      return route.fulfill({headers:cors,json:requests.length===1?{content:[{type:"tool_use",id:"a1",name:"present_artifact",input:{evidence_index:1,dataset:"impact",format:"table"}}],stop_reason:"tool_use"}:{content:[{type:"text",text:"The **modeled impact** is shown in the table [1]."}],stop_reason:"end_turn"}});
    });
    await page.tap('[data-view="assistant"]');await page.tap("#aiSettings");
    await page.fill("#aiKey","openai-placeholder");
    await page.selectOption("#aiProvider","anthropic");
    assert.equal(await page.inputValue("#aiKey"),"","switching providers never copies the other key");
    assert.equal(await page.textContent("#aiKeyLabel"),"Anthropic API key");
    await page.fill("#aiKey","anthropic-placeholder");assert.ok(await page.isHidden("#aiQ"),"draft not active");await page.click("#aiSaveKey");await page.waitForSelector("#aiSettingsDialog",{state:"hidden"});assert.ok(await page.isVisible("#aiQ")&&await page.isEnabled("#aiQ"));
    assert.match(await page.textContent("#assistantMode"),/Haiku 5.5/);
    await page.fill("#aiQ","Show territorial impact in a table");await page.tap("#aiGo");
    await page.locator("#aiOut .chat-artifact table").waitFor();
    assert.equal(requests.length,2);
    assert.ok(requests.every(r=>r.body.model==="claude-haiku-5-5"&&r.headers["x-api-key"]==="anthropic-placeholder"&&!r.headers.authorization));
    assert.equal(JSON.parse(requests[1].body.messages.at(-1).content[0].content).artifact.rows[0][1],0);
    assert.equal(await page.locator("#aiOut .chat-artifact tbody tr").count(),4);
    assert.equal(await page.locator("#aiOut .chat-markdown strong").textContent(),"modeled impact");
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),before);
    await page.tap("#aiSettings");await page.selectOption("#aiProvider","local");
    assert.equal(await page.inputValue("#aiKey"),"");
    assert.ok(await page.locator("#aiKey").isDisabled());
    await page.click("#aiSaveKey");await page.waitForSelector("#aiSettingsDialog",{state:"hidden"});
    await page.evaluate(()=>window.__egress.setOrigin(window.__egress.nearestTo(44.1457,9.647)));
    assert.ok(await page.isHidden("#aiQ")&&await page.isDisabled("#aiQ"));await page.tap('.aiChip[data-intent="route"]');
    await page.locator("#aiOut .artifact-map").waitFor();
    const localState=await page.evaluate(()=>window.__egress.shareState());
    await page.getByRole("button",{name:"Open interactive map"}).click();
    assert.equal(await page.getAttribute("main","data-view"),"map");
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),localState);
    await page.close();
  }
  // An old in-flight AI response is discarded and the unchanged key remains local.
  {
    const { page } = await open(`${base}?t=villasimius`);
    await page.route("https://api.openai.com/v1/responses", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.fulfill({ json: { output: [{ type: "message", content: [{ text: "Stale result" }] }] } }).catch(() => {});
    });
    if(await page.locator('main[data-desktop="true"]').count()&&await page.getAttribute('#mobileNav [data-view="assistant"]','aria-pressed')==="true")await page.click('#mobileNav [data-view="assistant"]');await page.click('#mobileNav [data-view="assistant"]');
    await page.click("#aiSettings");
    assert.ok(await page.isVisible("#assistantMode"));
    assert.ok(await page.locator("#aiSettingsDialog").evaluate(el=>{const r=el.getBoundingClientRect();return r.width>=innerWidth-1&&r.height>=innerHeight-1;}),"Settings is full screen");
    await page.fill("#aiKey", "qa-placeholder");await page.click("#aiSaveKey");await page.waitForSelector("#aiSettingsDialog",{state:"hidden"});
    await page.fill("#aiQ", "Summarize");
    await Promise.all([page.waitForRequest("https://api.openai.com/v1/responses"), page.click("#aiGo")]);
    await page.evaluate(() => window.__egress.clearHazards());
    await page.waitForFunction(() => document.querySelector("#aiOut .chat-assistant")?.textContent.includes("scenario changed"));
    assert.ok(await page.isVisible("#assistantNotice"));
    assert.ok(await page.isEnabled("#aiQ"));
    await page.reload();await page.waitForFunction(()=>document.querySelector("#status")?.textContent==="Ready"&&document.querySelector("#aiQ")?.disabled===false,null,{timeout:120000});
    await page.evaluate(()=>document.querySelector("#aiSettings").click());
    assert.equal(await page.inputValue("#aiKey"),"qa-placeholder");
    await page.fill("#aiKey","draft-only");await page.click("#aiCancelSettings");
    await page.evaluate(()=>document.querySelector("#aiSettings").click());assert.equal(await page.inputValue("#aiKey"),"qa-placeholder");
    await page.selectOption("#aiProvider","anthropic");assert.equal(await page.inputValue("#aiKey"),"");
    await page.fill("#aiKey","qa-claude");await page.click("#aiSaveKey");
    await page.reload();await page.waitForFunction(()=>document.querySelector("#status")?.textContent==="Ready"&&document.querySelector("#aiQ")?.disabled===false,null,{timeout:120000});
    await page.evaluate(()=>document.querySelector("#aiSettings").click());assert.equal(await page.inputValue("#aiProvider"),"anthropic");assert.equal(await page.inputValue("#aiKey"),"qa-claude");
    await page.click("#aiForgetKeys");await page.click("#aiCancelSettings");assert.ok(await page.isHidden("#aiQ"));
    await page.close();
  }
  console.log("Library, exact impact groups, map/graph touch, both previews and assistant passed");
  // Repeated territory switches use the same tab and a fresh scenario/graph per territory.
  {
    const { page, errors } = await open(`${base}?t=villasimius`);
    const switched = [];
    for (const territory of ["monterosso", "villasimius", "paradise", "monterosso", "villasimius",
      "monterosso", "paradise", "villasimius", "monterosso", "villasimius"]) {
      const start = Date.now();
      await page.click("#openScenarios");
      await page.locator("#territories .library-card").last().waitFor();
      await page.click(`#territories [data-territory="${territory}"]`);
      await Promise.all([
        page.waitForURL((url) => url.searchParams.get("t") === territory),
        page.locator("#scenarios .library-card").first().click(),
      ]);
      await page.waitForFunction((id) => window.__egress?.territory?.territoryId === id && document.querySelector("#status").textContent === "Ready", territory, { timeout: 120000 });
      switched.push(Date.now() - start);
    }
    const sorted = switched.slice().sort((a, b) => a - b);
    console.log("Ten territory switches ms:", JSON.stringify(switched), "p50:", Math.round((sorted[4] + sorted[5]) / 2), "p95:", sorted[9]);
    assert.deepEqual(errors, []);
    await page.close();
  }
  // Existing shared road indexes remain valid through an attribution-only dataset revision.
  {
    const { page } = await open(`${base}?t=villasimius`);
    await pick(page, "coastal-closure");
    const share = await page.evaluate(() => {
      const st = JSON.parse(decodeURIComponent(escape(atob(window.__egress.shareState()))));
      st.dv = "2026-12-06-2ab41d53";
      return btoa(unescape(encodeURIComponent(JSON.stringify(st))));
    });
    const exact = await page.evaluate(() => [...window.__egress.closedEdges]);
    await page.goto(`${base}?t=villasimius#s=${share}`);
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#status").textContent === "Ready");
    assert.deepEqual(await page.evaluate(() => [...window.__egress.closedEdges]), exact);
    await page.close();
  }
  // custom shape (Pen-style curve): create, move a point, toggle smooth/corner, add and delete points, share round trip, circles still work
  {
    const { page, errors } = await open(`${base}?t=villasimius`);
    await pick(page, "blank");
    await page.click("#editMap");
    const box = await page.locator("#map").boundingBox();
    const px = (dx, dy) => [box.x + box.width / 2 + dx, box.y + box.height / 2 + dy];
    const click = async (dx, dy, opts) => { const [x, y] = px(dx, dy); await page.mouse.click(x, y, opts); };
    const hz = () => page.evaluate(() => window.__egress.state.hazards.map((h) => ({ id: h.id, curve: h.curve, r: h.r, kind: h.kind, secondary: h.secondary ?? null })));
    await page.click('[data-tool="fire"]');
    assert.ok(await page.isVisible("#shapeControl"), "shape choice is offered for fire");
    await page.click('[data-shape="curve"]');
    assert.ok(await page.isHidden("#radiusControl"), "radius is hidden for custom shapes");
    // Escape cancels a draft
    await click(-60, -40); await click(60, -40);assert.ok(await page.isVisible("#undoShapePoint"));assert.ok(await page.isDisabled("#closeShape"));await page.click("#undoShapePoint");await page.keyboard.press("Escape");
    assert.equal((await hz()).length, 0, "escape cancels the draft");
    // draw 4 points and close by clicking the first one
    await click(-60, -40); await click(60, -40); await click(60, 50); await click(-60, 50);assert.ok(await page.isEnabled("#closeShape"));await page.click("#closeShape");
    let list = await hz();
    assert.equal(list.length, 1); assert.equal(list[0].curve.anchors.length, 4); assert.equal(list[0].kind, "fire");
    assert.equal(await page.evaluate(() => window.__egress.q("MATCH (h:Hazard {shape:'curve'}) RETURN count(h) AS n")[0].n), 1);
    assert.ok(await page.evaluate(() => window.__egress.q("MATCH (:Hazard)-[:BLOCKS]->(s:ClosureSegment) RETURN count(s) AS n")[0].n) > 0, "shape closes segments");
    const scr = (i) => page.evaluate(([i]) => { const c = window.__egress.state.hazards[0].curve.anchors[i].p; return window.__egress.screenOf(c[0], c[1]); }, [i]);
    // drag anchor 0
    const [ax, ay] = await scr(0); const b0 = list[0].curve.anchors[0].p;
    await page.mouse.move(box.x + ax, box.y + ay); await page.mouse.down(); await page.mouse.move(box.x + ax + 25, box.y + ay + 10, { steps: 4 }); await page.mouse.up();
    list = await hz();
    assert.notDeepEqual(list[0].curve.anchors[0].p, b0, "dragging moves the anchor");
    // toggle smooth <-> corner on anchor 1
    const [bx, by] = await scr(1); const wasSmooth = !!list[0].curve.anchors[1].h;
    await page.mouse.click(box.x + bx, box.y + by);
    assert.equal(!!(await hz())[0].curve.anchors[1].h, !wasSmooth, "click toggles smooth/corner");
    // add a point on the outline (midway on the straight-ish edge between anchors 2 and 3)
    const [mx, my] = await page.evaluate(([id]) => window.__egress.outlineScreen(id, 2), [list[0].id]);
    assert.equal(await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.id,[box.x+mx,box.y+my]),"map","curve outline must not be covered by editor chrome");
    await page.mouse.click(box.x + mx, box.y + my);
    const afterAdd = (await hz())[0].curve.anchors.length;
    assert.equal(afterAdd, 5, "clicking the outline adds a point");
    // delete with Shift+click
    const [ex, ey] = await scr(0);
    await page.keyboard.down("Shift"); await page.mouse.click(box.x + ex, box.y + ey); await page.keyboard.up("Shift");
    assert.equal((await hz())[0].curve.anchors.length, afterAdd - 1, "shift+click removes a point");
    // The smoke controls are real ranges; editing the draft cannot change the scenario.
    await page.click("#secondaryEffects");
    assert.equal(await page.locator("#secondaryDistance").getAttribute("type"),"range");
    assert.equal(await page.locator("#secondaryWidth").getAttribute("type"),"range");
    const initialShare=await page.evaluate(()=>window.__egress.shareState());
    await page.locator("#secondaryDistance").evaluate(e=>{e.value="3000";e.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.match(await page.textContent("#secondaryDistanceValue"),/3,000 m/);
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),initialShare,"smoke draft is read-only");
    // The map stays live and directs the draft without committing changes.
    assert.equal(await page.locator("#secondaryDirection").getAttribute("type"),"hidden");
    const dir=Number(await page.inputValue("#secondaryDirection"));
    await page.click("#smokeTurnRight");
    assert.equal(Number(await page.inputValue("#secondaryDirection")),(dir+45)%360);
    const smokeGeometry=await page.evaluate(()=>{
      const m=document.querySelector("#map").getBoundingClientRect(),s=document.querySelector("#mapEditor").getBoundingClientRect();
      return {fraction:s.height/m.height,x:m.left+m.width*.48,y:m.top+Math.min(80,m.height*.16)};
    });
    assert.ok(smokeGeometry.fraction<=.43,"secondary sheet leaves most of the map visible");
    await page.mouse.click(smokeGeometry.x,smokeGeometry.y);
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),initialShare,"map aiming does not commit smoke");
    await page.click("#secondaryCancel");
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),initialShare);
    await page.click("#secondaryEffects");
    await page.click("#secondarySave");
    assert.equal((await hz()).filter(h=>h.kind==="smoke").length,1,"apply commits linked smoke");
    await page.click("#secondaryEffects");
    await page.click("#secondaryRemoveSmoke");
    assert.equal((await hz()).filter(h=>h.kind==="smoke").length,0,"remove only the secondary effect");
    // share link round trip keeps the shape
    const shape = (await hz())[0].curve;
    await page.click("#finishEdit"); await page.click("#openShare");
    const url = await page.inputValue("#shareUrl");
    await page.keyboard.press("Escape");
    const again = await open(url);
    assert.deepEqual((await again.page.evaluate(() => window.__egress.state.hazards[0].curve)), shape, "shape survives the share link");
    assert.deepEqual(again.errors, []);
    await again.page.close();
    // a flood circle works next to the fire curve
    await page.click("#editMap"); await page.click('[data-tool="flood"]'); await page.click('[data-shape="circle"]');
    const circle = await page.evaluate(() => {
      const map = document.querySelector("#map").getBoundingClientRect();
      const near = window.__egress.q("MATCH (j:Junction) RETURN j.lat AS lat, j.lon AS lon");
      return near.map(({ lat, lon }) => window.__egress.screenOf(lat, lon)).find(([x, y]) =>
        x > 90 && x < map.width - 90 && y > 90 && y < map.height / 2 - 80);
    });
    assert.ok(circle, "a mapped road is visible outside the existing shape");
    const circleBox = await page.locator("#map").boundingBox();
    await page.mouse.click(circleBox.x + circle[0], circleBox.y + circle[1]);
    assert.equal((await hz()).filter(h=>h.kind==="flood").length,0,"preview does not mutate live scenario");
    await page.click("#applyPlacement");
    const kinds = await hz();
    assert.ok(kinds.some((h) => h.kind==="flood" && !h.curve && h.r === 450), "flood circle created with its radius");
    assert.equal(await page.evaluate(()=>window.__egress.q("MATCH (h:Hazard {kind:'flood'}) RETURN count(h) AS n")[0].n),1);
    // Flood: type selection enters placement directly; Back cancels without changing graph.
    const beforeDamage=await page.evaluate(()=>window.__egress.shareState());
    await page.click("#secondaryEffects");
    await page.click('[data-damage-type="debris"]');
    assert.ok(await page.isVisible("#shapeControl"));
    assert.ok(await page.isVisible("#secondaryDamageRadiusLabel"));
    assert.ok(await page.isDisabled("#damageApply"));
    await page.click('[data-shape="polygon"]');
    assert.ok(await page.isHidden("#secondaryDamageRadiusLabel"));
    await page.click("#hazardBack");
    assert.ok(await page.isVisible("#secondaryFloodPanel"));
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),beforeDamage);
    await page.click('[data-damage-type="debris"]');
    await page.mouse.click(circleBox.x + circle[0], circleBox.y + circle[1]);
    assert.ok(await page.isEnabled("#damageApply"));
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),beforeDamage,"damage location is a draft");
    await page.click("#damageApply");
    assert.ok((await hz()).some(h=>h.secondary?.type==="debris"),"damage is linked and committed");
    assert.ok(await page.isVisible("#secondaryParent"));
    await page.click("#secondaryParent");
    await page.click("#secondaryEffects");
    assert.equal(await page.locator("#secondaryDamageList .damage-edit").count(),1);
    await page.locator("#secondaryDamageList .damage-remove").click();
    assert.equal((await hz()).filter(h=>h.secondary?.type==="debris").length,0);
    await page.click("#hazardBack");
    await page.click("#hazardBack");await page.click('[data-tool="fire"]');await page.click('[data-shape="polygon"]');
    await click(-60,-40);await click(60,-40);await click(60,50);
    const beforePolygon=(await hz()).length;await page.click("#closeShape");
    const polygon=(await hz()).at(-1);assert.equal((await hz()).length,beforePolygon+1);assert.ok(polygon.curve.anchors.every(a=>a.h===null),"polygon has straight sides");
    await page.click("#finishEdit"); await page.click("#openShare");
    const floodUrl=await page.inputValue("#shareUrl");await page.keyboard.press("Escape");
    const floodAgain=await open(floodUrl);
    assert.ok(await floodAgain.page.evaluate(()=>window.__egress.state.hazards.some(h=>h.kind==="flood"&&h.r===450)),"flood survives sharing");
    assert.deepEqual(floodAgain.errors,[]);await floodAgain.page.close();
    assert.deepEqual(errors, [], "custom shape: no page errors");
    await page.close();
  }
  // A short mobile viewport must preserve the real non-cardinal smoke setting and keep Apply/Cancel outside the body scroll.
  for(const viewport of [{width:320,height:568},{width:390,height:844}]){
    const {page,errors}=await open(`${base}?t=villasimius&scenario=punta-molentis`,viewport);
    await page.click("#editMap");
    assert.equal(await page.locator("#hazardList").count(),0,"no existing obstacles dropdown");
    assert.match(await page.textContent("#hazardEditorHint"),/Tap an obstacle on the map/);
    const firePoint=()=>page.evaluate(()=>{
      const h=window.__egress.state.hazards.find(h=>h.kind==="fire");
      const [x,y]=window.__egress.screenOf(h.lat,h.lon);
      const m=document.querySelector("#map").getBoundingClientRect(),s=document.querySelector("#mapEditor").getBoundingClientRect();
      return {x:m.left+x,y:m.top+y,tx:m.left+m.width*.45,ty:m.top+(s.top-m.top)*.5,label:h.label};
    });
    let p=await firePoint();
    // Pan the map itself if the preset marker is behind the sheet or other chrome.
    const visible=async p=>page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.id==="map",p);
    if(!(await visible(p))){
      await page.mouse.move(p.tx,p.ty);await page.mouse.down();
      await page.mouse.move(p.tx+p.tx-p.x,p.ty+p.ty-p.y,{steps:10});await page.mouse.up();
      p=await firePoint();
    }
    assert.ok(await visible(p),"fire marker can be reached directly on the map");
    await page.touchscreen.tap(p.x,p.y);
    assert.equal(await page.textContent("#selectedHazardName"),p.label,"map tap selects the existing fire");
    assert.ok(await page.isVisible("#secondaryEffects"));
    const before=await page.evaluate(()=>window.__egress.shareState());
    await page.click("#secondaryEffects");
    assert.equal(await page.inputValue("#secondaryDirection"),"300","preset direction preserved");
    const bounds=await page.evaluate(()=>{
      const m=document.querySelector("#map").getBoundingClientRect(),s=document.querySelector("#mapEditor").getBoundingClientRect(),buttons=["#secondaryCancel","#secondarySave"].map(id=>document.querySelector(id).getBoundingClientRect());
      return {fraction:s.height/m.height,buttonsVisible:buttons.every(b=>b.height>=44&&b.top>=s.top&&b.bottom<=s.bottom&&b.left>=s.left&&b.right<=s.right),stageVisible:m.height-s.height};
    });
    assert.ok(bounds.fraction<=.43,"mobile secondary panel <= 42% of map");
    assert.ok(bounds.buttonsVisible,"Apply and Cancel reachable in header");
    assert.ok(bounds.stageVisible>0);
    await page.click("#secondaryCancel");
    assert.equal(await page.evaluate(()=>window.__egress.shareState()),before);
    assert.deepEqual(errors,[]);await page.close();
  }
  // legacy Paradise link (no territory field, old preset id) resolves through the alias; a link for another territory redirects
  const code = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
  {
    const { page } = await open(`${base}#s=${code({ o: [39.7596, -121.6219], d: null, h: [], preset: "east-front" })}`);
    assert.equal(await page.evaluate(() => window.__egress.territory.territoryId), "paradise");
    assert.match(await page.textContent("#scenarioMeta"), /Camp Fire/);
    await page.close();
    const redirected = await browser.newPage();
    await redirected.route(/tiles\.openfreemap\.org/, (r) => r.abort());
    await redirected.goto(`${base}?t=paradise#s=${code({ v: 2, t: "monterosso", o: null, d: null, h: [], preset: "blank" })}`);
    await redirected.waitForFunction(() => window.__egress?.territory?.territoryId === "monterosso" && document.querySelector("#status").textContent === "Ready", null, { timeout: 120000 });
    await redirected.close();
  }
  // mobile viewport: the map canvas and bottom tabs are visible
  {
    const { page, errors } = await open(`${base}?t=monterosso`, { width: 390, height: 844 });
    assert.ok(await page.isVisible("#map"));
    // Synthetic touch events specifically exercise the map's own handler, not browser zoom.
    // On Chromium also exercise native multi-touch dispatch below.
    const touchCheck=await page.evaluate(()=>{
      const cv=document.querySelector("#map"),r=cv.getBoundingClientRect();
      const state=()=>({map:window.__egress.mapViewInfo().s,page:visualViewport?.scale??1,setup:window.__egress.shareState()});
      const before=state(),x=r.left+r.width/2,y=r.top+r.height/2;
      const send=(type,points)=>{const touches=points.map(([id,dx,selector])=>({identifier:id,target:selector?document.querySelector(selector):cv,clientX:x+dx,clientY:y}));const e=new Event(type,{bubbles:true,cancelable:true});Object.defineProperty(e,"touches",{value:touches});(touches[0]?.target??cv).dispatchEvent(e);return e.defaultPrevented;};
      const start=send("touchstart",[[1,-40,"#zin svg"],[2,40,"#roadRouteLabel"]]);
      const move=send("touchmove",[[1,-80,"#zin svg"],[2,80,"#roadRouteLabel"]]);const enlarged=state();
      send("touchmove",[[1,-20,"#zin svg"],[2,20,"#roadRouteLabel"]]);const reduced=state();
      send("touchend",[[1,-20,"#zin svg"]]);send("touchend",[]);
      return {before,enlarged,reduced,start,move,after:state()};
    });
    assert.ok(touchCheck.start&&touchCheck.move,"two-finger map gesture prevents native page zoom");
    assert.ok(touchCheck.enlarged.map>touchCheck.before.map&&touchCheck.reduced.map<touchCheck.enlarged.map,"map zoom in and out");
    assert.equal(touchCheck.enlarged.page,touchCheck.before.page,"page viewport unchanged");
    assert.equal(touchCheck.after.setup,touchCheck.before.setup,"pinch must not change scenario");
    if(engineName==="chromium"){
      const cdp=await page.context().newCDPSession(page),r=await page.locator("#map").boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2;
      const before=await page.evaluate(()=>({map:window.__egress.mapViewInfo().s,page:visualViewport.scale,setup:window.__egress.shareState()}));
      const points=d=>[{x:x-d,y,id:1},{x:x+d,y,id:2}];
      await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points(35)});
      await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(75)});
      await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      const after=await page.evaluate(()=>({map:window.__egress.mapViewInfo().s,page:visualViewport.scale,setup:window.__egress.shareState()}));
      assert.ok(after.map>before.map,"native two-finger input increases map zoom");
      assert.equal(after.page,before.page);assert.equal(after.setup,before.setup);
      await cdp.detach();
    }
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/mobile-monterosso.png` });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Browser tests passed. Cold load ms (headless, tiles blocked):", JSON.stringify(timings));
} finally {
  await browser.close();
  server.kill();
}
