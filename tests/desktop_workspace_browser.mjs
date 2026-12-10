// Playwright Chromium/WebKit. Local only; no external AI or map tile requests.
import assert from "node:assert/strict";
import { startServer } from "./static_server.mjs";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require=createRequire(process.env.PW_DIR?process.env.PW_DIR+"/":import.meta.url);
const pw=require("playwright-core"),engine=process.env.ENGINE==="webkit"?pw.webkit:pw.chromium;
const {server,base}=await startServer();
const browser=await engine.launch(engine===pw.chromium?{executablePath:process.env.CHROME_PATH||undefined,headless:true,args:["--enable-unsafe-swiftshader"]}:{});
const shots=process.env.SHOTS; if(shots)mkdirSync(shots,{recursive:true});
const shot=(page,name)=>shots?page.screenshot({path:shots+"/"+(process.env.ENGINE||"chromium")+"-workspace-"+name+".png"}):Promise.resolve();
const click=(page,v)=>page.locator('#mobileNav [data-view="'+v+'"]').click();
const state=page=>page.evaluate(()=>window.__egress.shareState());
const visible=(page,s)=>page.locator(s).isVisible();
async function open(viewport){
  const page=await browser.newPage({viewport});
  const errors=[];page.on("pageerror",e=>errors.push(e.message));page.on("console",m=>{if(m.type()==="error"&&!/Failed to load resource/.test(m.text()))errors.push(m.text());});
  await page.route(/tiles\.openfreemap\.org|api\.openai\.com|api\.anthropic\.com/,r=>r.abort());
  await page.goto(base+"?t=monterosso&scenario=combined-disruption");
  await page.waitForFunction(()=>document.querySelector("#status")?.textContent==="Ready"&&document.querySelector("main")?.dataset.desktop==="true",null,{timeout:120000});
  return {page,errors};
}
async function geometry(page,central="#stage"){
  const g=await page.evaluate(selector=>{
    const r=s=>document.querySelector(s).getBoundingClientRect();
    const c=r(selector),l=r("#impactSidebar"),a=r("#aiCard");
    return {center:c.width,left:l.width,right:a.width,cx:c.x,cr:c.right,lr:l.right,ax:a.x,over:document.documentElement.scrollWidth-innerWidth,nav:r("#mobileNav").y,main:r("main").y};
  },central);
  assert.ok(g.center>=479&&g.over<=1&&g.nav<g.main,JSON.stringify(g));
  if(g.left)assert.ok(g.lr<=g.cx+1,JSON.stringify(g));
  if(g.right)assert.ok(g.ax>=g.cr-1,JSON.stringify(g));
  return g;
}
try{
  const {page,errors}=await open({width:1920,height:1080});
  const before=await state(page);
  assert.equal(await page.locator("#centralViewSwitch button").count(),2);
  assert.equal(await page.locator("#centralViewSwitch").evaluate(e=>getComputedStyle(e).display),"flex");
  assert.equal(await page.locator("#centralViewSwitch button[aria-pressed=true]").count(),1);
  assert.ok(await visible(page,"#stage")&&await visible(page,"#impactSidebar")&&await visible(page,"#aiCard"),"both panels open by default");
  await click(page,"impact");assert.ok(!await visible(page,"#impactSidebar"));await click(page,"impact");
  await click(page,"assistant");assert.ok(!await visible(page,"#aiCard"));await click(page,"assistant");
  assert.ok(await visible(page,"#stage")&&await visible(page,"#impactSidebar")&&await visible(page,"#aiCard"),"both panels coexist");
  // Exercise an assistant analysis while automatic Impact may still be running.
  await page.locator('.aiChip[data-intent="single"]').click();
  await page.waitForSelector("#resilienceBody .rs-card",{timeout:120000});
  await page.waitForFunction(()=>document.querySelector("#aiOut .chat-assistant")&&!document.querySelector("#aiGo").dataset.busy,null,{timeout:120000});
  assert.ok(!/Analysis cancelled|could not be calculated/i.test(await page.textContent("#resilienceBody")));
  assert.ok(!/cancelled|expired/i.test(await page.locator("#aiOut .chat-assistant").last().textContent()));
  await geometry(page);await shot(page,"1920-both-map");
  const chat=await page.textContent("#aiOut");
  const beforeWidth=(await page.locator("#impactSidebar").boundingBox()).width;
  await page.locator("#resize-impact").focus();await page.keyboard.press("ArrowRight");
  assert.ok((await page.locator("#impactSidebar").boundingBox()).width>beforeWidth,"keyboard resize");
  const grip=await page.locator("#resize-assistant").boundingBox(),right=(await page.locator("#aiCard").boundingBox()).width;
  await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);await page.mouse.down();await page.mouse.move(grip.x-60,grip.y+grip.height/2,{steps:5});await page.mouse.up();
  assert.ok((await page.locator("#aiCard").boundingBox()).width>right,"pointer resize");
  await geometry(page);
  await click(page,"graph");await page.waitForSelector("#graphView",{state:"visible"});
  assert.equal(await page.getAttribute('#centralViewSwitch [data-view="map"]',"aria-pressed"),"false");
  assert.equal(await page.getAttribute('#centralViewSwitch [data-view="graph"]',"aria-pressed"),"true");
  await page.waitForFunction(()=>document.querySelector("#graphLoading").hidden||!document.querySelector("#graphFallback").hidden,null,{timeout:120000});
  assert.ok(await visible(page,"#impactSidebar")&&await visible(page,"#aiCard"),"Graph preserves both panels");await geometry(page,"#graphView");await shot(page,"1920-both-graph");
  // Evidence opens without losing the chat or the graph, and returns to the preceding central view.
  const evidence=page.getByRole("button",{name:"Explore evidence",exact:true});
  if(await evidence.count()){
    await evidence.first().click();await page.waitForSelector("#analysisDialog[open] .ev-svg",{timeout:120000});
    await page.getByRole("button",{name:"Preview on map",exact:true}).click();
    await page.waitForSelector("#mapPreview:not([hidden])");assert.ok(await visible(page,"#aiCard")&&await visible(page,"#stage"));
    await page.click("#closePreview");await page.waitForSelector("#analysisDialog[open] .ev-svg");
    await page.getByRole("button",{name:"Back to Assistant"}).click();
    assert.ok(await visible(page,"#graphView")&&await visible(page,"#aiCard"),"evidence return restores Graph");
  }
  await page.click("#expand-impact");assert.equal(await page.getAttribute("main","data-expanded"),"impact");
  assert.ok((await page.locator("#impactSidebar").boundingBox()).width>=1910);await shot(page,"expanded-impact");
  await page.click("#expand-impact");assert.ok(await visible(page,"#graphView")&&await visible(page,"#aiCard"));
  await page.click("#expand-assistant");assert.equal(await page.getAttribute("main","data-expanded"),"assistant");await page.click("#expand-assistant");
  assert.equal(await page.textContent("#aiOut"),chat,"expansion/restoration preserves conversation");
  await click(page,"map");assert.equal(await state(page),before,"layout never changes scenario");
  const run=await page.evaluate(()=>window.__egress.lastResilience().id);
  await page.evaluate(()=>window.__egress.addHazard("road",0,0,[0],"Desktop check"));
  await page.waitForFunction(id=>window.__egress.lastResilience()?.id!==id&&!!document.querySelector("#resilienceBody .rs-card"),run,{timeout:120000});
  assert.ok(await visible(page,"#impactSidebar"),"Impact recalculates without navigation");
  await page.setViewportSize({width:1280,height:800});
  await page.waitForFunction(()=>Number(document.querySelector("main").dataset.impactOpen==="true")+Number(document.querySelector("main").dataset.assistantOpen==="true")===1);
  await geometry(page);await shot(page,"1280-one-panel");
  await page.setViewportSize({width:1440,height:900});
  await page.waitForFunction(()=>document.querySelector("main").dataset.impactOpen==="true"&&document.querySelector("main").dataset.assistantOpen==="true");await geometry(page);
  await page.setViewportSize({width:2560,height:1440});await geometry(page);await shot(page,"2560");
  await page.setViewportSize({width:3840,height:2160});await geometry(page);await shot(page,"3840");
  await page.setViewportSize({width:390,height:844});await page.waitForFunction(()=>!document.querySelector("main").dataset.desktop);
  assert.equal(await page.locator("#centralViewSwitch").evaluate(e=>getComputedStyle(e).display),"contents");
  await click(page,"impact");assert.ok(await visible(page,"#impactSidebar")&&!await visible(page,"#stage")&&!await visible(page,"#aiCard"));assert.ok(!await visible(page,"#expand-impact"));await shot(page,"390-mobile");
  await click(page,"assistant");assert.ok(await visible(page,"#aiCard")&&!await visible(page,"#impactSidebar"));assert.ok(await page.locator("#aiQ").isHidden());
  await page.setViewportSize({width:1920,height:1080});await page.waitForSelector('main[data-desktop="true"]');
  assert.ok(await visible(page,"#aiCard"),"the currently selected mobile Assistant stays open on desktop");
  await click(page,"map");await geometry(page);
  await page.click("#close-impact");assert.ok(!await visible(page,"#impactSidebar"));
  await page.click("#close-assistant");assert.ok(!await visible(page,"#aiCard"));
  await click(page,"impact");const stored=(await page.locator("#impactSidebar").boundingBox()).width;
  await page.reload();await page.waitForFunction(()=>document.querySelector("#status")?.textContent==="Ready"&&document.querySelector("main")?.dataset.desktop==="true",null,{timeout:120000});
  assert.ok(await visible(page,"#impactSidebar"));assert.ok(Math.abs((await page.locator("#impactSidebar").boundingBox()).width-stored)<=1,"width persisted");
  assert.deepEqual(errors,[],"no page/console errors");
  await page.close();
  console.log("Desktop workspace browser checks passed ("+(process.env.ENGINE||"chromium")+")");
}finally{await browser.close();server.kill();}
