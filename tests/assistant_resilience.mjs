// Stage 5 (T14): assistant tools for resilience analyses, with a stubbed engine. Real agent.js, both providers and local mode.
import {readFile} from "node:fs/promises";
const assert=(c,m)=>{if(!c)throw Error("FAIL: "+m)};
const src=await readFile(new URL("../web/agent.js",import.meta.url),"utf8");
const make=new Function("window","document","sessionStorage","fetch","AbortController","api",src.replace(/^export\s+/gm,"")+"\ninitAgent(api);");
const elems=new Map();
function element(){return {dataset:{},title:"",textContent:"",innerHTML:"",value:undefined,hidden:true,disabled:false,open:false,children:[],className:"",classList:{add(){}},addEventListener(){},setAttribute(){},append(x){this.children.push(x)},replaceChildren(){this.children=[]},querySelectorAll(){return []}};}
const doc={querySelector:s=>{if(!elems.has(s))elems.set(s,element());return elems.get(s)},querySelectorAll:()=>[],createElement:()=>element()};
const win={addEventListener(){}},Abort=class{constructor(){this.signal={aborted:false}}abort(){this.signal.aborted=true}};
let requests=[],queue=[],calls=[],mutated=0,revision=1,nullMetric=false,stale=false,noPairs=false,singleValue=73;
const fetchMock=async(url,opts)=>{requests.push({url,body:JSON.parse(opts.body)});const n=queue.shift();if(!n)throw Error("Unexpected request");return {ok:true,json:async()=>n};};
const cand=(id,actions,rest)=>({candidate_id:id,kind:rest.kind??"pair",action_ids:actions,actions:actions.map(a=>"Closed: "+a),available:!nullMetric,reason:nullMetric?"No mapped healthcare site with a road link in this dataset.":null,...rest});
const compact=(metric,kind)=>({type:kind==="combined"?"resilience_combined":"resilience_recovery",analysis_id:"an_00000000000001",scope:{},metric,coverage:{exhaustive:true,tested_pairs:3,eligible_pairs:3},warnings:[],omitted:0,
  results:kind==="combined"?[cand("ic_00000000000001",["A","B"],{kind:"interaction",background_loss:5,a_increment:10,b_increment:7,both_increment:20,combined_only:5,overlap:2})]
   :[cand("rc_00000000000002",["A","B"],{recovered:149,remaining_loss:3,joint_extra:61,overlap:2,single_recoveries:[73,15]}),cand("rc_00000000000003",["A"],{kind:"single",action_ids:["A"],recovered:73,remaining_loss:80,joint_extra:null,overlap:null})]});
const resilience={
  async compare(a){calls.push(["compare",a]);if(stale)return {cancelled:true};if(noPairs&&a.action_count===2)return {...compact(a.metric,"recovery"),results:[],pair_note:"No pair exists or was testable"};if(a.action_count===1)return {...compact(a.metric,"recovery"),requested_action_count:1,coverage:{tested_singles:2,eligible_actions:2,exhaustive:true},results:[cand("rc_00000000000003",["A"],{kind:"single",recovered:singleValue}),cand("rc_00000000000004",["B"],{kind:"single",recovered:0})]};return compact(a.metric,"recovery");},
  async combined(a){calls.push(["combined",a]);return compact(a.metric,"combined");},
  async evidence(a){calls.push(["evidence",a]);if(!/^(rc|ic)_[0-9a-f]{14}$/.test(a.candidate_id??""))return {error:"Unknown candidate for this analysis."};
    return {type:"resilience_evidence",analysis_id:a.analysis_id,candidate_id:a.candidate_id,metric:a.metric,available:true,actions:["Closed: A","Closed: B"],counts:{},member_total:12,members:{page:0,total:12,rows:[{id:"x1",kind:"asset",name:"House 1"}]},queries:[{name:"joint_only_total",cypher:"MATCH ...",executed:true}]};},
  compareSaved(a){calls.push(["saved",a]);return {type:"resilience_saved_comparison",rows:[],runs:[]};},
};
const impact={territorial:{buildings:{value:52},services:{value:1},responders:{value:0},zones:{value:5}},mobility:{position_set:false},essential_access:{}};
const api={revision:()=>revision,scenario:()=>({scenario_revision:revision,information:impact}),context:()=>({label:"F",region:"T",country:"Italy",datasetVersion:"f",scenarioRevision:revision,capabilities:{}}),esc:s=>String(s).replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c])),
  transport:()=>({}),rankCritical:async()=>({}),whatIf:()=>({}),evidence:()=>({}),dependency:()=>({}),defaultDependency:()=>({kind:"hazard",id:"x"}),restore:async()=>({results:[]}),preview:()=>{mutated++;return true},mapSnapshot:()=>null,resilience};
