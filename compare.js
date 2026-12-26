"use strict";
const sb = typeof window.getRadarSupabaseClient === "function" ? window.getRadarSupabaseClient() : null;
/* public_scholarships optional-column fallback:start
   The live view may not expose search_aliases/public_notes yet. Try the full
   select first; retry once without only those optional columns when PostgREST
   specifically reports one of them missing. Other errors stay visible. */
const PUBLIC_SCHOLARSHIP_COLUMNS_FULL = "id,slug,name,provider,country,level,fields,funding_type,funding_coverage,covers_tuition,covers_stipend,covers_housing,covers_insurance,covers_travel,search_aliases,public_notes,official_url";
const PUBLIC_SCHOLARSHIP_COLUMNS_LEGACY = "id,slug,name,provider,country,level,fields,funding_type,funding_coverage,covers_tuition,covers_stipend,covers_housing,covers_insurance,covers_travel,official_url";
function isMissingOptionalScholarshipColumnError(error) {
  if (!error || typeof error !== "object") return false;
  const text = [error.message, error.details, error.hint]
    .filter(Boolean).join(" ").toLowerCase();
  const mentionsOptionalColumn = /\b(search_aliases|public_notes)\b/.test(text);
  if (!mentionsOptionalColumn) return false;
  return error.code === "42703" || error.code === "PGRST204" ||
    /does not exist|could not find .* column|schema cache/.test(text);
}
async function queryPublicScholarships(buildQuery) {
  const first = await buildQuery(PUBLIC_SCHOLARSHIP_COLUMNS_FULL);
  if (!first?.error || !isMissingOptionalScholarshipColumnError(first.error)) return first;
  return buildQuery(PUBLIC_SCHOLARSHIP_COLUMNS_LEGACY);
}
/* public_scholarships optional-column fallback:end */
const $ = (id) => document.getElementById(id);
function el(tag, cls, text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;}
function cairoWallToDate(y,m,d,h=23,mi=59,se=59){let utc=Date.UTC(y,m-1,d,h,mi,se);for(let i=0;i<3;i++){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(utc));const got=Object.fromEntries(parts.map(p=>[p.type,Number(p.value)]));const asUtc=Date.UTC(got.year,got.month-1,got.day,got.hour,got.minute,got.second);const wanted=Date.UTC(y,m-1,d,h,mi,se);const next=utc+(wanted-asUtc);if(next===utc)break;utc=next;}return new Date(utc);}
function parseDeadline(v){if(!v)return null;if(v instanceof Date||typeof v==="number")return new Date(v);const t=String(v).trim();let m=t.match(/^(\d{4})-(\d{2})-(\d{2})$/);if(m)return cairoWallToDate(+m[1],+m[2],+m[3]);m=t.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);if(m)return cairoWallToDate(+m[1],+m[2],+m[3],+m[4],+m[5],+(m[6]||0));const d=new Date(t);return isNaN(d)?null:d;}
const dateFmt = (v)=>{ const d=parseDeadline(v); return !d?"غير معلن":d.toLocaleDateString("ar-EG-u-nu-latn",{day:"numeric",month:"long",year:"numeric",timeZone:"Africa/Cairo"}); };

