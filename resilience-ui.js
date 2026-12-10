// Impact card and Graph evidence panel for resilience analyses. DOM is built only with createElement/textContent
// (no innerHTML), so territory names, labels and tool results can never inject markup.
// All numbers shown come from the executed analysis result handed in by the application; nothing is computed here
// except ordering by an already-computed metric (rankCandidates), which is why a metric change never reruns routing.
import { rankCandidates, rankInteractions, METRIC_KEYS } from "./resilience.js";

export const FRIENDLY = { nodes: "Road junctions", buildings: "Buildings", services: "Service sites", responders: "Responder access", healthcare: "Healthcare access", food: "Food access", fuel: "Fuel access", zones: "Census zones" };
const PHRASE = {
  nodes: "road junctions regain a road out of the study area", buildings: "buildings regain a road out of the study area", services: "service sites regain a road out of the study area", responders: "sites regain access from mapped responders",
  healthcare: "sites regain road access to healthcare", food: "sites regain road access to food", fuel: "sites regain road access to fuel", zones: "census zones no longer contain cut-off roads",
};
const LOSS = { nodes: "road junctions", buildings: "buildings", services: "service sites", responders: "sites", healthcare: "sites", food: "sites", fuel: "sites", zones: "census zones" };
const num = (v) => v == null ? "Unavailable" : Number(v).toLocaleString();
const metricContext = {nodes:"whether road junctions still have a road out of the study area",buildings:"whether buildings still have a road out of the study area",services:"whether service sites still have a road out of the study area",responders:"directed access from mapped responders to sites",healthcare:"road access from sites to mapped healthcare",food:"road access from sites to mapped food services",fuel:"road access from sites to mapped fuel services",zones:"census zones containing cut-off roads"};

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value; else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node[key] = value; else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key in node && key !== "type" && key !== "for" && !key.startsWith("aria") && key !== "role") node[key] = value; else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) if (child != null && child !== false) node.append(typeof child === "string" ? document.createTextNode(child) : child);
  return node;
}
const svgNs = "http://www.w3.org/2000/svg";
const sv = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS ? document.createElementNS(svgNs, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  for (const c of children.flat()) if (c != null) node.append(typeof c === "string" ? document.createTextNode(c) : c);
  return node;
};