make(win,doc,{removeItem(){}},fetchMock,Abort,api);
const agent=win.__agent,ask=q=>agent.demoAnswer(q,new Abort().signal);
// Local mode, English
let r=await ask("Which two interventions recover the most building access?");
assert(calls.at(-1)[0]==="compare"&&calls.at(-1)[1].metric==="buildings","local EN recovery intent");
assert(r.text.includes("149")&&r.text.includes("61")&&r.text.includes("only when removed together")&&r.text.includes("Hypothetical"),"exact counts, joint extra, hypothetical wording");
assert(r.artifacts.length===1&&r.artifacts[0].dataset==="resilience_recovery"&&r.artifacts[0].format==="chart"&&r.artifacts[0].rows.map(x=>x[1]).join(",")==="73,15,149","chart carries exact engine numbers from the same run");
assert(r.actions.some(a=>a.kind==="resilience_preview"&&a.candidate_id==="rc_00000000000002"&&a.analysis_id==="an_00000000000001"),"preview action from executed candidate");
// F01: "which two" is an exact pair request, never answered with a single obstacle
assert(calls.at(-1)[1].action_count===2,"local 'which two' sends action_count=2");
noPairs=true;r=await ask("Which two interventions recover the most building access?");
assert(/no pair/i.test(r.text)&&/not .*single|No single/i.test(r.text)&&r.actions.length===0,"no pair testable is stated, no preview offered");
r=await ask("Quali due interventi ripristinano più accesso agli edifici?");assert(/coppia/.test(r.text)&&r.actions.length===0,"IT no pair");
noPairs=false;
r=await ask("Which up to two obstacles recover the most building access?");assert(calls.at(-1)[1].action_count===undefined&&calls.at(-1)[1].max_actions===2,"up to two is a bound, not an exact pair");
// Guided and legacy exact question must use the same single-removal analysis.
for(const q of ["Which obstacle should I remove?","Which single obstacle restores the most road access?","What happens if an obstacle is removed"]){r=await ask(q);assert(calls.at(-1)[1].action_count===1&&calls.at(-1)[1].metric==="nodes","single intent: "+q);assert(/73 road nodes/.test(r.text)&&r.artifacts[0]?.rows[0][1]===73,"single result and chart: "+q);}
r=await agent.demoAnswer("Which obstacle should I remove?",new Abort().signal,"single");assert(r.actions.some(a=>a.candidate_id==="rc_00000000000003"),"guided candidate matches exact single");
singleValue=0;r=await ask("Which obstacle should I remove?");assert(/None of the tested individual removals/.test(r.text),"zero recovery is a meaningful result");singleValue=73;
nullMetric=true;r=await ask("Which obstacle should I remove?");assert(/unavailable, not zero/.test(r.text),"single unavailable not zero");nullMetric=false;
// Local, Italian, combined
r=await ask("Quali ostacoli hanno effetti combinati?");
assert(calls.at(-1)[0]==="combined"&&/insieme/.test(r.text)&&r.text.includes("5"),"local IT combined intent");
r=await ask("Do these obstacles have combined effects?");assert(calls.at(-1)[0]==="combined"&&r.text.includes("5")&&r.text.includes("overlap 2"),"local EN combined, overlap stated");
// Metric detection and null != zero
nullMetric=true;
r=await ask("Which two interventions recover the most healthcare access?");
assert(calls.at(-1)[1].metric==="healthcare"&&/unavailable/i.test(r.text)&&!/recovers 0/.test(r.text),"unavailable metric is not zero");
nullMetric=false;
// Cancelled/stale
stale=true;let threw=false;try{await ask("Which two interventions recover the most building access?");}catch{threw=true}
assert(threw,"stale analysis surfaces as error, never as a result");stale=false;
// Unknown free-form question without key: useful fallback mentions what works without a key
r=await ask("Tell me a joke");assert(/no key is needed/.test(r.text)&&r.actions.length===0,"fallback without key");
// OpenAI tool round trip
queue.push({output:[{type:"function_call",name:"compare_recovery_sets",arguments:JSON.stringify({metric:"buildings",max_actions:2}),call_id:"c1"}]},
  {output:[{type:"function_call",name:"get_resilience_evidence",arguments:JSON.stringify({analysis_id:"an_00000000000001",candidate_id:"rc_00000000000002",metric:"buildings"}),call_id:"c2"}]},
  {output:[{type:"message",content:[{text:"A+B recovers 149 buildings, 61 only together [2][3]."}]}]});
