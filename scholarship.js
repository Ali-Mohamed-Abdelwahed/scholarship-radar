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
/* Shared documents: a document type checked once counts in every scholarship.
   Old per-scholarship keys ("<id>:<tag>") migrate to tag keys and are removed. */
(function migrateChecks(){
  let changed = false;
  for (const key of Object.keys(checks)) {
    const sep = key.indexOf(":");
    if (sep > 0) {
      const tag = key.slice(sep + 1);
      if (checks[key]) checks[tag] = true;
      delete checks[key];
      changed = true;
    }
  }
  if (changed) saveChecks();
})();
const docDone = (tag) => Boolean(checks[tag]);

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
  const doneCount = ()=>tags.filter(t=>docDone(t)).length;
  const head = el("div","row"); head.append(el("h2","","تقدمك في هذه المنحة"));
  const count = el("b",""); head.append(count);
  const meter = el("div","meter"); const fill = el("i",""); meter.append(fill);
  const paint = ()=>{ const d=doneCount(); count.textContent = tags.length?`${d} من ${tags.length} مستندات جاهزة`:""; fill.style.width = tags.length?Math.round(d/tags.length*100)+"%":"0%"; };
  progress.append(head,meter);

  const prep = el("section","card");
  prep.append(el("h2","","كل ما تحتاج تجهيزه"));
  prep.append(el("p","muted","علّم على كل مستند تنتهي منه، وسيتحدث تقدمك تلقائيًا. المستند الذي تجهّزه مرة يُحسب جاهزًا في كل المنح التي تطلبه. اضغط «تفاصيل أكثر» لشرح أي طلب."));
  if(!tags.length) prep.append(el("p","","لم تُربط مستندات منظمة بهذه المنحة بعد؛ راجع المصدر الرسمي."));
  for(const tag of tags){
    const req = reqByTag.get(tag)||{name:tag,lead_days:0};
    const guide = (window.REQUIREMENT_GUIDES||{})[tag];
    const doc = el("div","doc");
    const label = el("label","");
    const check = document.createElement("input"); check.type="checkbox";
    check.checked = docDone(tag);
    check.addEventListener("change",()=>{ checks[tag]=check.checked; saveChecks(); paint();
      const step=document.querySelector(`[data-timeline-tag="${CSS.escape(tag)}"]`);
      if(step){ step.classList.toggle("done",check.checked); const st=step.querySelector(".timeline-step-status"); if(st) st.textContent=check.checked?"✓ جاهز":(step.classList.contains("late")?"فات موعد بدئه المقترح":"قادم"); }
    });
    const text = el("span","", guide ? `${guide.name} · ${req.name}` : req.name);
    const due = cycle && (cycle.closes_at_effective||cycle.closes_on)
      ? new Date(new Date(cycle.closes_at_effective||cycle.closes_on).getTime() - Number(req.lead_days||0)*864e5) : null;
    text.append(el("small","",`ابدأ قبل الموعد بـ${req.lead_days||0} يوم${due?` · تاريخ مقترح: ${dateFmt(due)}`:""}`));
    label.append(check,text); doc.append(label);
    if(guide){
      const more = el("button","more","تفاصيل أكثر ▾"); more.type="button";
      const g = el("div","guide hidden");
      const line=(b,t)=>{const p=el("p","");p.append(el("b","",b+" "));p.append(document.createTextNode(t));return p;};
      const whatLine=line("ما هو؟",guide.what); whatLine.className="guide-what";
      const warnLine=line("انتبه:",guide.warn); warnLine.className="guide-warn";
      const timeLine=line("الوقت المعتاد:",guide.time); timeLine.className="guide-time";
      g.append(whatLine, warnLine, timeLine);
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
      return { tag, name: guide?.name || req.name, english: req.name || tag, at: deadline - Number(req.lead_days||0)*864e5 };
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
      const dot = el("span","timeline-dot" + (docDone(st.tag) ? " done" : st.at < now ? " late" : ""));
      dot.style.insetInlineStart = Math.min(100,Math.max(0,(st.at-from)/span*100)) + "%";
      dot.title = `${st.name} · ابدأ ${dateFmt(st.at)}`;
      track.append(dot);
    }
    const desktop = el("div","timeline-desktop");
    desktop.append(track);
    const legend = el("div","timeline-legend");
    legend.append(el("span","","اليوم"), el("span","",`الإغلاق: ${dateFmt(deadline)}`));
    desktop.append(legend);
    const list = el("ul","timeline-list");
    for (const st of starts) {
      const li = el("li","",`${st.name} — ابدأ ${dateFmt(st.at)}${docDone(st.tag) ? " ✓ جاهز" : st.at < now ? " · فات موعد بدئه المقترح" : ""}`);
      list.append(li);
    }
    desktop.append(list);
    timeline.append(desktop);
    // Mobile: fully vertical dated steps (today + documents + closing)
    const vertical = el("ol","timeline-vertical");
    const steps = [
      { at: now, kind: "today", title: "اليوم", detail: dateFmt(now), status: "أنت هنا" },
      ...starts.map((st) => ({ at: st.at, kind: "doc", tag: st.tag,
        title: `${st.name} · ${st.english}`,
        detail: `ابدأ التجهيز: ${dateFmt(st.at)}`,
        status: docDone(st.tag) ? "✓ جاهز" : st.at < now ? "فات موعد بدئه المقترح" : "قادم" })),
      { at: deadline, kind: "closing", title: "إغلاق التقديم", detail: dateFmt(deadline), status: "الموعد النهائي" },
    ].sort((a,b)=>a.at-b.at);
    for (const step of steps) {
      const li = el("li",`timeline-step ${step.kind}` + (step.tag && docDone(step.tag) ? " done" : step.tag && step.at < now ? " late" : ""));
      if (step.tag) li.dataset.timelineTag = step.tag;
      li.append(el("span","timeline-step-dot"), el("strong","",step.title),
        el("span","timeline-step-date",step.detail), el("span","timeline-step-status",step.status));
      vertical.append(li);
    }
    timeline.append(vertical);
  }
  // Private notes (this device only for now; no account column yet)
  const notes = el("section","card");
  notes.append(el("h2","","ملاحظاتك الخاصة"));
  notes.append(el("p","muted","اكتب ما تريد تذكّره عن هذه المنحة: روابط، أسماء، أفكار لخطاب الدافع. ملاحظاتك تُحفظ على هذا الجهاز فقط حاليًا، ولن تظهر على جهاز آخر."));
  let allNotes = {};
  try { allNotes = JSON.parse(localStorage.getItem("radar-notes")||"{}"); } catch { allNotes = {}; }
  const noteArea = document.createElement("textarea");
  noteArea.className = "notes-area"; noteArea.rows = 5; noteArea.maxLength = 5000;
  noteArea.placeholder = "مثال: أطلب خطاب التوصية من دكتور… قبل نهاية الشهر";
  noteArea.value = allNotes[s.id] || "";
  const noteRow = el("div","row");
  const noteSave = el("button","btn btn-gold","حفظ الملاحظات"); noteSave.type = "button";
  const noteMsg = el("p","msg"); noteMsg.setAttribute("role","status");
  noteSave.addEventListener("click",()=>{
    allNotes[s.id] = noteArea.value;
    try { localStorage.setItem("radar-notes", JSON.stringify(allNotes)); noteMsg.textContent = "حُفظت ملاحظاتك على هذا الجهاز."; }
    catch { noteMsg.textContent = "تعذر الحفظ على هذا الجهاز."; }
  });
  noteRow.append(noteSave);
  notes.append(noteArea, noteRow, noteMsg);

  // Calendar export (.ics): closing date + document start dates, all-day events
  let exportCard = null;
  if (deadlineRaw) {
    exportCard = el("section","card");
    exportCard.append(el("h2","","مواعيدك في تقويمك"));
    exportCard.append(el("p","muted","نزّل ملفًا فيه موعد إغلاق هذه المنحة وأيام بدء تجهيز كل مستند، وأضفه إلى تقويم هاتفك أو حاسوبك."));
    const btn = el("button","btn btn-gold","أضف المواعيد إلى تقويمك"); btn.type = "button";
    btn.addEventListener("click",()=>{
      const deadline = new Date(deadlineRaw);
      const esc = (t)=>String(t).replace(/\\/g,"\\\\").replace(/;/g,"\\;").replace(/,/g,"\\,").replace(/\n/g,"\\n");
      const day = (d)=>`${d.getFullYear()}${String(d.getMonth()+1).padStart(2,"0")}${String(d.getDate()).padStart(2,"0")}`;
      const stamp = new Date().toISOString().replace(/[-:]/g,"").split(".")[0] + "Z";
      const events = [{ at: deadline, title: `إغلاق التقديم: ${s.name}` }];
      for (const tag of tags) {
        const req = reqByTag.get(tag) || { name: tag, lead_days: 0 };
        const guide = (window.REQUIREMENT_GUIDES||{})[tag];
        events.push({ at: new Date(deadline.getTime() - Number(req.lead_days||0)*864e5),
          title: `ابدأ تجهيز ${guide?.name || req.name} — ${s.name}` });
      }
      const lines = ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Scholarship Radar//AR//EN","CALSCALE:GREGORIAN"];
      events.forEach((ev,i)=>{
        const end = new Date(ev.at.getTime() + 864e5);
        lines.push("BEGIN:VEVENT", `UID:radar-${s.id}-${i}@scholarship-radar`, `DTSTAMP:${stamp}`,
          `DTSTART;VALUE=DATE:${day(ev.at)}`, `DTEND;VALUE=DATE:${day(end)}`,
          `SUMMARY:${esc(ev.title)}`, "END:VEVENT");
      });
      lines.push("END:VCALENDAR");
      const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `scholarship-${s.id}-dates.ics`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(()=>URL.revokeObjectURL(a.href), 4000);
    });
    exportCard.append(btn);
  }

  paint();
  box.replaceChildren(hero,progress,...(timeline?[timeline]:[]),prep,...(exportCard?[exportCard]:[]),notes,foot);
}
load();