export function initResilienceUi(api) {
  const body = document.querySelector("#resilienceBody"),toolsBody=document.querySelector("#impactAnalysisBody");
  let advanced=[], recoveryControlsOpen=false;
  const state = { cmp: { open: false, pick: [], result: null, busy: false, selected: null, relationship: null, part: "common", members: [], page: 0, message: "" }, status: "idle", view: "restoration", metric: "buildings", mode: "pair", result: null, selected: null, showAll: 0, progress: null, message: "", job: null, epoch: -1, error: null };
  let lastKey = null, autoAttempt = null, runningEpoch = null, queuedEpoch = null;
  const labelOf = (run, ids) => ids.map((id) => run.action_labels?.[id] ?? id).join(" + ");

  function actionLabel(result, id) { return result.action_labels?.[id] ?? id; }
  const staleNow = () => state.result && api.epoch() !== state.epoch;

  async function run(restrict, { automatic = false } = {}) {
    if (state.status === "running") return;
    const epoch = api.epoch(); runningEpoch = epoch; autoAttempt = epoch;
    if(automatic){recoveryControlsOpen=false;const old=document.querySelector("#recoveryOptions");if(old)old.open=false;state.metric="buildings";state.view="restoration";}
    if (!automatic) { const dialog=document.querySelector("#impactDetailsDialog");if(dialog?.open)dialog.close(); }
    const controller = new AbortController(); state.job = controller; state.status = "running"; state.progress = { done: 0, total: 0, phase: "starting" }; state.message = ""; render(true);
    try {
      const result = await api.run({ metric: state.metric, signal: controller.signal, onProgress: (p) => { state.progress = p; renderProgress(); }, actionIds: restrict });
      if (epoch !== api.epoch() || controller.signal.aborted || result?.cancelled) { state.status = state.result && !staleNow() ? "done" : "idle"; state.message = "Analysis cancelled. Nothing was changed."; }
      else if (result?.error) { state.status = "error"; state.message = result.message ?? result.error; }
      else if (result?.status === "empty") { state.status = "idle"; state.result = null; }
      else { state.result = result; if(automatic&&!(result.current_loss_counts?.buildings>0)){state.metric=["services","responders","healthcare","food","fuel","zones","nodes"].find(m=>result.current_loss_counts?.[m]>0)??"buildings";} state.epoch = api.epoch(); state.status = "done"; state.view = result.interaction_coverage?.tested_pairs>0?state.view:"restoration"; state.mode = result.coverage.eligible_actions >= 2 && result.coverage.tested_pairs > 0 ? "pair" : "single"; state.selected = null; state.showAll = 0; state.message = ""; }
    } catch (error) { state.status = epoch===api.epoch()?"error":"idle"; state.message = epoch===api.epoch()?String(error.message ?? error):""; }
    state.job = null; runningEpoch = null;
    if(epoch!==api.epoch()) { state.status="idle"; state.message=""; }
    render(true);
  }
  function renderProgress() {
    const node = document.querySelector("#resilienceProgress"); if (!node) return;
    const { done, total, phase } = state.progress ?? {};
    node.textContent = phase === "pairs" ? `Testing pair ${done} of ${total}` : phase === "singles" ? `Testing single obstacle ${done} of ${total}` : "Preparing the analysis…";
    const bar = document.querySelector("#resilienceBar"); if (bar) { bar.max = Math.max(1, total || 1); bar.value = done || 0; }
  }
  async function openEvidence(candidate) {
    const result = state.result; if (!result || staleNow()) return;
    if (state.evidenceBusy) return; // one open request at a time; the busy button is the only control disabled
    state.selected = candidate.candidate_id; state.scroll = api.scrollTop();
    const metric = state.metric, token = Symbol(); state.evidenceToken = token; state.evidenceBusy = candidate.candidate_id; state.message = ""; render(true);
    let ev, failure = null;
    try { ev = await api.evidence({ analysis_id: result.analysis_id, candidate_id: candidate.candidate_id, metric }); } catch (error) { failure = String(error?.message ?? error); }
    if (state.evidenceToken === token) state.evidenceBusy = null;
    if (state.evidenceToken !== token || state.metric !== metric || state.result !== result || staleNow() || (api.isImpact && !api.isImpact())) { render(true); return; }
    if (failure) { state.message = "Evidence could not be opened (" + failure + "). Press Evidence to retry."; render(true); return; }
    if (ev?.cancelled) { state.message = "The scenario changed or the run is no longer available. Run the analysis again."; render(true); return; }
    if (ev?.error) { state.message = /unknown|no longer|evict|not found/i.test(ev.error) ? "This analysis is no longer stored (only the last three analyses are kept). Run it again. " + ev.error : ev.error; render(true); return; }
    if (ev?.available === false) { state.message = ev.reason ?? "Measure unavailable."; render(true); return; }
    render(true);
    api.showEvidence(ev, { back: () => { api.hideEvidence(); api.show("impact"); render(true); api.restoreScroll(state.scroll); document.querySelector(`[data-evidence-for="${CSS?.escape ? CSS.escape(candidate.candidate_id) : candidate.candidate_id}"]`)?.focus?.(); } });
  }
  function previewCandidate(candidate) {
    const ok = api.preview({ analysis_id: state.result.analysis_id, candidate_id: candidate.candidate_id, metric: state.metric });
    if (!ok) { state.message = "Preview unavailable: the scenario changed."; render(true); }
  }

  /* ---------- cards ---------- */
  function restorationCard(c, rank) {
    const m = c.metrics[state.metric], labels = labelOf(state.result, c.action_ids), many = c.action_ids.length > 1;
    const head = el("h3", { text: (many ? "If both were removed: " : "If removed: ") + c.action_ids.map(id=>actionLabel(state.result,id).replace(/^Closed: /,"")).join(" + ") });
    const kids = [head];
    if (m.available === false) kids.push(el("p", { class: "rs-unavailable", text: "Unavailable for this territory." }), el("p", { class: "muted small", text: m.reason ?? "" }));
    else {
      kids.push(el("p", { class: "rs-main" }, el("strong", { text: (m.recovered_count > 0 ? "+" : "") + num(m.recovered_count) }), " " + (m.recovered_count === 0 ? "No modeled change under this measure." : PHRASE[state.metric])));

      if(m.recovered_count>0 && Number.isFinite(m.remaining_loss_count)) {
        const total=m.recovered_count+m.remaining_loss_count;
        kids.push(el("div",{class:"impact-recovery-track",role:"img","aria-label":num(m.recovered_count)+" recovered, "+num(m.remaining_loss_count)+" still affected"},el("i",{style:"width:"+Math.min(100,100*m.recovered_count/Math.max(1,total))+"%"})),el("p",{class:"impact-section-note",text:m.remaining_loss_count===0?"All current losses under this measure would be recovered.":num(m.remaining_loss_count)+" would still lack access."}));
      }
      if(!many){
        const secondary=["buildings","services","responders","healthcare","food","fuel"].filter(key=>key!==state.metric&&c.metrics[key]?.available!==false&&c.metrics[key]?.recovered_count>0);
        if(secondary.length)kids.push(el("p",{class:"impact-section-note",text:"Other access restored"}),el("div",{class:"impact-recovery-secondary"},secondary.map(key=>el("div",{},el("span",{text:FRIENDLY[key]}),el("strong",{text:"+"+num(c.metrics[key].recovered_count)})))));
      }
      if (m.joint_extra > 0) kids.push(el("p", { class: "rs-joint" }, el("span", { "aria-hidden": "true", text: "⛓ " }), el("strong", { text: num(m.joint_extra) }), ` ${LOSS[state.metric]} regain access only together — neither removal alone is enough.`));
      else if (m.overlap_count > 0) kids.push(el("p", { class: "rs-note small", text: `Overlapping benefit: ${num(m.overlap_count)} are recovered by either action alone, so single results must not be added.` }));
      if (many && c.action_ids.length === 2) {
        // Singles come from the candidates of this very run for the exact action IDs (never from a global ranking).
        const single = (id) => state.result.candidates.find((x) => x.action_ids.length === 1 && x.action_ids[0] === id)?.metrics[state.metric];
        const [sa, sb] = c.action_ids.map(single), [la, lb] = c.action_ids.map((id) => actionLabel(state.result, id));
        if (sa && sb && sa.available !== false && sb.available !== false) {
          const rows = [[la.replace(/^Closed: /,"") + " alone", sa.recovered_count], [lb.replace(/^Closed: /,"") + " alone", sb.recovered_count], ["Both removed", m.recovered_count]], max = Math.max(1, ...rows.map((r) => r[1] ?? 0));
          kids.push(el("div", { class: "rs-bars", role: "list", "aria-label": "Recovered " + LOSS[state.metric] + ": each alone and together" }, rows.map(([label, value]) =>
            el("div", { class: "rs-bar"+(label==="Both removed"?" rs-bar-together":""), role: "listitem" }, el("span", { text: label }), el("b", { text: "+" + num(value) }), el("i", { style: `width:${(100 * (value ?? 0) / max).toFixed(1)}%` })))));
          if (state.result.coverage.eligible_actions > 2) kids.push(el("p", { class: "muted small", text: "Other active obstacles stay in force in all three cases." }));
        }
      }
      if (m.also_by_single) kids.push(el("p", { class: "rs-note small", text: "Also achieved by one of the two actions alone." }));
    }
    kids.push(el("div", { class: "rs-actions rs-one-action" },
      el("button", { type: "button", class: "rs-btn", "data-evidence-for": c.candidate_id, disabled: state.evidenceBusy === c.candidate_id, "aria-busy": state.evidenceBusy === c.candidate_id ? "true" : null, onclick: () => openEvidence(c), "aria-label": "Evidence for " + labels }, state.evidenceBusy === c.candidate_id ? "Opening…" : "Explore result")));
    return el("article", { class: "rs-card", dataset: { rank: String(rank), kind: c.kind } }, kids);
  }
  function interactionCard(p, rank) {
    const m = p.metrics[state.metric], labels = labelOf(state.result, p.action_ids);
    const [a, b] = p.action_ids.map((id) => actionLabel(state.result, id));
    const kids = [el("h3", { text: labels })];
    if (m.available === false) kids.push(el("p", { class: "rs-unavailable", text: "Unavailable for this territory." }), el("p", { class: "muted small", text: m.reason ?? "" }));
    else {
      const rows = [[a + " alone", m.a_increment], [b + " alone", m.b_increment], ["Both", m.both_increment]], max = Math.max(1, ...rows.map((r) => r[1]));
      kids.push(el("div", { class: "rs-bars", role: "list", "aria-label": "Additional " + LOSS[state.metric] + " losing access" }, rows.map(([label, value]) =>
        el("div", { class: "rs-bar", role: "listitem" }, el("span", { text: label }), el("b", { text: "+" + num(value) }), el("i", { style: `width:${(100 * value / max).toFixed(1)}%` })))));
      kids.push(m.combined_only > 0 ? el("p", { class: "rs-joint" }, el("span", { "aria-hidden": "true", text: "⛓ " }), el("strong", { text: num(m.combined_only) }), ` ${LOSS[state.metric]} only affected together`)
        : el("p", { class: "muted small", text: "No loss that appears only when both act together." }));
      advanced.push(el("p",{class:"muted small",text:`Combined effect: ${num(m.overlap)} members affected by either obstacle alone; ${num(m.background_loss)} already affected in the fixed background.`}));
    }
    kids.push(el("div", { class: "rs-actions rs-one-action" },
      el("button", { type: "button", class: "rs-btn", "data-evidence-for": p.candidate_id, disabled: state.evidenceBusy === p.candidate_id, "aria-busy": state.evidenceBusy === p.candidate_id ? "true" : null, onclick: () => openEvidence(p), "aria-label": "Evidence for " + labels }, state.evidenceBusy === p.candidate_id ? "Opening…" : "Explore result")));
    return el("article", { class: "rs-card", dataset: { rank: String(rank), kind: "interaction" } }, kids);
  }

  function resultsView() {
    const r = state.result, cov = r.coverage, icov = r.interaction_coverage, out = [];
    const controls = [];
    const metricOptions = METRIC_KEYS.map((m) => { const unavailable = r.current_loss_counts?.[m] == null; return el("option", { value: m, selected: m === state.metric, text: FRIENDLY[m] + (unavailable ? " (unavailable)" : "") }); });
    controls.push(el("div", { class: "rs-controls" },
      el("label", { for: "resMetric", class: "rs-label", text: "Measure" }),
      el("select", { id: "resMetric", onchange: (e) => { state.metric = e.target.value; state.showAll = 0; Object.assign(state.cmp, { token:null,busy:false,result: null, selected: null, members: [], relationship: null, message: "" }); render(true); } }, metricOptions)));
    if(cov.eligible_actions>=2){const current=state.view==="interaction"?"interaction":state.mode;
      controls.push(el("div",{class:"rs-controls"},el("label",{for:"resQuestion",class:"rs-label",text:"Compare"}),el("select",{id:"resQuestion",onchange:e=>{const mode=e.target.value;state.view=mode==="interaction"?"interaction":"restoration";if(mode!=="interaction")state.mode=mode;state.showAll=0;render(true);}},[["single","Remove one obstacle",false],["pair","Remove two obstacles",!cov.tested_pairs],["interaction","Combined disruption",!icov?.tested_pairs]].map(([value,text,disabled])=>el("option",{value,text,disabled,selected:current===value})))));
    }
    const covText = state.view === "interaction" ? icov : cov;
    advanced.push(el("p", { class: "rs-scope muted small", text: `${num(cov.eligible_actions)} obstacle${cov.eligible_actions === 1 ? "" : "s"}` + (cov.eligible_actions > 1 ? ` · ${num(covText.tested_pairs)} of ${num(covText.eligible_pairs)} pairs tested${covText.exhaustive ? "" : ", not exhaustive"}` : "") + "" }));
    if (!covText.exhaustive && cov.eligible_actions > 1){out.push(el("p",{class:"rs-note small",text:"Best among tested options, not an exhaustive search."}));advanced.push(el("p", { class: "rs-note small", text: "Candidate rule: " + covText.selection_rule + ". Shortlist measure: " + FRIENDLY[r.metric] + ". No global best is claimed." }));}
    let rows, empty = "";
    if (state.view === "interaction") {
      rows = rankInteractions({ pairs: r.pairs }, state.metric);
      if (rows.length && rows.every((p) => (p.metrics[state.metric]?.combined_only ?? 0) === 0 && p.metrics[state.metric]?.available !== false)) empty = "No combined-only loss among the tested pairs. That is a legitimate result, not a missing one.";
    } else {
      rows = rankCandidates(r.candidates, state.metric, { actionCount: state.mode === "pair" && cov.tested_pairs > 0 ? 2 : 1 });
    }
    const idx=Math.min(state.showAll,Math.max(0,rows.length-1)),candidate=rows[idx];
    if(candidate)out.push(el("div",{class:"rs-list"},state.view==="interaction"?interactionCard(candidate,idx+1):restorationCard(candidate,idx+1)));
    else out.push(el("p",{class:"muted",text:"No tested option is available for this question."}));
    if(rows.length>1)controls.push(el("div",{class:"rs-controls"},el("label",{for:"resCandidate",class:"rs-label",text:"Other options"}),el("select",{id:"resCandidate",onchange:e=>{state.showAll=Number(e.target.value);render(true);}},rows.map((c,i)=>el("option",{value:String(i),selected:i===idx,text:(i===0?"Best tested · ":"")+labelOf(r,c.action_ids).replaceAll("Closed: ","")})))));
    if(controls.length){
      const disclosure=el("details",{class:"impact-recovery-controls",id:"recoveryOptions",open:recoveryControlsOpen,ontoggle:e=>{if(e.currentTarget.isConnected)recoveryControlsOpen=e.currentTarget.open;}},el("summary",{text:"Compare other measures & options"}),controls);
      out.push(disclosure);
    }
    for (const w of r.warnings ?? []) if (!/not exhaustive/.test(w) && !/No combined-only/.test(w)) advanced.push(el("p", { class: "rs-note small", text: w }));
    if (r.ledger?.status !== "verified") out.push(el("p", { class: "rs-note small", text: "Native Relate evidence is unavailable for this run (" + (r.ledger?.status ?? "not recorded") + "). Counts above are exact engine results." }));
    advanced.push(el("p", { class: "muted small rs-disclaimer", text: "Road-access analysis: counts mapped features that regain or lose directed road access to model exits (or to the mapped service named by the measure); rail, port and air links are not part of these counts. Modeled accessibility under hypothetical changes, not a plan or a prediction. Removing an obstacle here is a model edit, not something that can be physically carried out. Results live in this tab only; the last three analyses are kept." }));
    const resultActions=el("div",{class:"rs-result-actions"},el("button", { type: "button", class: "rs-btn", onclick: () => run(), text: "Run again" }));
    const technical=el("section",{class:"rs-more"},el("h3",{text:"Analysis details"}),el("p",{class:"muted small",text:`Runtime: ${r.performance?.total_ms??"Unavailable"} ms · ${r.performance?.variants_computed??"Unavailable"} modeled variants.`}));
    if (api.exportJson) technical.append(el("button", { type: "button", class: "rs-btn", onclick: () => { const data = api.exportJson(state.result.analysis_id, state.metric); if (!data) { state.message = "This analysis is no longer available. Run it again."; render(true); return; } const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })), a = document.createElement("a"); a.href = url; a.download = `egress-resilience-${data.analysis_id}.json`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }, text: "Export JSON" }));
    advanced.push(resultActions,technical);return out;
  }


  /* ---------- Recent analyses and their relational comparison (R06) ---------- */
  const cmpTime = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
  const KIND_TEXT = { restoration_single: "Remove one", restoration_pair: "Remove both", interaction_pair: "Combined effect" };
  const sortRuns = (saved, ids) => ids.map((id) => saved.find((r) => r.id === id)).filter(Boolean).sort((a, b) => a.seq - b.seq);
  async function runComparison(extra = {}) {
    const c = state.cmp, saved = api.saved?.() ?? [], [a, b] = sortRuns(saved, c.pick);
    if (!a || !b || c.busy) return;
    const metric=state.metric, token=Symbol();c.token=token;
    c.busy = true; c.message = ""; render(true);
    try {
      const r = await api.compare({ run_a: a.id, run_b: b.id, metric, ...extra });
      if(c.token!==token||state.metric!==metric||!a||!b||!c.pick.includes(a.id)||!c.pick.includes(b.id)){if(c.token===token)c.busy=false;render(true);return;}
      if (r?.error && !r.matches) { c.result = null; c.message = r.error; } else { c.result = r; c.message = r?.error ?? ""; }
    } catch (error) { if(c.token!==token)return;c.message = "The comparison could not run (" + String(error?.message ?? error) + ")."; }
    if(c.token===token)c.busy = false; render(true);
  }
  async function selectPair(match) {
    const c = state.cmp; c.selected = match; c.relationship = null; c.part = "common"; c.members = []; c.page = 0;
    await runComparison({ candidate_a: match.a_candidate, candidate_b: match.b_candidate });
  }
  async function showPart(relationship, part, page = 0) {
    const c = state.cmp; c.relationship = relationship; c.part = part; c.page = page; if (!page) c.members = [];
    await runComparison({ candidate_a: c.selected.a_candidate, candidate_b: c.selected.b_candidate, relationship, part, page });
    const result=c.result?.selection?.members;if(!result||result.relationship!==relationship||result.part!==part||result.page!==page)return;
    const rows = result.rows??[]; c.members = page ? [...new Map([...c.members,...rows].map(r=>[r.id,r])).values()] : rows; render(true);
  }
  const figure = (side) => (side.available ? num(side.value) : "Unavailable");
  function membershipPanel(sel) {
    const c = state.cmp, mem = sel.membership, out = [];
    if (mem.status !== "complete") return [el("p", { class: "rs-note small", role: "status", text: mem.message ?? "Exact membership is not available for this pair." })];
    for (const rel of mem.relations) {
      const title = rel.view === "joint" ? (sel.kind==="interaction_pair"?"Lost only together":"Regained only together") : sel.kind === "interaction_pair" ? "Additional loss" : "Regained";
      out.push(el("div", { class: "rs-cmp-rel" }, el("h4", { text: title }),
        el("p", { class: "rs-cmp-sets" }, el("span", { text: "In both " }), el("strong", { text: num(rel.common) }), el("span", { text: " · only earlier (A) " }), el("strong", { text: num(rel.only_a) }), el("span", { text: " · only later (B) " }), el("strong", { text: num(rel.only_b) })),
        el("p", { class: "muted small", text: `Checked natively: ${num(rel.common)} + ${num(rel.only_a)} = ${num(rel.total_a)} in A, ${num(rel.common)} + ${num(rel.only_b)} = ${num(rel.total_b)} in B.` }),
        el("div", { class: "rs-segment rs-cmp-parts", role: "group", "aria-label": "Show members: " + title, style: "grid-template-columns:repeat(3,1fr)" }, [["common", "In both"], ["only_a", "Only A"], ["only_b", "Only B"]].map(([part, label]) =>
          el("button", { type: "button", "aria-pressed": String(c.relationship === rel.relationship && c.part === part), disabled: c.busy, onclick: () => showPart(rel.relationship, part), text: label })))));
      if (c.relationship === rel.relationship && sel.members) {
        const total = sel.members.total ?? 0;
        out.push(el("ul", { class: "rs-cmp-members", "aria-label": "Members" }, c.members.map((m) => el("li", {}, el("span", { text: m.name || String(m.id) }), m.name && m.name !== String(m.id) ? el("span", { class: "muted small", text: " · " + m.id }) : null, m.source ? el("span", { class: "muted small", text: " · " + m.source }) : null))));
        if (!total) out.push(el("p", { class: "muted small", text: "No members in this part." }));
        else if (c.members.length < total) out.push(el("button", { type: "button", class: "rs-btn rs-wide", disabled: c.busy, onclick: () => showPart(rel.relationship, c.part, c.page + 1), text: `Show more (${num(c.members.length)} of ${num(total)})` }));
        else out.push(el("p", { class: "muted small", text: `${num(total)} of ${num(total)} shown.` }));
      }
    }
    return out;
  }
  function comparisonResult(r) {
    const c = state.cmp, out = [], [A, B] = r.runs;
    out.push(el("p", { class: r.same_scenario ? "muted small" : "rs-note small", text: (r.same_scenario ? "Same scenario. " : "Different scenarios. ") + r.note }));
    out.push(el("p", { class: "muted small", text: `Earlier (A): ${cmpTime(A.created_at)} · ${A.obstacles.length} obstacle${A.obstacles.length === 1 ? "" : "s"}. Later (B): ${cmpTime(B.created_at)} · ${B.obstacles.length} obstacle${B.obstacles.length === 1 ? "" : "s"}. Measure: ${FRIENDLY[r.metric]}.` }));
    if (!r.matches.length) { out.push(el("p", { class: "rs-note small", text: r.comparison_note })); return out; }
    const known=r.matches.filter(m=>m.change!=null),changed=known.filter(m=>m.change!==0);out.push(el("p",{class:"rs-note small",text:!known.length?"No comparable measured values.":changed.length?`${changed.length} of ${known.length} comparable candidates changed under ${FRIENDLY[r.metric]}. Inspect members to see which sites differ.`:`No count changes among ${known.length} comparable candidates. Equal counts do not prove identical members.`}));
    out.push(el("ul", { class: "rs-cmp-list", "aria-label": "Candidates present in both analyses" }, r.matches.slice(0, 8).map((m) => {
      const picked = c.selected?.a_candidate === m.a_candidate && c.selected?.b_candidate === m.b_candidate, usable = m.a.available && m.b.available;
      const change = m.change == null ? "" : ` (${m.change > 0 ? "+" : m.change < 0 ? "−" : "±"}${num(Math.abs(m.change))})`;
      return el("li", { class: "rs-cmp-item" + (picked ? " is-selected" : "") },
        el("strong", { text: (KIND_TEXT[m.kind] ?? m.kind) + " · " + m.label_a.replace(/^Closed: /, "") + (m.label_b !== m.label_a ? ` (B: ${m.label_b.replace(/^Closed: /, "")})` : "") }),
        el("span", { class: "small", text: `A ${figure(m.a)} → B ${figure(m.b)}${change}` }),
        el("button", { type: "button", class: "rs-btn", disabled: !usable || c.busy, "aria-pressed": String(picked), "aria-label": "Compare members of " + m.label_a, onclick: () => selectPair(m), text: usable ? (picked ? "Members shown" : "Compare members") : "Unavailable, not zero" }));
    })));
    if (r.matches.length > 8 || r.truncated) out.push(el("p", { class: "muted small", text: "Showing up to 8 matched candidates"+(r.truncated?" from the first 50 native matches.":".") }));
    if (r.selection) out.push(el("div", { class: "rs-cmp-selection" }, el("h4", { text: "Members of: " + r.selection.label_a.replace(/^Closed: /, "") }), ...membershipPanel(r.selection)));
    out.push(el("details", { class: "rs-more" }, el("summary", { text: "Native queries run" }), r.queries.map((x) => el("p", { class: "small muted", text: `${x.name} · ${x.row_count} row${x.row_count === 1 ? "" : "s"}${x.executed ? "" : " · not executed"}` }))));
    return out;
  }
  function recentSection() {
    const saved = api.saved?.() ?? [], c = state.cmp;
    if (!saved.length || !api.compare) return null;
    const valid=c.pick.filter((id) => saved.some((r) => r.id === id));if(valid.length!==c.pick.length){Object.assign(c,{pick:valid,token:null,busy:false,result:null,selected:null,members:[],message:"An earlier analysis is no longer stored."});}
    const items = saved.map((r) => {
      const picked = c.pick.includes(r.id), names = r.obstacles.slice(0, 3).join(", ") + (r.obstacles.length > 3 ? ` +${r.obstacles.length - 3}` : "");
      return el("li", { class: "rs-recent-item" }, el("label", {},
        el("input", { type: "checkbox", checked: picked, disabled: (!picked && c.pick.length >= 2) || c.busy, onchange: (e) => { c.pick = e.target.checked ? [...c.pick, r.id] : c.pick.filter((id) => id !== r.id); c.result = null; c.selected = null; c.message = ""; render(true); } }),
        el("span", {}, el("strong", { text: (r.scenario_label??"Analysis")+" · "+cmpTime(r.created_at) + " · " + r.obstacles.length + " obstacle" + (r.obstacles.length === 1 ? "" : "s") }), el("span", { class: "muted small", text: " · " + names + " · " + num(r.tested) + " candidates tested · " + (r.current ? "current scenario" : "earlier scenario") }))));
    });
    const kids = [el("summary", { text: `Recent analyses (${saved.length}/3 in this tab)` }),
      el("p", { class: "muted small", text: "Kept only in this browser tab, the last three. Pick two analyses of the same dataset to compare one measure; sets are compared exactly in Relate, never estimated." }),
      el("ul", { class: "rs-recent-list" }, items)];
    if (saved.length < 2) kids.push(el("p", { class: "muted small", text: "Run a second analysis (for example after changing the obstacles) to compare." }));
    else kids.push(el("button", { type: "button", class: "rs-btn rs-wide", disabled: c.pick.length !== 2 || c.busy, "aria-busy": c.busy ? "true" : null, onclick: () => { c.selected = null; runComparison(); }, text: c.busy ? "Comparing…" : c.pick.length === 2 ? "Compare selected (" + FRIENDLY[state.metric] + ")" : "Select two analyses" }));
    if (c.message) kids.push(el("p", { class: "rs-note small", role: "status", text: c.message }));
    if (c.result) kids.push(el("div", { class: "rs-cmp-result", "aria-live": "polite" }, comparisonResult(c.result)));
    return el("section", { class: "rs-more rs-recent" }, el("h3",{text:"Recent analyses"}),kids.slice(1));
  }
  /* ---------- state machine ---------- */
  function render(force = false) {
    if (!body) return;
    const count = api.activeCount(), stale = staleNow(), epoch = api.epoch();
    const visible = api.isImpact ? api.isImpact() : false;
    if(state.status==="running" && runningEpoch!==epoch)state.job?.abort();
    if(visible && count>0 && state.status!=="running" && (!state.result || stale) && autoAttempt!==epoch && queuedEpoch!==epoch){
      queuedEpoch=epoch;
      queueMicrotask(()=>{if(queuedEpoch===epoch)queuedEpoch=null;if(api.epoch()===epoch && api.activeCount()>0 && api.isImpact?.() && state.status!=="running" && autoAttempt!==epoch)run(undefined,{automatic:true});});
    }
    const key = JSON.stringify([api.epoch(), count, state.status, state.view, state.metric, state.mode, state.showAll, state.message, stale, state.result?.analysis_id, state.selected, state.evidenceBusy, JSON.stringify(api.saved?.().map((r) => [r.id, r.current]) ?? []), JSON.stringify(state.cmp)]);
    if (!force && key === lastKey) return; lastKey = key;
    const previousOptions=body.querySelector("#recoveryOptions");if(previousOptions)recoveryControlsOpen=previousOptions.open;
    const kids = [];advanced=[];
    if (state.status === "running") {
      kids.push(el("div", { class: "rs-progress", role: "status" }, el("progress", { id: "resilienceBar", max: 1, value: 0, "aria-label": "Analysis progress" }), el("p", { id: "resilienceProgress", text: "Calculating recovery for this scenario…" })));
    } else if (count === 0) {
      kids.push(el("p", { class: "rs-empty", text: "No active obstacles to remove in this scenario." }));
    } else if (!state.result || stale) {
      if(autoAttempt===epoch && state.status!=="running")kids.push(el("p",{class:"rs-note",text:"Recovery could not be calculated."}),el("button",{type:"button",class:"rs-btn",onclick:()=>run(),text:"Retry calculation"}));
      else kids.push(el("p",{class:"muted",role:"status",text:"Calculating recovery for this scenario…"}));

    } else kids.push(...resultsView());
    if (state.status !== "running") { const recent = recentSection(); if (recent) advanced.push(recent); }
    if (state.message) kids.push(el("p", { class: "rs-note", role: "status", text: state.message }));
    if (count > 12 && state.status !== "running" && api.activeActions) {
      const choices = api.activeActions();
      const select = el("select", { multiple: true, size: 5, "aria-label": "Choose up to 12 active obstacles", style: "width:100%;min-height:44px" }, choices.map((a) => el("option", { value: a.id, text: a.label })));
      advanced.push(el("section", { class: "rs-more" }, el("h3", { text: "Choose another obstacle subset" }), el("p", { class: "muted small", text: "Select 1–12 active obstacles. All others stay in force." }), select, el("button", { class: "rs-btn", type: "button", text: "Analyze selected obstacles", onclick: () => { const ids = [...select.selectedOptions].map((o) => o.value); if (ids.length < 1 || ids.length > 12) { state.message = "Choose 1–12 obstacles."; render(true); return; } run(ids); } })));
    }
    body.replaceChildren(...kids);
    if(toolsBody){toolsBody.replaceChildren(...advanced);document.querySelector("#impactAnalysisTools").hidden=!advanced.length;}
  }
  function invalidate() { if (state.result && staleNow()) { state.job?.abort(); } render(); }
  return { render, invalidate, state, run, openEvidence };
}