r=await agent.ask("compare pairs","k",[],new Abort().signal);
assert(requests.length===3&&JSON.parse(requests[1].body.input.at(-1).output).results[0].recovered===149,"tool result returned exactly");
assert(r.actions.filter(a=>a.kind==="resilience_preview").length===1,"deduplicated preview actions");
// Anthropic
const n0=requests.length;
queue.push({content:[{type:"tool_use",id:"t1",name:"analyze_combined_effects",input:{metric:"buildings"}}],stop_reason:"tool_use"},{content:[{type:"text",text:"5 only together [2]."}],stop_reason:"end_turn"});
r=await agent.ask("combined?","ak",[],new Abort().signal,"anthropic");assert(requests.length-n0===2&&requests.at(-1).body.messages.at(-1).content[0].tool_use_id==="t1"&&r.actions.some(a=>a.kind==="resilience_preview"&&a.candidate_id==="ic_00000000000001"),"Anthropic round trip");
// Invalid input rejected without engine call
const before=calls.length;
for(const [name,input] of [["compare_recovery_sets",{action_count:2,max_actions:1}],["compare_recovery_sets",{action_count:3}],["compare_recovery_sets",{metric:"people"}],["compare_recovery_sets",{max_actions:3}],["analyze_combined_effects",{action_ids:Array(13).fill("a")}],["analyze_combined_effects",{action_ids:[5]}]]){
  queue.push({output:[{type:"function_call",name,arguments:JSON.stringify(input),call_id:"b"}]},{output:[{type:"message",content:[{text:"Rejected."}]}]});
  await agent.ask("x","k",[],new Abort().signal);const out=JSON.parse(requests.at(-1).body.input.at(-1).output);assert(out.error,"rejected "+name+JSON.stringify(input));
}
assert(calls.length===before,"engine not called for invalid input");
// Malicious ids reach the engine only as opaque strings and come back as an error
queue.push({output:[{type:"function_call",name:"get_resilience_evidence",arguments:JSON.stringify({analysis_id:"an_1",candidate_id:"x'}) DETACH DELETE n //",metric:"buildings"}),call_id:"m"}]},{output:[{type:"message",content:[{text:"No."}]}]});
r=await agent.ask("x","k",[],new Abort().signal);assert(JSON.parse(requests.at(-1).body.input.at(-1).output).error&&r.actions.length===0,"malicious candidate rejected, no preview");
// Fabricated evidence_index for resilience artifacts
queue.push({output:[{type:"function_call",name:"present_artifact",arguments:JSON.stringify({evidence_index:1,dataset:"resilience_combined",format:"table"}),call_id:"p"}]},{output:[{type:"message",content:[{text:"x"}]}]});
r=await agent.ask("x","k",[],new Abort().signal);assert(r.artifacts.length===0,"artifact must match its source tool");
assert(mutated===0,"no preview or mutation without a click");
console.log({checks:"resilience assistant tools: local EN/IT, OpenAI, Anthropic, validation, malicious ids, stale, null≠0",engineCalls:calls.length,apiCalls:requests.length});
