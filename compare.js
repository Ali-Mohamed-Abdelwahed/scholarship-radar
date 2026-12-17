"use strict";
const cfg = window.RADAR_CONFIG || {};
const sb = (cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase)
  ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
const $ = (id) => document.getElementById(id);
function el(tag, cls, text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;}
const dateFmt = (v)=>{ if(!v) return "غير معلن"; const d=new Date(v); return isNaN(d)?"غير معلن":d.toLocaleDateString("ar-EG",{day:"numeric",month:"long",year:"numeric"}); };

async function load(){
  const box = $("compare");
  const ids = (new URLSearchParams(location.search).get("ids") || "")
    .split(",").map((v)=>Number(v.trim())).filter((v)=>Number.isInteger(v) && v > 0)
    .slice(0, 3);
  if (!sb || !ids.length) {
    box.replaceChildren(el("p","msg","لم تختر منحًا للمقارنة. ارجع إلى القائمة الرئيسية وفعّل «قارن» في بطاقتين أو ثلاث."));
    return;
  }
  const [sRes, cRes, reqRes, docRes] = await Promise.all([
    sb.from("public_scholarships").select("*").in("id", ids),
    sb.from("public_cycles").select("*").in("scholarship_id", ids).order("closes_on"),
    sb.from("public_requirements").select("tag,name,lead_days"),
    sb.from("public_scholarship_documents").select("scholarship_id,requirement_tag").in("scholarship_id", ids),
  ]);
  const byId = new Map((sRes.data || []).map((s)=>[Number(s.id), s]));
  const list = ids.map((id)=>byId.get(id)).filter(Boolean);
  if (!list.length) { box.replaceChildren(el("p","msg","لم نجد المنح المطلوبة.")); return; }
  const cycleOf = new Map();
  for (const c of cRes.data || []) {
    if (!cycleOf.has(Number(c.scholarship_id))) cycleOf.set(Number(c.scholarship_id), c);
  }
  const reqByTag = new Map((reqRes.data || []).map((r)=>[r.tag, r]));
  const docsOf = new Map();
  for (const d of docRes.data || []) {
    const arr = docsOf.get(Number(d.scholarship_id)) || [];
    arr.push(d.requirement_tag);
    docsOf.set(Number(d.scholarship_id), arr);
  }

  const table = el("table", "compare-table");
  const headRow = el("tr");
  headRow.append(el("th", "", ""));
  for (const s of list) {
    const th = el("th");
    const a = el("a", "", s.name || "منحة");
    a.href = `scholarship.html?id=${encodeURIComponent(s.id)}`;
    th.append(a);
    headRow.append(th);
  }
  const thead = el("thead"); thead.append(headRow); table.append(thead);

  const tbody = el("tbody");
  const row = (label, cells) => {
    const tr = el("tr");
    const labelCell = el("th", "compare-label", label); labelCell.scope = "row"; tr.append(labelCell);
    for (const cell of cells) {
      const td = el("td");
      if (cell instanceof Node) td.append(cell);
      else td.textContent = cell || "غير معلن";
      tr.append(td);
    }
    tbody.append(tr);
  };
  row("الدولة", list.map((s)=>s.country));
  row("المستوى", list.map((s)=>s.level));
  row("المجالات", list.map((s)=>s.fields));
  row("التمويل", list.map((s)=>s.funding_coverage || s.funding_type));
  row("آخر موعد للتقديم", list.map((s)=>{
    const c = cycleOf.get(Number(s.id));
    return c ? dateFmt(c.closes_at_effective || c.closes_on) : "غير معلن";
  }));
  row("حالة الموعد", list.map((s)=>{
    const c = cycleOf.get(Number(s.id));
    if (!c) return "لا توجد دورة منشورة";
    return c.status === "confirmed" ? "دورة مؤكدة" : "دورة متوقعة — لم تُعلن رسميًا بعد";
  }));
  row("المستندات المطلوبة", list.map((s)=>{
    const tags = docsOf.get(Number(s.id)) || [];
    if (!tags.length) return "لم تُربط مستندات منظمة بعد؛ راجع المصدر الرسمي.";
    const wrap = el("div");
    wrap.append(el("strong", "", `${tags.length} مستندًا`));
    const ul = el("ul", "compare-docs");
    for (const tag of tags) {
      const req = reqByTag.get(tag) || { name: tag };
      const guide = (window.REQUIREMENT_GUIDES || {})[tag];
      ul.append(el("li", "", guide ? `${guide.name} · ${req.name}` : req.name));
    }
    wrap.append(ul);
    return wrap;
  }));
  row("المصدر الرسمي", list.map((s)=>{
    if (!s.official_url) return "غير متاح";
    try {
      const u = new URL(s.official_url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "غير متاح";
      const a = el("a", "", "افتح المصدر الرسمي ↗");
      a.href = u.href; a.target = "_blank"; a.rel = "noopener noreferrer";
      return a;
    } catch { return "غير متاح"; }
  }));
  table.append(tbody);
  const scroller = el("div", "compare-scroll");
  scroller.append(table);
  const hint = el("p", "compare-hint", "مرّر الجدول أفقيًا لرؤية كل المنح؛ عمود الخصائص ثابت أثناء التمرير.");
  box.replaceChildren(hint, scroller);
}
load();