let compareScope = "guest";
let compareLoadSeq = 0;
let authBooted = false;
let lastAuthScope = null;
function savedCompareIds(){
  try{
    const raw=localStorage.getItem(`radar-compare:${compareScope}`);
    const value=JSON.parse(raw||"[]");
    return Array.isArray(value)?[...new Set(value.map(Number).filter(v=>Number.isInteger(v)&&v>0))].slice(0,3):[];
  }catch{return[];}
}
async function load(sessionArg){
  const seq=++compareLoadSeq;
  const box = $("compare");
  if (sb) {
    let session = sessionArg;
    if (session === undefined) {
      const { data, error } = await sb.auth.getSession();
      if (seq !== compareLoadSeq) return;
      if (error) {
        const retry=el("button","btn btn-gold","حاول مرة أخرى"); retry.type="button";
        retry.addEventListener("click",()=>load());
        box.replaceChildren(el("p","msg","تعذر التحقق من جلستك، لذلك لم نعرض اختيار مقارنة محفوظًا. حاول مرة أخرى."),retry);
        return;
      }
      session = data?.session || null;
    }
    compareScope = session?.user?.id || "guest";
    lastAuthScope = compareScope;
    authBooted = true;
  }
  const ids = (new URLSearchParams(location.search).get("ids") || "")
    .split(",").map((v)=>Number(v.trim())).filter((v)=>Number.isInteger(v) && v > 0);
  let uniqueIds=[...new Set(ids)].slice(0,3);
  if (!uniqueIds.length) uniqueIds = savedCompareIds();
  if (uniqueIds.length) history.replaceState(null,"",`${location.pathname}?ids=${uniqueIds.join(",")}`);
  if (!sb || !uniqueIds.length) {
    const link=el("a","btn btn-gold","تصفح المنح واختر للمقارنة"); link.href="scholarships.html";
    box.replaceChildren(el("p","msg","خلّي قرارك أوضح. أضف منحتين أو ثلاثًا لمقارنة الشروط والتمويل والمواعيد."),link);
    return;
  }
  let sRes,cRes,reqRes,docRes;
  try {
  [sRes, cRes, reqRes, docRes] = await Promise.all([
    queryPublicScholarships((columns) => sb.from("public_scholarships").select(columns).in("id", uniqueIds)),
    sb.from("public_cycles").select("id,scholarship_id,status,closes_on,closes_at_effective,last_verified").in("scholarship_id", uniqueIds).order("closes_on"),
    sb.from("public_requirements").select("tag,name,lead_days"),
    sb.from("public_scholarship_documents").select("scholarship_id,requirement_tag").in("scholarship_id", uniqueIds),
  ]);
  if (seq !== compareLoadSeq) return; // a newer identity/load superseded this response
  const failed=[sRes,cRes,reqRes,docRes].find(r=>r.error);
  if(failed) throw failed.error;
  } catch(error) {
    if (seq !== compareLoadSeq) return;
    console.error(error);
    const retry=el("button","btn btn-gold","حاول مرة أخرى"); retry.type="button";
    retry.addEventListener("click",()=>load());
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
      (parseDeadline(a.closes_at_effective||a.closes_on)?.getTime()||Infinity)-
      (parseDeadline(b.closes_at_effective||b.closes_on)?.getTime()||Infinity));
    cycleOf.set(sid, sorted.find(c=>(parseDeadline(c.closes_at_effective||c.closes_on)?.getTime()||0)>=Date.now()) || sorted[sorted.length-1]);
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
    a.href = `scholarship.html?id=${encodeURIComponent(s.id)}&return=${encodeURIComponent("compare.html" + location.search)}`;
    th.append(a);
    headRow.append(th);
  }
  const thead = el("thead"); thead.append(headRow); table.append(thead);

  const tbody = el("tbody"); const compareRows=[];
  const cellTextForDiff = (c) => c instanceof Node
    ? `${c.textContent.trim()}|${c.querySelector?.("a")?.href || c.href || ""}`
    : String(c || "غير معلن").trim();
  const cellsDiffer = (cells) => new Set(cells.map(cellTextForDiff)).size > 1;
  let currentGroup = "";
  const row = (label, cells, group = "الأساسيات") => {
    if (group !== currentGroup) {
      currentGroup = group;
      const groupRow = el("tr", "compare-group-row");
      const groupCell = el("th", "compare-group-label", group);
      groupCell.scope = "colgroup";
      groupCell.colSpan = list.length + 1;
      groupRow.append(groupCell);
      tbody.append(groupRow);
    }
    const different = cellsDiffer(cells);
    const tr = el("tr", [different ? "is-different" : "", compareRows.length % 2 ? "is-zebra" : ""].filter(Boolean).join(" "));
    tr.dataset.different = different ? "true" : "false";
    const labelCell = el("th", "compare-label", label); labelCell.scope = "row";
    if (different) labelCell.append(" ", el("span", "diff-dot", "اختلاف"));
    tr.append(labelCell);
    for (const cell of cells) {
      const td = el("td", different ? "diff-cell" : "");
      if (cell instanceof Node) td.append(cell);
      else td.textContent = cell || "غير معلن";
      tr.append(td);
    }
    tbody.append(tr);
    compareRows.push({label,cells,tr,group,different});
  };
  const core=window.RADAR_CORE||{};
  const fundingOf=(s)=>core.fundingArabic?core.fundingArabic(s):{
    typeLabel:"نوع التمويل غير معلن في البيانات المنظمة",
    rows:[],notCoveredText:"غير معلن في البيانات المنظمة؛ راجع المصدر الرسمي",
    durationText:"غير معلنة في البيانات المنظمة؛ راجع المصدر الرسمي",
    amountsText:"المبالغ التفصيلية في المصدر الرسمي"
  };
  const fundingRow=(key)=>list.map((s)=>fundingOf(s).rows.find((r)=>r.key===key)?.value||"غير معلن في البيانات المنظمة؛ راجع المصدر الرسمي");
  row("الدولة", list.map((s)=>core.countryArabic?core.countryArabic(s.country):(s.country||"غير معلنة في البيانات المنظمة")));
  row("الجامعة / الجهة المانحة", list.map((s)=>s.provider));
  row("الدرجة / المستوى", list.map((s)=>core.levelArabic?core.levelArabic(s.level):(s.level||"غير معلن في البيانات المنظمة")));
  row("المجال", list.map((s)=>{
    if (!s.fields) return "غير معلنة في البيانات المنظمة؛ راجع المصدر الرسمي";
    const span = el("span", "field-source", s.fields);
    span.dir = "auto";
    if (/[A-Za-z]/.test(s.fields) && !/[\u0600-\u06FF]/.test(s.fields)) span.lang = "en";
    return span;
  }));
  row("نوع التمويل", list.map((s)=>fundingOf(s).typeLabel), "التمويل");
  row("الرسوم الدراسية", fundingRow("covers_tuition"), "التمويل");
  row("الراتب أو بدل المعيشة الشهري", fundingRow("covers_stipend"), "التمويل");
  row("السكن", fundingRow("covers_housing"), "التمويل");
  row("التأمين", fundingRow("covers_insurance"), "التمويل");
  row("السفر", fundingRow("covers_travel"), "التمويل");
  row("ما لا يُغطى", list.map((s)=>fundingOf(s).notCoveredText), "التمويل");
  row("المدة", list.map((s)=>fundingOf(s).durationText), "التمويل");
  row("المبالغ التفصيلية", list.map((s)=>fundingOf(s).amountsText), "التمويل");
  row("آخر موعد للتقديم", list.map((s)=>{
    const c = cycleOf.get(Number(s.id));
    return c ? dateFmt(c.closes_at_effective || c.closes_on) : "غير معلن";
  }), "المواعيد");
  row("حالة الموعد", list.map((s)=>{
    const c = cycleOf.get(Number(s.id));
    if (!c) return "لا توجد دورة منشورة";
    return c.status === "confirmed" ? "دورة مؤكدة" : "دورة متوقعة — لم تُعلن رسميًا بعد";
  }), "المواعيد");
  row("آخر تحديث لبيانات هذه الدفعة", list.map((s)=>{
    const c = cycleOf.get(Number(s.id));
    return c?.last_verified ? dateFmt(c.last_verified) : "غير معلن";
  }), "المواعيد");
  row("الحد الأدنى للمعدل", list.map(()=>"غير منشور في البيانات المنظمة؛ راجع شروط الأهلية والمصدر الرسمي"), "شروط الأهلية");
  row("اللغة المطلوبة", list.map((s)=>{
    const tags=docsOf.get(Number(s.id))||[];
    return tags.includes("language")
      ? "شهادة لغة ضمن المستندات المرتبطة؛ نوعها ودرجتها غير منشورين في البيانات المنظمة، فراجع المصدر الرسمي"
      : "غير منشورة في البيانات المنظمة؛ راجع شروط الأهلية والمصدر الرسمي";
  }), "شروط الأهلية");
  row("عدد المستندات", list.map((s)=>`${(docsOf.get(Number(s.id))||[]).length} مستندًا`), "المستندات");
  row("المستندات المطلوبة", list.map((s)=>{
    const tags = [...(docsOf.get(Number(s.id)) || [])].sort();
    if (!tags.length) return "لم تُربط مستندات منظمة بعد؛ راجع المصدر الرسمي.";
    const wrap = el("div");
    wrap.append(el("strong", "", `${tags.length} مستندًا`));
    const ul = el("ul", "compare-docs");
    const seenDocs = new Set();
    for (const tag of tags) {
      const req = reqByTag.get(tag) || { name: tag };
      const guide = (window.REQUIREMENT_GUIDES || {})[tag];
      const primary = guide?.name || req.name;
      const key = String(primary).trim().toLowerCase();
      if (seenDocs.has(key)) continue;
      seenDocs.add(key);
      const li = el("li", "compare-doc");
      li.append(el("span", "doc-ar", primary));
      if (guide && req.name && req.name !== guide.name && /[A-Za-z]/.test(req.name)) {
        const english = el("span", "doc-en", req.name);
        english.dir = "ltr";
        english.lang = "en";
        li.append(english);
      }
      ul.append(li);
    }
    wrap.append(ul);
    return wrap;
  }), "المستندات");
  row("حالة المصدر", list.map((s)=>{
    const c = cycleOf.get(Number(s.id));
    const cycleText = !c ? "لا توجد دورة منشورة" : (c.status === "confirmed" ? "دورة مؤكدة" : "دورة متوقعة — لم تُعلن رسميًا بعد");
    const updated = c?.last_verified ? `آخر تحديث لبيانات الدفعة: ${dateFmt(c.last_verified)}` : "تاريخ تحديث الدفعة غير معلن";
    return `${s.official_url ? "رابط رسمي متاح" : "لا يوجد رابط رسمي في البيانات"} · ${cycleText} · ${updated}`;
  }), "المصدر الرسمي");
  row("الرابط الرسمي", list.map((s)=>{
    if (!s.official_url) return "غير متاح";
    try {
      const u = new URL(s.official_url);
      if (u.protocol !== "https:") return "غير متاح";
      const a = el("a", "", "افتح المصدر الرسمي ↗");
      a.href = u.href; a.target = "_blank"; a.rel = "noopener noreferrer";
      return a;
    } catch { return "غير متاح"; }
  }), "المصدر الرسمي");
  table.append(tbody);
  const scroller = el("div", "compare-scroll"); scroller.tabIndex = 0; scroller.setAttribute("role", "region"); scroller.setAttribute("aria-label", "جدول مقارنة المنح، قابل للتمرير أفقيًا"); scroller.append(table);
  const syncStickyCriteria = () => {
    const x = scroller.scrollLeft;
    table.querySelectorAll("thead th:first-child, .compare-label").forEach((cell) => {
      cell.style.transform = "";
    });
  };
  scroller.addEventListener("scroll", syncStickyCriteria, { passive: true });
  requestAnimationFrame(syncStickyCriteria);
  const isDiff=(cells)=>cellsDiffer(cells);
  const tools=el("div","compare-tools");const label=el("label","compare-toggle");const toggle=document.createElement("input");toggle.type="checkbox";toggle.id="differencesOnly";label.append(toggle,document.createTextNode("إظهار الاختلافات فقط"));tools.append(label,el("span","storage-label","الاختيار محفوظ ضمن نطاق حسابك الحالي أو الزائر"),el("span","compare-scroll-hint","مرّر الجدول أفقيًا لعرض باقي المنح ←"));
  const attributes=el("div","compare-attributes");
  for(const {label:rowLabel,cells,group,different} of compareRows){
    const section=el("section","compare-attribute");section.dataset.group=group;section.append(el("p","compare-group-eyebrow",group));const h=el("h3","",rowLabel);if(different)h.append(" ",el("span","diff-badge","يوجد اختلاف"));section.append(h);
    cells.forEach((cell,i)=>{const v=el("div","compare-value");v.append(el("strong","",list[i]?.name||"منحة"));const span=el("span");if(cell instanceof Node)span.append(cell.cloneNode(true));else span.textContent=cell||"غير معلن";v.append(span);section.append(v);});
    section.dataset.different=different?"true":"false";attributes.append(section);
  }
  toggle.addEventListener("change",()=>{for(const {cells,tr} of compareRows)tr.classList.toggle("hidden",toggle.checked&&!isDiff(cells));for(const section of attributes.children)section.classList.toggle("hidden",toggle.checked&&section.dataset.different!=="true");});
  const hint = el("p", "compare-hint", "مرّر الجدول أفقيًا على الشاشات الضيقة؛ عمود الخاصية ثابت، والصفوف المميزة فيها اختلاف بين المنح.");
  const scrollProgress = el("div", "compare-scroll-progress");
  scrollProgress.setAttribute("aria-hidden", "true");
  const scrollThumb = el("i", "");
  scrollProgress.append(scrollThumb);
  const paintScroll = () => {
    const max = Math.max(1, scroller.scrollWidth - scroller.clientWidth);
    const ratio = Math.min(1, scroller.clientWidth / Math.max(1, scroller.scrollWidth));
    const start = Math.abs(scroller.scrollLeft) / max;
    scrollThumb.style.width = `${Math.max(18, ratio * 100)}%`;
    scrollThumb.style.insetInlineStart = `${start * (100 - Math.max(18, ratio * 100))}%`;
    scroller.classList.toggle("can-scroll-start", Math.abs(scroller.scrollLeft) > 4);
    scroller.classList.toggle("can-scroll-end", Math.abs(scroller.scrollLeft) < max - 4);
  };
  scroller.addEventListener("scroll", paintScroll, { passive: true });
  box.replaceChildren(tools,hint,scrollProgress,scroller,attributes);
  requestAnimationFrame(paintScroll);
}
if (sb) {
  sb.auth.onAuthStateChange((event, session)=>{
    const nextScope = session?.user?.id || "guest";
    if (!authBooted) {
      if (event !== "INITIAL_SESSION") return;
      authBooted = true; lastAuthScope = nextScope;
      window.setTimeout(()=>load(session),0);
      return;
    }
    // TOKEN_REFRESHED / USER_UPDATED for the same scope must not rebuild the
    // page (it would clear the differences-only checkbox and focus).
    if (nextScope === lastAuthScope) return;
    lastAuthScope = nextScope;
    window.setTimeout(()=>load(session),0);
  });
  // Safety net only: if INITIAL_SESSION never arrives, load via getSession.
  window.setTimeout(()=>{ if (!authBooted) load(); }, 3000);
} else {
  load(null);
}
