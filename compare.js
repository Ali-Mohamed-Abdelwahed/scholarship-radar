"use strict";
const cfg = window.RADAR_CONFIG || {};
const configured = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey &&
  !String(cfg.supabaseAnonKey).startsWith("REPLACE_") && window.supabase &&
  typeof window.supabase.createClient === "function");
const sb = configured ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
const $ = (id) => document.getElementById(id);
function el(tag, cls, text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;}
const dateFmt = (v)=>{ if(!v) return "غير معلن"; const d=new Date(v); return isNaN(d)?"غير معلن":d.toLocaleDateString("ar-EG",{day:"numeric",month:"long",year:"numeric"}); };

async function load(){
  const box = $("compare");
  const ids = (new URLSearchParams(location.search).get("ids") || "")
    .split(",").map((v)=>Number(v.trim())).filter((v)=>Number.isInteger(v) && v > 0);
  const uniqueIds=[...new Set(ids)].slice(0,3);
  if (!sb || !uniqueIds.length) {
    box.replaceChildren(el("p","msg","لم تختر منحًا للمقارنة. ارجع إلى القائمة الرئيسية وفعّل «قارن» في بطاقتين أو ثلاث."));
    return;
  }
  let sRes,cRes,reqRes,docRes;
  try {
  [sRes, cRes, reqRes, docRes] = await Promise.all([
    sb.from("public_scholarships").select("id,name,country,level,fields,funding_type,funding_coverage,official_url").in("id", uniqueIds),
    sb.from("public_cycles").select("id,scholarship_id,status,closes_on,closes_at_effective,last_verified").in("scholarship_id", uniqueIds).order("closes_on"),
    sb.from("public_requirements").select("tag,name,lead_days"),
    sb.from("public_scholarship_documents").select("scholarship_id,requirement_tag").in("scholarship_id", uniqueIds),
  ]);
  const failed=[sRes,cRes,reqRes,docRes].find(r=>r.error);
  if(failed) throw failed.error;
  } catch(error) {
    console.error(error);
    const retry=el("button","btn btn-gold","حاول مرة أخرى"); retry.type="button";
    retry.addEventListener("click",load);
    box.replaceChildren(el("p","msg","تعذر تحميل المقارنة الآن. تحقق من اتصالك."),retry);
    return;
  }
  const byId = new Map((sRes.data || []).map((s)=>[Number(s.id), s]));
  const list = uniqueIds.map((id)=>byId.get(id)).filter(Boolean);
  if (!list.length) { box.replaceChildren(el("p","msg","لم نجد المنح المطلوبة.")); return; }
  const cyclesOf = new Map();
  for (const c of cRes.data || []) {
    const arr=cyclesOf.get(Number(c.scholarship_id))||[]; arr.push(c);
    cyclesOf.set(Number(c.scholarship_id),arr);
  }
  const cycleOf = new Map();
  for (const [sid,cycles] of cyclesOf) {
    const sorted=[...cycles].sort((a,b)=>
      (new Date(a.closes_at_effective||a.closes_on).getTime()||Infinity)-
      (new Date(b.closes_at_effective||b.closes_on).getTime()||Infinity));
    cycleOf.set(sid, sorted.find(c=>new Date(c.closes_at_effective||c.closes_on).getTime()>=Date.now()) || sorted[sorted.length-1]);
  }
  const reqByTag = new Map((reqRes.data || []).map((r)=>[r.tag, r]));
  const docsOf = new Map();
  for (const d of docRes.data || []) {
    const arr = docsOf.get(Number(d.scholarship_id)) || [];
    if(!arr.includes(d.requirement_tag)) arr.push(d.requirement_tag);
    docsOf.set(Number(d.scholarship_id), arr);
  }

  const table = el("table", "compare-table");
  table.append(el("caption","sr-only","مقارنة المنح المختارة"));
  const headRow = el("tr");
  const corner=el("th","","الخاصية"); corner.scope="col"; headRow.append(corner);
  for (const s of list) {
    const th = el("th"); th.scope="col";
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
      if (u.protocol !== "https:") return "غير متاح";
      const a = el("a", "", "افتح المصدر الرسمي ↗");
      a.href = u.href; a.target = "_blank"; a.rel = "noopener noreferrer";
      return a;
    } catch { return "غير متاح"; }
  }));
  table.append(tbody);
  const scroller = el("div", "compare-scroll");
  scroller.append(table);
  const hint = el("p", "compare-hint", window.matchMedia("(max-width:700px)").matches ? "مرّر الجدول أفقيًا لرؤية كل المنح؛ عمود الخصائص ثابت أثناء التمرير." : "كل المنح المختارة ظاهرة جنبًا إلى جنب.");
  box.replaceChildren(hint, scroller);
}
load();
