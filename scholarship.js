"use strict";
const cfg = window.RADAR_CONFIG || {};
const sb = (cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase)
  ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
const $ = (id) => document.getElementById(id);
function el(tag, cls, text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;}
const dateFmt = (v)=>{ if(!v) return "غير معلن"; const d=new Date(v); return isNaN(d)?String(v):d.toLocaleDateString("ar-EG",{day:"numeric",month:"long",year:"numeric"}); };
let checks = {};
try { checks = JSON.parse(localStorage.getItem("radar-document-checks")||"{}"); } catch { checks = {}; }
function saveChecks(){ try{localStorage.setItem("radar-document-checks",JSON.stringify(checks));}catch{} }

async function load(){
  const box = $("detail");
  const id = new URLSearchParams(location.search).get("id");
  if(!sb || !id){ box.replaceChildren(el("p","msg","تعذر تحميل المنحة.")); return; }
  const [sRes,cRes,reqRes,docRes] = await Promise.all([
    sb.from("public_scholarships").select("*").eq("id",id).maybeSingle(),
    sb.from("public_cycles").select("*").eq("scholarship_id",id).order("closes_on"),
    sb.from("public_requirements").select("tag,name,lead_days"),
    sb.from("public_scholarship_documents").select("requirement_tag").eq("scholarship_id",id),
  ]);
  const s = sRes.data;
  if(!s){ box.replaceChildren(el("p","msg","لم نجد هذه المنحة.")); return; }
  const cycle = (cRes.data||[])[0] || null;
  const reqByTag = new Map((reqRes.data||[]).map(r=>[r.tag,r]));
  const tags = (docRes.data||[]).map(d=>d.requirement_tag);
  document.title = s.name + " — رادار المنح";

  const hero = el("section","detail-hero");
  hero.append(el("p","eyebrow",[s.country,s.level].filter(Boolean).join(" · ")));
  hero.append(el("h1","",s.name));
  if(s.provider) hero.append(el("p","",s.provider));
  const chips = el("div","chips");
  if(cycle) chips.append(el("span","chip "+(cycle.status==="confirmed"?"confirmed":"expected"),
    cycle.status==="confirmed"?"دورة مؤكدة":"دورة متوقعة — لم تُعلن رسميًا بعد"));
  if(cycle) chips.append(el("span","chip","آخر موعد: "+dateFmt(cycle.closes_at_effective||cycle.closes_on)));
  if(s.funding_coverage||s.funding_type) chips.append(el("span","chip",s.funding_coverage||s.funding_type));
  hero.append(chips);

  const progress = el("section","card");
  const doneCount = ()=>tags.filter(t=>checks[`${s.id}:${t}`]).length;
  const head = el("div","row"); head.append(el("h2","","تقدمك في هذه المنحة"));
  const count = el("b",""); head.append(count);
  const meter = el("div","meter"); const fill = el("i",""); meter.append(fill);
  const paint = ()=>{ const d=doneCount(); count.textContent = tags.length?`${d} من ${tags.length} مستندات جاهزة`:""; fill.style.width = tags.length?Math.round(d/tags.length*100)+"%":"0%"; };
  progress.append(head,meter);

  const prep = el("section","card");
  prep.append(el("h2","","كل ما تحتاج تجهيزه"));
  prep.append(el("p","muted","علّم على كل مستند تنتهي منه، وسيتحدث تقدمك تلقائيًا. اضغط «تفاصيل أكثر» لشرح أي طلب."));
  if(!tags.length) prep.append(el("p","","لم تُربط مستندات منظمة بهذه المنحة بعد؛ راجع المصدر الرسمي."));
  for(const tag of tags){
    const req = reqByTag.get(tag)||{name:tag,lead_days:0};
    const guide = (window.REQUIREMENT_GUIDES||{})[tag];
    const doc = el("div","doc");
    const label = el("label","");
    const check = document.createElement("input"); check.type="checkbox";
    const key = `${s.id}:${tag}`; check.checked = Boolean(checks[key]);
    check.addEventListener("change",()=>{ checks[key]=check.checked; saveChecks(); paint(); });
    const text = el("span","", guide ? `${guide.name} · ${req.name}` : req.name);
    const due = cycle && (cycle.closes_at_effective||cycle.closes_on)
      ? new Date(new Date(cycle.closes_at_effective||cycle.closes_on).getTime() - Number(req.lead_days||0)*864e5) : null;
    text.append(el("small","",`ابدأ قبل الموعد بـ${req.lead_days||0} يوم${due?` · تاريخ مقترح: ${dateFmt(due)}`:""}`));
    label.append(check,text); doc.append(label);
    if(guide){
      const more = el("button","more","تفاصيل أكثر ▾"); more.type="button";
      const g = el("div","guide hidden");
      const line=(b,t)=>{const p=el("p","");p.append(el("b","",b+" "));p.append(document.createTextNode(t));return p;};
      g.append(line("ما هو؟",guide.what), line("انتبه:",guide.warn), line("الوقت المعتاد:",guide.time));
      const specific = (window.SCHOLARSHIP_SPECIFIC||{})[s.slug]?.[tag];
      if (specific) { const sp = line("من المنحة نفسها:", specific); sp.className="specific"; g.append(sp); }
      more.addEventListener("click",()=>{ const open=g.classList.toggle("hidden"); more.textContent = open?"تفاصيل أكثر ▾":"تفاصيل أقل ▴"; });
      doc.append(more,g);
    }
    prep.append(doc);
  }

  const foot = el("section","card");
  foot.append(el("h2","","المصدر الرسمي"));
  foot.append(el("p","muted", cycle?.last_verified ? `آخر تحقق من المصدر: ${dateFmt(cycle.last_verified)}` : "تحقق دائمًا من المصدر الرسمي قبل التقديم."));
  if(s.official_url){
    try{ const u=new URL(s.official_url);
      if(u.protocol==="http:"||u.protocol==="https:"){
        const a=el("a","btn btn-gold","افتح المصدر الرسمي ↗"); a.href=u.href; a.target="_blank"; a.rel="noopener noreferrer";
        foot.append(a);
      } }catch{}
  }
  // Visual timeline: today -> deadline, with a marker per document start date
  let timeline = null;
  const deadlineRaw = cycle?.closes_at_effective || cycle?.closes_on;
  if (deadlineRaw && tags.length) {
    const deadline = new Date(deadlineRaw).getTime();
    const now = Date.now();
    const starts = tags.map((tag) => {
      const req = reqByTag.get(tag) || { name: tag, lead_days: 0 };
      const guide = (window.REQUIREMENT_GUIDES||{})[tag];
      return { tag, name: guide?.name || req.name, at: deadline - Number(req.lead_days||0)*864e5 };
    }).sort((a,b)=>a.at-b.at);
    const from = Math.min(now, starts[0].at);
    const span = Math.max(deadline - from, 864e5);
    timeline = el("section","card");
    timeline.append(el("h2","","الخط الزمني للتجهيز"));
    timeline.append(el("p","muted","كل علامة هي اليوم المقترح لبدء تجهيز مستند، والنهاية هي موعد الإغلاق."));
    const track = el("div","timeline");
    const fill = el("i","timeline-fill");
    fill.style.width = Math.min(100, Math.max(0,(now-from)/span*100)) + "%";
    track.append(fill);
    const today = el("span","timeline-today"); today.style.insetInlineStart = Math.min(100,Math.max(0,(now-from)/span*100)) + "%";
    today.title = "اليوم";
    track.append(today);
    for (const st of starts) {
      const dot = el("span","timeline-dot" + (checks[`${s.id}:${st.tag}`] ? " done" : st.at < now ? " late" : ""));
      dot.style.insetInlineStart = Math.min(100,Math.max(0,(st.at-from)/span*100)) + "%";
      dot.title = `${st.name} · ابدأ ${dateFmt(st.at)}`;
      track.append(dot);
    }
    timeline.append(track);
    const legend = el("div","timeline-legend");
    legend.append(el("span","","اليوم"), el("span","",`الإغلاق: ${dateFmt(deadline)}`));
    timeline.append(legend);
    const list = el("ul","timeline-list");
    for (const st of starts) {
      const li = el("li","",`${st.name} — ابدأ ${dateFmt(st.at)}${checks[`${s.id}:${st.tag}`] ? " ✓ جاهز" : st.at < now ? " · فات موعد بدئه المقترح" : ""}`);
      list.append(li);
    }
    timeline.append(list);
  }
  paint();
  box.replaceChildren(hero,progress,...(timeline?[timeline]:[]),prep,foot);
}
load();