/* ---------- Graph evidence: focused subgraph, never the full graph ---------- */
export function renderEvidence(container, ev, { back, focus, page, copy, preview, setView, selected = null, notice = "", backLabel = "Back to the analysis" }) {
  const W = 360, node = (x, y, w, h, label, cls, extra = {}) => sv("g", { class: "ev-node " + cls, tabindex: extra.entity ? 0 : -1, role: extra.entity ? "button" : "img", "aria-label": extra.aria ?? label, ...(extra.entity ? { "data-kind": extra.entity.kind, "data-id": extra.entity.id } : {}) }, sv("title", {}, extra.aria ?? label),
    extra.entity ? sv("rect", { x: x - 2, y: y - Math.max(0, (44 - h) / 2), width: w + 4, height: Math.max(h, 44), class: "ev-hit", fill: "transparent" }) : null, sv("rect", { x, y, width: w, height: h, rx: 10 }), sv("text", { x: x + w / 2, y: y + h / 2 + 4, "text-anchor": "middle" }, label.length > Math.floor(w / 7) ? label.slice(0, Math.floor(w / 7) - 1) + "…" : label));
  const kids = [], sites = ev.members?.rows ?? [], actions = ev.action_ids ?? [];
  kids.push(el("div", { class: "ev-head" }, el("h2", { id: "evTitle", text: "Result details" }), el("button", { type: "button", class: "rs-btn ev-close", onclick: back, "aria-label": backLabel, text: "×" })));
  kids.push(el("p", { class: "ev-sub", text: `${ev.action_labels.join(" + ")} · ${({ buildings: "Buildings", nodes: "Road nodes", services: "Service sites", responders: "Responder access", healthcare: "Healthcare access", food: "Food access", fuel: "Fuel access", zones: "Census zones" })[ev.metric]}` }));
  const c = ev.counts;
  if (ev.available === false || !c) { kids.push(el("p", {class:"rs-note",text:ev.reason ?? "Unavailable"})); container.replaceChildren(...kids); return; }
  const headline = ev.kind === "interaction" ? `${num(c.combined_only)} only affected together` : `${num(c.recovered_count)} regain access` + (ev.kind==="pair"&&c.joint_extra>0?` · ${num(c.joint_extra)} only together`:"");
  kids.push(el("p", { class: "ev-headline" }, el("strong", { text: headline }), el("span", { class: "muted", text: " · modeled" })));
  const description=ev.kind==="interaction"?`${num(c.both_increment)} ${LOSS[ev.metric]} are affected with both obstacles active. “Only together” compares that result with each obstacle alone.`:ev.kind==="pair"?`Removing both obstacles changes ${metricContext[ev.metric]}. “Only together” means neither removal alone is sufficient for those members.`:`Removing this obstacle changes ${metricContext[ev.metric]}.`;
  kids.push(el("p",{class:"ev-explanation",text:description+" Other active obstacles stay fixed."}));
  if(preview)kids.push(el("button",{type:"button",class:"rs-btn ev-preview",onclick:preview,text:"Preview on map"}));
  if (!ev.members) { kids.push(el("p", { class: "rs-note", text: ev.limitations })); container.replaceChildren(...kids); return; }
  // layout rows
  let y = 8; const parts = [], cx = W / 2;
  const cand = node(cx - 110, y, 220, 34, (ev.kind === "interaction" ? "Combined effect" : ev.kind === "pair" ? "Both removed" : "Removed") + " · " + (ev.view === "joint" ? "only together" : ev.kind === "interaction" ? "additional loss" : "recovered"), "ev-cand");
  parts.push(cand); const candBottom = y + 34; y += 34 + 34;
  const aW = actions.length > 1 ? 168 : 220, aXs = actions.length > 1 ? [8, W - 8 - aW] : [cx - aW / 2], actionCenters = [];
  actions.forEach((id, i) => { const label = ev.action_labels[i] ?? id; parts.push(node(aXs[i], y, aW, 38, label.replace(/^Closed: /, ""), "ev-action", { entity: { kind: "hazard", id }, aria: "Obstacle: " + label })); actionCenters.push(aXs[i] + aW / 2); });
  const aTop = y, aBottom = y + 38; y += 38 + 34;
  const segsByAction = ev.action_segments ?? {}, segCenters = [];
  actions.forEach((id, i) => { const segs = segsByAction[id]?.rows ?? [], tot = segsByAction[id]?.total ?? 0, per = actions.length > 1 ? 1 : 2, shown = segs.slice(0, per);
    shown.forEach((s, j) => { const w = actions.length > 1 ? 168 : 105, x = actions.length > 1 ? aXs[i] : cx - 110 + j * 115; parts.push(node(x, y + (actions.length > 1 ? 0 : 0), w, 30, s.road_label??"Blocked road", "ev-seg", { entity: { kind: "segment", id: s.segment }, aria: "Blocked road: "+(s.road_label??"Unnamed road") })); segCenters.push([id, x + w / 2]); });
    if (tot > shown.length) parts.push(node(actions.length > 1 ? aXs[i] : cx - 110 + shown.length * 115, y + (actions.length > 1 ? 36 : 0), actions.length > 1 ? 168 : 105, 28, "Other closed roads", "ev-more")); });
  const segBottom = y + (actions.length > 1 ? 64 : 30); y = segBottom + 44;
  const accessRows = (ev.queries??[]).find((q) => q.query?.startsWith("access_page_"))?.rows ?? [];
  const shownSiteIds = new Set(sites.slice(0,5).map(s=>s.id));
  const juncs = [...new Set(accessRows.filter(r=>shownSiteIds.has(r.site)).map((r) => r.access_node).filter((v) => v != null))].slice(0, 3);
  const junctionY = y;
  if (juncs.length) { juncs.forEach((j, i) => parts.push(node(8 + i * 116, y, 108, 30, ev.access_labels?.[String(j)]??"Access road", "ev-junction", { entity: { kind: "junction", id: String(j) }, aria: "Access road: "+(ev.access_labels?.[String(j)]??"Unnamed road") }))); y += 30 + 30; }
  const shownSites = sites.slice(0, 5), siteY=y;
  shownSites.forEach((s, i) => { parts.unshift(); parts.push(node(8 + (i % 2) * 176, y + Math.floor(i / 2) * 38, 168, 32, s.display_name??s.name, "ev-site", { entity: { kind: s.kind, id: s.id }, aria: (s.kind === "asset" ? "Site " : s.kind === "zone" ? "Census zone " : "Road node ") + (s.display_name??s.name) })); });
  y += Math.ceil(shownSites.length / 2) * 38 + 14;
  const H = y + 6;
  const edges = [];
  actionCenters.forEach((x) => { edges.push(sv("path", { d: `M${cx} ${candBottom} C${cx} ${candBottom + 18} ${x} ${aTop - 18} ${x} ${aTop}`, class: "ev-edge ev-mapped" })); });
  segCenters.forEach(([id, x]) => { const ai = actions.indexOf(id); edges.push(sv("path", { d: `M${actionCenters[ai]} ${aBottom} L${x} ${aBottom + 34}`, class: "ev-edge ev-mapped" })); });
  accessRows.forEach(r=>{const j=juncs.indexOf(r.access_node),i=shownSites.findIndex(s=>s.id===r.site);if(j<0||i<0)return;const x=62+j*116, sx=92+(i%2)*176, sy=siteY+Math.floor(i/2)*38;edges.push(sv("path",{d:`M${x} ${junctionY+30} C${x} ${junctionY+45} ${sx} ${sy-12} ${sx} ${sy}`,class:"ev-edge ev-mapped"}));});
  const note = sv("text", { x: cx, y: segBottom + 26, "text-anchor": "middle", class: "ev-note" }, "tested reachability, not a mapped link");
  const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, class: "ev-svg", role: "group", "aria-labelledby": "evTitle", focusable: "false" }, sv("g", {}, edges), sv("g", {}, parts), note);
  const diagramStart=kids.length;
  kids.push(el("h3",{text:"How the obstacles connect to the result"}),el("div", { class: "ev-graph" }, svg));
  kids.push(el("p", { class: "ev-legend small muted", text: "Solid lines link the evaluated candidate to its actions and the mapped roads they close. The effect on " + metricContext[ev.metric] + " is modeled through directed reachability. " + (ev.kind === "interaction" ? "Other active obstacles remain fixed; " + (ev.view === "joint" ? "only-together members lose access only when both selected actions are active." : "members listed lose access when both selected actions are active; some also lose it with one alone.") : (ev.view === "joint" ? "Selected actions are removed in the variant; only-together members regain access only when both are removed." : "Selected actions are removed in the variant; members listed regain access, some of them with one action alone.") + " All other obstacles stay active.") }));
  const diagramEnd=kids.length;
  // members list with provenance
  // View filter: both lists are exact; the default for a pair with a joint-only share is "only together" and the full list stays one tap away.
  const jointN = ev.kind === "interaction" ? c.combined_only : ev.kind === "pair" ? c.joint_extra : 0, allN = ev.kind === "interaction" ? c.both_increment : c.recovered_count;
  if (ev.kind !== "single" && setView && (jointN > 0 || allN > 0)) kids.push(el("div", { class: "rs-segment ev-views", role: "group", "aria-label": "Members shown" },
    el("button", { type: "button", "aria-pressed": String(ev.view === "all"), onclick: () => setView("all"), text: `${ev.kind === "interaction" ? "All additional losses" : "All recovered"} (${num(allN)})` }),
    el("button", { type: "button", "aria-pressed": String(ev.view === "joint"), onclick: () => setView("joint"), text: `Only together (${num(jointN)})` })));
  const listName = ev.view === "joint" ? "only together" : ev.kind === "interaction" ? "additional losses" : "recovered";
  const from = ev.member_total ? ev.page * 10 + 1 : 0, to = Math.min(ev.member_total, ev.page * 10 + sites.length);
  kids.push(el("p", { class: "muted small ev-range", text: ev.member_total ? `Showing ${num(from)}–${num(to)} of ${num(ev.member_total)} distinct ${ev.metric === "nodes" ? "road nodes" : ev.metric === "zones" ? "census zones" : "mapped members"}.` : "No members." }));
  const KIND = { asset: "Mapped site", zone: "Census zone", junction: "Road node", segment: "Closed road", hazard: "Obstacle" };
  const relation = ev.kind === "interaction" ? (ev.view === "joint" ? "Loses access only when both obstacles are active" : "Loses access when both obstacles are active") : ev.view === "joint" ? "Regains access only when both obstacles are removed" : ev.kind === "pair" ? "Regains access when both obstacles are removed" : "Regains access when the obstacle is removed";
  const detail = el("div", { class: "ev-detail", id: "evDetail", role: "region", "aria-live": "polite", "aria-label": "Selected item", hidden: true });
  let current = null;
  const select = (target, name, extra = []) => {
    current = target;
    const rel = target.kind === "hazard" ? "One of the obstacles in this candidate" : target.kind === "segment" ? "Road closed by the obstacle (mapped relationship)" : target.kind === "junction" ? ((ev.action_segments && actions.some(id=>(ev.action_segments[id]?.junctions??[]).some(j=>String(j)===String(target.id)))) ? "Road node blocked by a selected obstacle (modeled closure)" : sites.some(s=>s.kind==="junction"&&String(s.id)===String(target.id))?relation:"Mapped road access node") : relation;
    detail.hidden = false;
    detail.replaceChildren(el("h4", { text: name }), el("p", { class: "small muted", text: `${KIND[target.kind] ?? target.kind} · ${rel}` }), ...extra,
      el("details",{class:"rs-more"},el("summary",{text:"Source identifier"}),el("p",{class:"small muted",text:String(target.id)})),
      el("div", { class: "rs-actions" }, el("button", { type: "button", class: "rs-btn", onclick: () => focus(target, { selection: { ...target, name }, scroll: container.scrollTop }), "aria-label": "Show on map: " + name, text: "Show on map" }),
        el("button", { type: "button", class: "rs-btn", onclick: () => { current = null; detail.hidden = true; detail.replaceChildren(); }, text: "Close" })));
    container.querySelectorAll?.(".ev-link,.ev-node").forEach((n) => n.removeAttribute("data-selected"));
  };
  const accessText = (s) => { const nodes = [...new Set(accessRows.filter((r) => r.site === s.id).map((r) => r.access_node))]; return nodes.length ? el("p", { class: "small", text: "Mapped road access: " + [...new Set(nodes.map(j=>ev.access_labels?.[String(j)]??"Unnamed road"))].join(", ") }) : null; };
  const sourceText=s=>{const names=[...new Set(accessRows.filter(r=>r.site===s.id).map(r=>r.source).filter(Boolean))];return names.length?" · source: "+names.join(", "):s.source_id?" · source ID: "+s.source_id:"";};
  const memberList=el("ul", { class: "ev-members" }, sites.map((s) => el("li", {}, el("button", { type: "button", class: "ev-link", "data-member": s.id, onclick: () => select({ kind: s.kind, id: s.id }, s.display_name??s.name, [s.category ? el("p", { class: "small", text: "Category: " + s.category.replaceAll("_", " ") }) : null, accessText(s),sourceText(s)?el("p",{class:"small muted",text:sourceText(s).replace(/^ · /,"")}):null,s.population_context!=null?el("p",{class:"small muted",text:num(s.population_context)+" residents in the whole census area (context, not people isolated)"}):null]), text: s.display_name??s.name }),
    s.category&&s.category!=="building" ? el("span", { class: "muted small", text: " · " + s.category.replaceAll("_", " ") }) : null)));
  // Provenance is still available in the selected member and the executed query tables.
  kids.push(el("div", { class: "ev-pager", tabindex:-1 }, el("button", { type: "button", class: "rs-btn", "data-page-control":"previous", disabled: ev.page === 0, onclick: () => page(ev.page - 1), text: "Previous" }), el("span", { class: "muted small", role:"status", text: `Page ${ev.page + 1} of ${Math.max(1, Math.ceil(ev.member_total / 10))}` }), el("button", { type: "button", class: "rs-btn", "data-page-control":"next", disabled: !ev.members.truncated || ev.page >= 1999, onclick: () => page(ev.page + 1), text: "Next" })),memberList);
  const memberPane=el("details",{class:"rs-more ev-member-pane","data-ev-section":"members",open:!!selected},el("summary",{text:"Inspect affected members"}),kids.slice(diagramEnd));
  const workspace=el("div",{class:"ev-workspace"},el("section",{"aria-label":"Dependency diagram"},kids.slice(diagramStart,diagramEnd)),el("section",{"aria-label":"Exact result members"},memberPane,detail));kids.splice(diagramStart,kids.length-diagramStart,workspace);
  const technicalStart=kids.length;
  for(const [i,w] of (ev.witnesses?.length?ev.witnesses:ev.witness?[ev.witness]:[]).entries())kids.push(el("details",{class:"rs-more"},el("summary",{text:"Example path"+(ev.kind==="interaction"?" · variant "+(i+1):"")}),el("p",{class:"small",text:w.variant??"Selected variant"}),el("p",{class:"small muted",text:w.available?`${w.kind.replaceAll("_"," ")} for ${ev.witness_member}: ${num(w.metres)} m of road. Verified on original arcs. ${w.note}`:"No verified path: "+(w.reason??"unavailable")+". No unrelated route substituted."})));
  for(const id of actions){const js=ev.action_segments?.[id]?.junctions??[];if(js.length)kids.push(el("details",{class:"rs-more"},el("summary",{text:"Blocked junctions · "+num(js.length)}),el("ul",{class:"ev-members"},js.slice(0,10).map(j=>el("li",{},el("button",{type:"button",class:"ev-junction-link",onclick:()=>select({kind:"junction",id:String(j)},"Road node "+j),text:"Road node "+j})))),js.length>10?el("p",{class:"muted small",text:"First 10 of "+num(js.length)+" junctions."}):null));}
  if (ev.still_blocked_total != null) kids.push(el("p", { class: "rs-note small", text: `${num(ev.still_blocked_total)} one-way road records remain closed by obstacles not removed. Sample below, up to 25 blocker relationships; endpoint junction closures are separate.` }));
  kids.push(el("p", { class: "muted small", text: ev.limitations }));
  const technicalNotes=kids.splice(technicalStart);
  // raw Cypher and all numerical/provenance detail share one disclosure
  kids.push(el("details", { class: "ev-queries", "data-ev-section":"technical" }, el("summary", { text: "Technical evidence & sources" }),technicalNotes,
    (ev.queries??[]).map((q) => el("div", { class: "ev-query" },
      el("h4", { text: q.title }), el("p", { class: "small muted", text: `${q.executed ? "Executed" : q.error ? "Failed" : "Not executed"} · ${q.row_count} row${q.row_count === 1 ? "" : "s"} · ${q.elapsed_ms} ms · analysis ${ev.analysis_id}` }),
      el("pre", { class: "ev-cypher", text: q.cypher }), el("pre", { class: "ev-params", text: JSON.stringify(q.params) }),
      el("button", { type: "button", class: "rs-btn", onclick: async (e) => { const b = e.currentTarget, pre = b.previousSibling?.previousSibling; let ok = false; try { ok = (await copy(`${q.cypher}\n// parameters: ${JSON.stringify(q.params)}`)) !== false; } catch { ok = false; }
        b.textContent = ok ? "Copied" : "Copy blocked: text selected, press Ctrl/Cmd+C"; if (!ok && pre && window.getSelection) { const r = document.createRange(); r.selectNodeContents(pre); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); } setTimeout(() => { b.textContent = "Copy query with parameters"; }, 2500); }, text: "Copy query with parameters" }),
      q.rows?.length ? el("div", { class: "ev-table", tabindex: 0, role: "region", "aria-label": q.title }, el("table", {}, el("thead", {}, el("tr", {}, Object.keys(q.rows[0]).map((k) => el("th", { scope: "col", text: k })))), el("tbody", {}, q.rows.map((r) => el("tr", {}, Object.values(r).map((v) => el("td", { text: v == null ? "Unavailable / not applicable" : String(v) })))))) ) : el("p", { class: q.error ? "rs-note small" : "muted small", text: q.executed ? "No rows (an executed query that returned nothing)." : q.error ? "Query error: " + q.error + ". This is not a measured zero." : q.note ?? "Not executed. This is not a measured zero." })))));
  container.replaceChildren(...kids);
  // wire clicks in the SVG (obstacles focus the hazard on the map, sites focus the site)
  const nodes = svg.querySelectorAll ? [...svg.querySelectorAll("[data-kind]")] : [];
  nodes.forEach((n) => { const target = { kind: n.getAttribute("data-kind"), id: n.getAttribute("data-id") }, name = (n.getAttribute("aria-label") ?? target.id).replace(/^(Obstacle|Site|Census zone|Road node|Access road node|Blocked directed segment|Closed road): ?/, ""); const act = () => select(target, name); n.addEventListener("click", act); n.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); act(); } }); });
  if(nodes.length){const distinct=[...new Map(nodes.map(n=>[n.getAttribute("data-kind")+":"+n.getAttribute("data-id"),n])).values()];const accessible=el("details",{class:"rs-more ev-access-list","data-ev-section":"relationships"},el("summary",{text:"Inspect diagram relationships (list)"}),el("ul",{class:"ev-members"},distinct.map(n=>el("li",{},el("button",{type:"button",class:"ev-junction-link",onclick:()=>n.dispatchEvent(new Event("click")),text:n.getAttribute("aria-label")??n.getAttribute("data-id")})))));svg.parentElement.after(accessible);}
  if (notice) kids[0]?.after?.(el("p", { class: "rs-note small", role: "status", text: notice }));
  if (selected) { const m = sites.find((x) => x.id === selected.id && x.kind === selected.kind); const n = nodes.find((x) => x.getAttribute("data-id") === selected.id && x.getAttribute("data-kind") === selected.kind); if (m) select({ kind: m.kind, id: m.id }, m.display_name??m.name); else if (n) n.dispatchEvent?.(new Event("click")); else select({ kind: selected.kind, id: selected.id }, selected.name ?? selected.id); }
}
