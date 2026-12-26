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
let checks = {};
let localScope = "guest";
let sessionVerified = false;
let detailLoadSeq = 0;
let authBooted = false;
let lastAuthScope = null;
const plainObject = (v)=>v && typeof v === "object" && !Array.isArray(v) ? v : {};
function scopedKey(base){ return `${base}:${localScope}`; }
function readScoped(base){
  let raw=null;
  try{ raw=localStorage.getItem(scopedKey(base)); }catch{}
  try{ return plainObject(JSON.parse(raw||"{}")); }catch{ return {}; }
}
function saveChecks(scope){ try{localStorage.setItem(`radar-document-checks:${scope || localScope}`,JSON.stringify(checks));}catch{} }
/* Shared documents: a document type checked once counts in every scholarship.
   Old per-scholarship keys ("<id>:<tag>") migrate to tag keys and are removed. */
function migrateChecks(scope){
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
  if (changed) saveChecks(scope);
}
const docDone = (tag) => Boolean(checks[tag]);
const RETURN_ALLOWLIST = new Set(["index.html","scholarships.html","pipeline.html","overview.html","calendar.html","compare.html","account.html","owner.html"]);
const RETURN_LABELS = {"index.html":"الرئيسية","scholarships.html":"المنح","pipeline.html":"قائمتي","overview.html":"رؤية عامة","calendar.html":"التقويم","compare.html":"المقارنة","account.html":"حسابي","owner.html":"لوحة المالك"};
function safeReturn() {
  try {
    const raw = new URLSearchParams(location.search).get("return");
    if (!raw) return { href: "scholarships.html", label: "المنح" };
    const url = new URL(raw, location.href);
    const file = url.pathname.split("/").pop() || "index.html";
    if (url.origin !== location.origin || !RETURN_ALLOWLIST.has(file)) return { href: "scholarships.html", label: "المنح" };
    return { href: file + url.search, label: RETURN_LABELS[file] || "المنح" };
  } catch { return { href: "scholarships.html", label: "المنح" }; }
}
function backLink(text) {
  const dest = safeReturn();
  const back = el("a", "btn btn-ghost", text || `العودة إلى ${dest.label}`);
  back.href = dest.href;
  return back;
}
function paintDetailNav() {
  const links = document.querySelectorAll(".detail-nav .back-link");
  if (!links.length) return;
  const dest = safeReturn();
  links[0].href = dest.href;
  links[0].textContent = `→ العودة إلى ${dest.label}`;
  if (links[1] && dest.href.split(/[?#]/)[0] === "pipeline.html") links[1].classList.add("hidden");
}
paintDetailNav();

async function load(sessionArg){
  const seq = ++detailLoadSeq;
  const box = $("detail");
  const id = Number(new URLSearchParams(location.search).get("id"));
  if(!sb || !Number.isInteger(id) || id<=0){
    const back=backLink();
    box.replaceChildren(el("h1","detail-state-title","تعذر تحميل المنحة"),el("p","msg","رابط المنحة غير مكتمل أو غير صحيح."),back); return;
  }
  let reqScope = "guest";
  try {
    let session = sessionArg;
    if (session === undefined) {
      const { data: sessionData, error: sessionError } = await sb.auth.getSession();
      if (seq !== detailLoadSeq) return;
      if (sessionError) throw sessionError;
      session = sessionData?.session || null;
    }
    localScope = session?.user?.id || "guest";
    reqScope = localScope;
    lastAuthScope = localScope;
    authBooted = true;
    sessionVerified = true;
  } catch (error) {
    if (seq !== detailLoadSeq) return;
    console.error(error);
    sessionVerified = false;
    const retry=el("button","btn btn-gold","حاول مرة أخرى"); retry.type="button";
    retry.addEventListener("click",()=>load());
    box.replaceChildren(el("h1","detail-state-title","تعذر التحقق من جلستك"),el("p","msg","لم نعرض أو نحفظ علامات وملاحظات حتى لا تختلط بين الحسابات."),retry);
    return;
  }
  checks = readScoped("radar-document-checks");
  migrateChecks(reqScope);
  if (localScope !== "guest") {
    const { data: marks, error: marksError } = await sb.from("checklist").select("requirement_tag,done").eq("user_id", reqScope).eq("scope", "student");
    if (seq !== detailLoadSeq) return;
    if (!marksError && Array.isArray(marks)) {
      for (const row of marks) checks[row.requirement_tag] = Boolean(row.done);
      if (localScope === reqScope) saveChecks(reqScope);
    }
  }
  let sRes,cRes,reqRes,docRes,ruleRes,factRes;
  const fetchFacts = async () => {
    try {
      const result = await sb.from("public_eligibility_facts")
        .select("id,scholarship_id,cycle_label,fact_kind,operator,value_jsonb,unit,scale,applies_to,status,source_url,source_checked_at,source_locator,notes_ar")
        .eq("scholarship_id",id).order("fact_kind").limit(200);
      if (result.error) throw result.error;
      const clean = window.RADAR_PROFILE_MODEL?.sanitizeFacts
        ? window.RADAR_PROFILE_MODEL.sanitizeFacts(result.data || [])
        : (result.data || []);
      return { data: clean, error: null };
    } catch (error) {
      console.warn("Eligibility facts unavailable; falling back to general rules.", error);
      return { data: [], error };
    }
  };
  try {
    [sRes,cRes,reqRes,docRes,ruleRes,factRes] = await Promise.all([
      queryPublicScholarships((columns) => sb.from("public_scholarships").select(columns).eq("id",id).maybeSingle()),
      sb.from("public_cycles").select("id,scholarship_id,status,closes_on,closes_at_effective,last_verified").eq("scholarship_id",id).order("closes_on"),
      sb.from("public_requirements").select("tag,name,lead_days"),
      sb.from("public_scholarship_documents").select("requirement_tag").eq("scholarship_id",id),
      sb.from("public_eligibility_rules").select("scholarship_id,kind,source_url").eq("scholarship_id",id),
      fetchFacts(),
    ]);
    if (seq !== detailLoadSeq) return; // a newer identity/load superseded this response
    const failed=[sRes,cRes,reqRes,docRes,ruleRes].find(r=>r.error);
    if(failed) throw failed.error;
  } catch(error) {
    if (seq !== detailLoadSeq) return;
    console.error(error);
    const retry=el("button","btn btn-gold","حاول مرة أخرى"); retry.type="button";
    retry.addEventListener("click",()=>load());
    box.replaceChildren(el("h1","detail-state-title","تعذر تحميل المنحة الآن"),el("p","msg","تحقق من اتصالك ثم حاول مرة أخرى."),retry);
    return;
  }
  if (seq !== detailLoadSeq) return;
  const s = sRes.data;
  if(!s){
    const back=backLink("تصفح المنح المتاحة");
    box.replaceChildren(el("h1","detail-state-title","لم نجد هذه المنحة"),el("p","msg","ربما تغيّر الرابط أو لم تعد المنحة منشورة. تقدر تبحث في المنح المتاحة من مصدرها الرسمي."),back); return;
  }
  const cycles=[...(cRes.data||[])].sort((a,b)=>
    (parseDeadline(a.closes_at_effective||a.closes_on)?.getTime()||Infinity)-
    (parseDeadline(b.closes_at_effective||b.closes_on)?.getTime()||Infinity));
  const cycle = cycles.find(c=>(parseDeadline(c.closes_at_effective||c.closes_on)?.getTime()||0)>=Date.now()) || cycles[cycles.length-1] || null;
  const reqByTag = new Map((reqRes.data||[]).map(r=>[r.tag,r]));
  const specificTags = Object.keys((window.SCHOLARSHIP_SPECIFIC||{})[s.slug] || {});
  const tags = [...new Set([...(docRes.data||[]).map(d=>d.requirement_tag), ...specificTags])];
  document.title = s.name + " — رادار المنح";
  const setMeta=(selector,value)=>{const node=document.querySelector(selector);if(node)node.setAttribute("content",value);};
  setMeta('meta[property="og:title"]',document.title);setMeta('meta[name="twitter:title"]',document.title);
  const core=window.RADAR_CORE||{};const countryText=core.countryArabic?core.countryArabic(s.country):s.country;const levelText=core.levelArabic?core.levelArabic(s.level):s.level;const funding=core.fundingArabic?core.fundingArabic(s):null;const shareDesc=[s.provider,countryText,levelText].filter(Boolean).join(" · ")||"تفاصيل المنحة ومصدرها الرسمي";
  setMeta('meta[name="description"]',shareDesc);setMeta('meta[property="og:description"]',shareDesc);setMeta('meta[name="twitter:description"]',shareDesc);

  const hero = el("section","detail-hero");
  hero.append(el("p","eyebrow",[countryText,levelText].filter(Boolean).join(" · ")));
  hero.append(el("h1","",s.name));
  if(s.provider) hero.append(el("p","",s.provider));
  const chips = el("div","chips");
  if(cycle) chips.append(el("span","chip "+(cycle.status==="confirmed"?"confirmed":"expected"),
    cycle.status==="confirmed"?"دورة مؤكدة":"دورة متوقعة — لم تُعلن رسميًا بعد"));
  if(cycle) chips.append(el("span","chip","آخر موعد: "+dateFmt(cycle.closes_at_effective||cycle.closes_on)));
  chips.append(el("span","chip funding-chip",funding?funding.summary:"نوع التمويل غير معلن في البيانات المنظمة؛ راجع المصدر الرسمي"));
  hero.append(chips);
  if (cycle && Number.isInteger(Number(cycle.id)) && Number(cycle.id) > 0) {
    const cycleId = Number(cycle.id);
    const followRow = el("div","row pipeline-tools detail-follow");
    const followBtn = el("button","btn btn-gold","تابع هذه المنحة"); followBtn.type="button";
    const followMsg = el("p","msg"); followMsg.setAttribute("role","status"); followMsg.setAttribute("aria-live","polite");
    const guestKey = "radar-guest-pipeline:guest";
    const readGuest = () => {
      try {
        const value = JSON.parse(localStorage.getItem(guestKey) || "[]");
        if (!Array.isArray(value)) return [];
        const seen = new Set();
        return value.filter((entry) => {
          const id = Number(entry?.cycle_id);
          if (!Number.isInteger(id) || id <= 0 || seen.has(id)) return false;
          seen.add(id); return true;
        }).map((entry) => ({ cycle_id: Number(entry.cycle_id),
          stage: ["interested","preparing","applied","result"].includes(entry.stage) ? entry.stage : "interested",
          next_step: String(entry.next_step || "").slice(0,300),
          saved_at: entry.saved_at || new Date(0).toISOString(),
          updated_at: entry.updated_at || entry.saved_at || new Date(0).toISOString() })).slice(0,50);
      } catch { return []; }
    };
    let saved = reqScope === "guest" && readGuest().some((entry) => entry.cycle_id === cycleId);
    const paintFollow = () => {
      followBtn.textContent = saved ? "✓ في قائمتي · إلغاء المتابعة" : "تابع هذه المنحة";
      followBtn.setAttribute("aria-pressed", saved ? "true" : "false");
      followBtn.title = saved ? "إلغاء متابعة هذه المنحة" : (reqScope === "guest" ? "حفظها على هذا الجهاز فقط بلا حساب" : "حفظها في قائمة حسابك");
    };
    paintFollow();
    if (reqScope !== "guest" && sb) {
      followBtn.disabled = true;
      sb.from("pipeline").select("cycle_id").eq("user_id", reqScope).eq("cycle_id", cycleId).maybeSingle()
        .then(({ data, error }) => {
          if (seq !== detailLoadSeq || localScope !== reqScope) return;
          if (!error) saved = Boolean(data);
          followBtn.disabled = false; paintFollow();
        })
        .catch(() => { if (seq === detailLoadSeq && localScope === reqScope) { followBtn.disabled = false; paintFollow(); } });
    }
    followBtn.addEventListener("click", async () => {
      if (!sessionVerified || localScope !== reqScope) { followMsg.textContent = "تعذر التحقق من جلستك؛ لم يتغير حفظ المنحة."; return; }
      followBtn.disabled = true;
      try {
        if (reqScope === "guest") {
          const entries = readGuest();
          const now = new Date().toISOString();
          let next;
          if (saved) next = entries.filter((entry) => entry.cycle_id !== cycleId);
          else {
            if (entries.length >= 50) throw new Error("guest_pipeline_cap");
            next = [{ cycle_id: cycleId, stage: "interested", next_step: "", saved_at: now, updated_at: now }, ...entries];
          }
          localStorage.setItem(guestKey, JSON.stringify(next));
          saved = !saved;
          followMsg.textContent = saved
            ? "حُفظت في قائمتك على هذا الجهاز فقط. افتح «قائمتي» أو «التقويم» لمتابعة المواعيد والمستندات."
            : "أُلغيت المتابعة وحُذفت المنحة من قائمة هذا الجهاز.";
        } else if (saved) {
          const { data: removed, error } = await sb.from("pipeline").delete()
            .eq("user_id", reqScope).eq("cycle_id", cycleId).select("cycle_id");
          if (error || removed?.length !== 1) throw error || new Error("pipeline delete unconfirmed");
          saved = false; followMsg.textContent = "أُلغيت المتابعة.";
        } else {
          const { error } = await sb.rpc("add_pipeline_entry", { p_cycle_id: cycleId, p_stage: "interested" });
          if (error) throw error;
          saved = true; followMsg.textContent = "أُضيفت المنحة إلى قائمة حسابك.";
        }
      } catch (error) {
        console.error(error);
        followMsg.textContent = error?.message === "guest_pipeline_cap"
          ? "وصلت لحد قائمة الزائر على هذا الجهاز (50 منحة). ألغِ متابعة منحة أو نزّل نسخة JSON من قائمتك قبل إضافة أخرى."
          : saved ? "تعذر إلغاء المتابعة الآن. تحقق من اتصالك وحاول مرة أخرى."
            : "تعذر الحفظ الآن. قد يكون التخزين محظورًا أو وصلت لحد الحساب أو انتهت الدورة.";
      } finally {
        if (followBtn.isConnected) { followBtn.disabled = false; paintFollow(); }
      }
    });
    followRow.append(followBtn, followMsg);
    hero.append(followRow);
    if (reqScope === "guest") hero.append(el("p","fineprint guest-device-note","متابعة الزائر محفوظة على هذا الجهاز فقط، بلا حساب أو بريد؛ تغيير الجهاز أو مسح المتصفح يضيعها، وعلى جهاز مشترك قد يراها غيرك."));
  }

  const trust = el("section","trust-receipt");
  trust.append(el("h2","","إيصال الثقة"));
  const dl=el("dl");
  const addTrust=(k,v)=>{dl.append(el("dt","",k),el("dd","",v||"غير متاح في البيانات المنشورة"));};
  addTrust("حالة الدورة",cycle?(cycle.status==="confirmed"?"مؤكدة من المصدر الرسمي":"متوقعة — لم تُعلن رسميًا بعد"):"لا توجد دورة منشورة");
  addTrust("آخر موعد",cycle?dateFmt(cycle.closes_at_effective||cycle.closes_on):"غير معلن");
  addTrust("آخر تحديث للدفعة",cycle?.last_verified?dateFmt(cycle.last_verified):"غير معلن");
  let officialOk=false;try{officialOk=new URL(s.official_url).protocol==="https:";}catch{}
  addTrust("المصدر الرسمي",officialOk?"متاح في أسفل الصفحة":"غير متاح كرابط آمن في البيانات المنشورة");
  addTrust("ما الذي تغير؟","سجل التغييرات غير متاح بعد؛ لا نعرض تغييرًا غير موثق.");
  trust.append(dl,el("p","fineprint","التوافق الأولي لا يعني أهلية رسمية؛ الجهة المانحة تحدد الأهلية والقبول."));
  const readProfilePart=(key)=>{try{const v=JSON.parse(localStorage.getItem(key)||"{}");return v&&typeof v==="object"&&!Array.isArray(v)?v:{};}catch{return{};}};
  const detailProfile={...readProfilePart(`radar-profile-local:${reqScope}`),...readProfilePart(`radar-profile-extended:${reqScope}`)};
  const structuredFacts=factRes?.data||[];
  const factsState=factRes?.error?"failed":"loaded";
  const assessment=window.RADAR_PROFILE_MODEL?.assessScholarship
    ? window.RADAR_PROFILE_MODEL.assessScholarship(detailProfile,s,cycle,tags,ruleRes?.data||[],{
        facts:structuredFacts,
        factsState,
      })
    : null;
  const compatibilityCard=el("section","card detail-compatibility");
  compatibilityCard.append(el("h2","","توافقك وأهليتك — منفصلان"));
  if(assessment){
    const statusText={match:"مطابق في البنود المنظمة",conflict:"يوجد تعارض مؤكد",unknown:"غير محسوم من البيانات"};
    const metrics=el("div","detail-compat-metrics");
    const addMetric=(label,value,note,cls="")=>{
      const card=el("article",`detail-compat-metric ${cls}`.trim());
      card.append(el("span","detail-compat-metric-label",label),el("strong","",value),el("small","",note));
      metrics.append(card);
    };
    addMetric("الأهلية الصريحة",statusText[assessment.eligibility.status],
      assessment.eligibility.status==="conflict"?"تعارض مؤكد يحتاج مراجعة قبل الاعتماد على المنحة.":
      assessment.eligibility.status==="unknown"?`${assessment.eligibility.unknownCount} بندًا غير محسوم؛ غياب الحسم ليس رفضًا.`:
      "البنود المنظمة المتاحة مطابقة، وده مش ضمان قبول.",
      `is-${assessment.eligibility.status}`);
    addMetric("ملاءمة التفضيلات",
      assessment.preference.score===null?"غير محسوبة":`${assessment.preference.score}%`,
      assessment.preference.score===null?"أضف تفضيلاتك لحسابها من البنود المعروفة فقط.":
      `من البنود المعروفة فقط · تغطية الحساب ${assessment.preference.coverage}%. التمويل هنا تفضيل لا أهلية.`);
    addMetric("جاهزية المستندات",
      assessment.readiness.score===null?"غير محسوبة":`${assessment.readiness.score}%`,
      assessment.readiness.score===null?"حدد حالة المستندات المطلوبة في ملفك.":
      `من المستندات المعروفة · تغطية القائمة ${assessment.readiness.coverage}%.`);
    addMetric("الحقائق المنظمة",
      assessment.facts.available?`${assessment.facts.total} حقيقة`:"غير متاحة",
      assessment.facts.available?
        `${assessment.facts.counts.confirmed} مؤكدة · ${assessment.facts.counts.expected} متوقعة · ${assessment.facts.counts.unknown} غير محسومة · ${assessment.facts.counts.conflict} متعارضة في المصدر. آخر فحص ${assessment.facts.sourceCheckedAt}.`:
        factsState==="failed"?"تعذر تحميلها الآن؛ نعرض القواعد العامة فقط ولا نعتبر غيابها مطابقة.":
        "لا حقائق منظمة منشورة لهذه المنحة بعد؛ راجع المصدر الرسمي.",
      assessment.facts.available?"is-structured":"is-unknown");
    compatibilityCard.append(metrics);
    compatibilityCard.append(el("p","detail-compat-summary",
      "دي مؤشرات تنظيمية منفصلة، لا نسبة أهلية ولا احتمال قبول. القيم المتوقعة لا تصنع تعارضًا نهائيًا، والمجهول يفضل مجهولًا لحد ما يتحسم من المصدر الرسمي."));
    const allComponents=[...assessment.eligibility.components,...assessment.preference.components,...assessment.readiness.components];
    const groups=[
      ["match","مطابق / جاهز",allComponents.filter(c=>c.status==="match")],
      ["conflict","متعارض مؤكد / غير جاهز",allComponents.filter(c=>c.status==="conflict")],
      ["partial","جزئي / متوقع",allComponents.filter(c=>c.status==="partial")],
      ["unknown","مجهول / يحتاج تحقق",allComponents.filter(c=>c.status==="unknown")],
    ];
    const categoryText={eligibility:"أهلية",preference:"تفضيل",readiness:"جاهزية"};
    const factStatusText={confirmed:"مؤكدة",expected:"متوقعة",unknown:"غير محسومة في المصدر",conflict:"متعارضة في المصدر"};
    const grid=el("div","detail-compat-grid");
    for(const [status,label,items] of groups){
      const group=el("section",`detail-compat-group is-${status}${items.length>6?" is-wide":""}`);
      const head=el("div","detail-compat-group-head");
      head.append(el("h3","",label),el("span","detail-compat-count",String(items.length)));
      group.append(head);
      const list=el("div","detail-compat-items");
      if(!items.length)list.append(el("p","detail-compat-empty","لا بنود في هذه الحالة."));
      for(const item of items){
        const row=el("article",`detail-compat-item is-${item.status}`);
        const itemHead=el("div","detail-compat-item-head");
        itemHead.append(el("strong","",item.label));
        const chips=el("span","detail-compat-chips");
        const category=item.category || (assessment.eligibility.components.includes(item)?"eligibility":
          assessment.preference.components.includes(item)?"preference":"readiness");
        chips.append(el("span","detail-compat-chip",categoryText[category]||category));
        if(item.structured)chips.append(el("span",`detail-compat-chip is-fact-${item.factStatus}`,factStatusText[item.factStatus]||item.factStatus));
        itemHead.append(chips);
        row.append(itemHead,el("p","",item.reason));
        if(item.structured){
          const sources=Array.isArray(item.sources)&&item.sources.length?item.sources:[item];
          for(const source of sources){
            const sourceLine=el("p","detail-fact-source");
            let sourceOk=false;
            try{sourceOk=new URL(source.sourceUrl).protocol==="https:";}catch{}
            if(sourceOk){
              const link=el("a","",sources.length>1?`المصدر الرسمي: ${source.label}`:"المصدر الرسمي للحقيقة");
              link.href=source.sourceUrl;link.target="_blank";link.rel="noopener noreferrer";
              sourceLine.append(link,document.createTextNode(` · فُحصت ${source.sourceCheckedAt}`));
            }else{
              sourceLine.textContent=`مصدر الحقيقة غير متاح كرابط آمن · فُحصت ${source.sourceCheckedAt}`;
            }
            row.append(sourceLine);
          }
        }
        list.append(row);
      }
      group.append(list);grid.append(group);
    }
    compatibilityCard.append(grid);
    if(assessment.unknowns.length){
      const unknowns=el("details","detail-unknowns");
      unknowns.append(el("summary","",`كل غير المحسوم (${assessment.unknowns.length})`),
        el("p","",assessment.unknowns.join("، ")+"."));
      compatibilityCard.append(unknowns);
    }
  }else{
    compatibilityCard.append(el("p","","أكمل ملفك لعرض بنود المطابقة والتعارض والمجهول من غير نسبة مضللة."));
  }
  const detailActions=el("div","detail-actions");
  const profileLink=el("a","btn btn-ghost","عدّل ملفك");profileLink.href="profile.html";
  const compareLink=el("a","btn btn-ghost","قارن هذه المنحة");compareLink.href=`compare.html?ids=${encodeURIComponent(s.id)}`;
  const calendarLink=el("a","btn btn-ghost","افتح التقويم");calendarLink.href="calendar.html";
  detailActions.append(profileLink,compareLink,calendarLink);
  compatibilityCard.append(detailActions);
  const missing=[];
  if(!s.country)missing.push("الدولة"); if(!s.level)missing.push("الدرجة"); if(!s.fields)missing.push("المجالات");
  if(!funding||funding.typeLabel.includes("غير معلن"))missing.push("نوع التمويل المنظم"); if(funding&&funding.unknown.length)missing.push(`تفاصيل تغطية: ${funding.unknown.join("، ")}`); if(!cycle)missing.push("الدورة والموعد");
  if(cycle&&!cycle.last_verified)missing.push("تاريخ آخر تحديث للدفعة"); if(!officialOk)missing.push("رابط المصدر الرسمي");
  if(!tags.length)missing.push("قائمة مستندات منظمة");
  const fundingCard=el("section","card funding-details");
  fundingCard.append(el("h2","","التمويل بالعربية"));
  if(funding){
    const fdl=el("dl","funding-list");
    const addFunding=(label,value)=>{fdl.append(el("dt","",label),el("dd","",value));};
    addFunding("نوع التمويل",funding.typeLabel);
    for(const row of funding.rows) addFunding(row.label,row.value);
    addFunding("ما لا يُغطى",funding.notCoveredText);
    addFunding("المدة",funding.durationText);
    addFunding("المبالغ التفصيلية",funding.amountsText);
    fundingCard.append(fdl);
  }else{
    fundingCard.append(el("p","","تفاصيل التمويل المنظمة غير متاحة هنا؛ راجع المصدر الرسمي."));
  }
  let missingCard=null;
  if(missing.length){missingCard=el("section","missing-info");missingCard.append(el("h2","","معلومات غير متاحة بعد"),el("p","",`لم تُحدد في البيانات التي راجعناها: ${missing.join("، ")}. لن نخمنها؛ راجع المصدر الرسمي.`));}
  const beforePay=el("section","card before-pay");beforePay.append(el("h2","","قبل ما تدفع"),el("p","muted","اسأل قبل الترجمة أو التوثيق أو اختبار اللغة: هل المستند مطلوب الآن؟ هل تُقبل نسخة إلكترونية؟ ما اللغة والصيغة والصلاحية؟ وهل الرسوم رسمية وتُدفع للجهة نفسها؟"));

  const progress = el("section","card");
  const doneCount = ()=>tags.filter(t=>docDone(t)).length;
  const head = el("div","row"); head.append(el("h2","","تقدمك في هذه المنحة"));
  const count = el("b",""); head.append(count);
  const meter = el("div","meter"); meter.setAttribute("role","progressbar"); meter.setAttribute("aria-label","تقدم تجهيز المستندات"); meter.setAttribute("aria-valuemin","0"); meter.setAttribute("aria-valuemax","100"); const fill = el("i",""); meter.append(fill);
  const paint = ()=>{ const d=doneCount(); count.textContent = tags.length?`${d} من ${tags.length} مستندات جاهزة`:""; const pct=tags.length?Math.round(d/tags.length*100):0; fill.style.width=pct+"%"; meter.setAttribute("aria-valuenow",String(pct)); };
  progress.append(head,meter);

  const prep = el("section","card");
  prep.append(el("h2","","كل ما تحتاج تجهيزه"));
  prep.append(el("p","muted","علّم على كل مستند تنتهي منه، وسيتحدث تقدمك تلقائيًا. علامة الجاهزية تُحفظ على هذا الجهاز، وتُزامَن مع حسابك عند تسجيل الدخول؛ راجع صلاحية كل مستند لهذه المنحة. اضغط «تفاصيل أكثر» لشرح أي طلب."));
  const docMsg = el("p","msg"); docMsg.setAttribute("role","status"); prep.append(docMsg);
  if(!tags.length) prep.append(el("p","","لم تُربط مستندات منظمة بهذه المنحة بعد؛ راجع المصدر الرسمي."));
  for(const tag of tags){
    const req = reqByTag.get(tag)||{name:tag,lead_days:0};
    const guide = (window.REQUIREMENT_GUIDES||{})[tag];
    const doc = el("div","doc");
    const label = el("label","");
    const check = document.createElement("input"); check.type="checkbox";
    check.checked = docDone(tag);
    check.addEventListener("change",()=>{
      if(!sessionVerified || localScope!==reqScope){check.checked=!check.checked;return;}
      checks[tag]=check.checked; saveChecks(reqScope);
      if(sb && reqScope!=="guest") {
        sb.rpc("set_document_mark",{p_requirement_tag:tag,p_done:check.checked})
          .then(({error})=>{ docMsg.textContent = error ? "حُفظت العلامة على هذا الجهاز؛ تعذرت مزامنة الحساب الآن." : ""; })
          .catch(()=>{ docMsg.textContent = "حُفظت العلامة على هذا الجهاز؛ تعذرت مزامنة الحساب الآن."; });
      }
      paint();
      const escTag = window.CSS && typeof CSS.escape === "function" ? CSS.escape(tag) : String(tag).replace(/["\\]/g,"\\$&");
      for (const node of document.querySelectorAll(`[data-timeline-tag="${escTag}"]`)) {
        const isLate = node.dataset.late === "true";
        node.classList.toggle("done",check.checked);
        // A document done at load has no "late" class; restore it on uncheck
        // from dataset.late so dot/step/status agree again.
        node.classList.toggle("late", isLate && !check.checked);
        const st=node.querySelector(".timeline-step-status");
        const lateText=node.dataset.closed==="true"?"موعد الإغلاق فات":"التاريخ المقترح فات — ابدأ الآن";
        if(st) st.textContent=check.checked?"✓ جاهز":(isLate?lateText:"قادم");
        const listStatus=node.querySelector(".timeline-list-status");
        if(listStatus) listStatus.textContent=check.checked?" · ✓ جاهز":(isLate?` · ${lateText}`:"");
        const summary=document.querySelector(".tl-now-summary");
        if(summary && summary.dataset.closed!=="true"){
          const lateCount=document.querySelectorAll(".timeline-step.late:not(.done)").length;
          summary.textContent=lateCount
            ? `أنت هنا · فات تاريخ البدء المقترح لعدد ${lateCount} من المستندات، وده مش معناه إن الفرصة راحت. ابدأ الآن قبل الإغلاق يوم ${summary.dataset.deadlineLabel}.`
            : `أنت هنا · لسه قدامك وقت تبدأ التجهيز قبل الإغلاق يوم ${summary.dataset.deadlineLabel}.`;
        }
        if(node.classList.contains("timeline-dot") && node.getAttribute("aria-label")){
          const parts=node.getAttribute("aria-label").split(" · ");
          parts[parts.length-1]=check.checked?"جاهز":(isLate?lateText:"قادم");
          node.setAttribute("aria-label",parts.join(" · "));
        }
      }
    });
    const text = el("span","", guide?.name || req.name);
    if (guide && req.name && req.name !== guide.name) {
      const english = el("span","doc-en",req.name);
      english.dir = "ltr";
      text.append(english);
    }
    const dueDate = cycle ? parseDeadline(cycle.closes_at_effective||cycle.closes_on) : null;
    const due = dueDate ? new Date(dueDate.getTime() - Number(req.lead_days||0)*864e5) : null;
    text.append(el("small","",`ابدأ قبل الموعد بـ${req.lead_days||0} يوم${due?` · تاريخ مقترح: ${dateFmt(due)}`:""}`));
    label.append(check,text); doc.append(label);
    if(guide){
      const more = el("button","more","تفاصيل أكثر ▾"); more.type="button";
      const g = el("div","guide hidden"); g.id=`guide-${tag}`;
      more.setAttribute("aria-expanded","false"); more.setAttribute("aria-controls",g.id);
      const line=(b,t)=>{const p=el("p","");p.append(el("b","",b+" "));p.append(document.createTextNode(t));return p;};
      const whatLine=line("ما هو؟",guide.what); whatLine.className="guide-what";
      const warnLine=line("انتبه:",guide.warn); warnLine.className="guide-warn";
      const timeLine=line("الوقت المعتاد:",guide.time); timeLine.className="guide-time";
      g.append(whatLine, warnLine, timeLine);
      const specific = (window.SCHOLARSHIP_SPECIFIC||{})[s.slug]?.[tag];
      if (specific) { const sp = line("من المنحة نفسها:", specific); sp.className="specific"; g.append(sp); }
      more.addEventListener("click",()=>{ const hidden=g.classList.toggle("hidden"); more.textContent = hidden?"تفاصيل أكثر ▾":"تفاصيل أقل ▴"; more.setAttribute("aria-expanded",String(!hidden)); });
      doc.append(more,g);
    }
    prep.append(doc);
  }

  const foot = el("section","card");
  foot.append(el("h2","","المصدر الرسمي"));
  foot.append(el("p","muted", cycle?.last_verified ? `آخر تحديث لبيانات هذه الدفعة: ${dateFmt(cycle.last_verified)} — تحقق من المصدر الرسمي قبل التقديم` : "تحقق دائمًا من المصدر الرسمي قبل التقديم."));
  if(s.official_url){
    try{ const u=new URL(s.official_url);
      if(u.protocol==="https:"){
        const a=el("a","btn btn-gold","افتح المصدر الرسمي ↗"); a.href=u.href; a.target="_blank"; a.rel="noopener noreferrer";
        foot.append(a);
      } }catch{}
  }
  // Visual timeline: today -> deadline, with a marker per document start date
  let timeline = null;
  const deadlineRaw = cycle?.closes_at_effective || cycle?.closes_on;
  const deadlineDate = deadlineRaw ? parseDeadline(deadlineRaw) : null;
  if (deadlineDate && tags.length) {
    const deadline = deadlineDate.getTime();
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
    const deadlinePassed = deadline < now;
    const lateStarts = starts.filter((st) => st.at < now && !docDone(st.tag));
    const summaryText = deadlinePassed
      ? `أنت هنا · موعد الإغلاق فات يوم ${dateFmt(deadline)}. التواريخ المقترحة للبدء لا تعني أن التقديم متاح الآن؛ راجع المصدر الرسمي لأي دورة جديدة.`
      : lateStarts.length
        ? `أنت هنا · فات تاريخ البدء المقترح لعدد ${lateStarts.length} من المستندات، وده مش معناه إن الفرصة راحت. ابدأ الآن قبل الإغلاق يوم ${dateFmt(deadline)}.`
        : `أنت هنا · لسه قدامك وقت تبدأ التجهيز قبل الإغلاق يوم ${dateFmt(deadline)}.`;
    const summaryEl = el("p",`tl-now-summary${deadlinePassed ? " is-closed" : ""}`,summaryText);
    summaryEl.dataset.closed = deadlinePassed ? "true" : "false";
    summaryEl.dataset.deadlineLabel = dateFmt(deadline);
    timeline.append(summaryEl);
    const lateStatus = deadlinePassed ? "موعد الإغلاق فات" : "التاريخ المقترح فات — ابدأ الآن";
    const track = el("div","timeline");
    const fill = el("i","timeline-fill");
    fill.style.width = Math.min(100, Math.max(0,(now-from)/span*100)) + "%";
    track.append(fill);
    const today = el("span","timeline-today"); today.style.insetInlineStart = Math.min(100,Math.max(0,(now-from)/span*100)) + "%";
    today.title = "اليوم";
    track.append(today);
    for (const st of starts) {
      const dot = el("span","timeline-dot" + (docDone(st.tag) ? " done" : st.at < now ? " late" : ""));
      dot.dataset.timelineTag = st.tag; dot.dataset.late = st.at < now ? "true" : "false"; dot.dataset.closed = deadlinePassed ? "true" : "false";
      dot.style.insetInlineStart = Math.min(100,Math.max(0,(st.at-from)/span*100)) + "%";
      dot.title = `${st.name} · ابدأ ${dateFmt(st.at)}`;
      dot.setAttribute("role","img");
      dot.setAttribute("aria-label", `${st.name} · ابدأ التجهيز ${dateFmt(st.at)} · ${docDone(st.tag) ? "جاهز" : st.at < now ? lateStatus : "قادم"}`);
      track.append(dot);
    }
    const desktop = el("div","timeline-desktop");
    desktop.append(track);
    const legend = el("div","timeline-legend");
    legend.append(el("span","","اليوم"), el("span","",`الإغلاق: ${dateFmt(deadline)}`));
    desktop.append(legend);
    const list = el("ul","timeline-list");
    for (const st of starts) {
      const li = el("li","");
      li.append(el("strong","",st.name));
      if (st.english && st.english !== st.name) {
        const english = el("span","doc-en",st.english);
        english.dir = "ltr";
        li.append(english);
      }
      li.append(document.createTextNode(`ابدأ ${dateFmt(st.at)}`));
      li.append(el("span","timeline-list-status",docDone(st.tag) ? " · ✓ جاهز" : st.at < now ? ` · ${lateStatus}` : ""));
      li.dataset.timelineTag = st.tag; li.dataset.late = st.at < now ? "true" : "false"; li.dataset.closed = deadlinePassed ? "true" : "false";
      list.append(li);
    }
    desktop.append(list);
    timeline.append(desktop);
    // Mobile: fully vertical dated steps (today + documents + closing)
    const vertical = el("ol","timeline-vertical");
    const steps = [
      { at: now, kind: "today", title: "اليوم", detail: dateFmt(now), status: "أنت هنا" },
      ...starts.map((st) => ({ at: st.at, kind: "doc", tag: st.tag,
        title: st.name, english: st.english,
        detail: `ابدأ التجهيز: ${dateFmt(st.at)}`,
        status: docDone(st.tag) ? "✓ جاهز" : st.at < now ? lateStatus : "قادم" })),
      { at: deadline, kind: "closing", title: "إغلاق التقديم", detail: dateFmt(deadline), status: "الموعد النهائي" },
    ].sort((a,b)=>a.at-b.at);
    for (const step of steps) {
      const li = el("li",`timeline-step ${step.kind}` + (step.tag && docDone(step.tag) ? " done" : step.tag && step.at < now ? " late" : ""));
      if (step.tag) {
        li.dataset.timelineTag = step.tag;
        li.dataset.late = step.at < now ? "true" : "false";
        li.dataset.closed = deadlinePassed ? "true" : "false";
      }
      const title = el("strong","",step.title);
      if (step.english && step.english !== step.title) {
        const english = el("span","doc-en",step.english);
        english.dir = "ltr";
        title.append(english);
      }
      li.append(el("span","timeline-step-dot"), title,
        el("span","timeline-step-date",step.detail), el("span","timeline-step-status",step.status));
      vertical.append(li);
    }
    timeline.append(vertical);
  }
  // Private notes (this device only for now; no account column yet)
  const notes = el("section","card");
  notes.append(el("h2","","ملاحظاتك الخاصة"));
  notes.append(el("p","muted","اكتب ما تريد تذكّره عن هذه المنحة: روابط، أسماء، أفكار لخطاب الدافع. ملاحظاتك تُحفظ على هذا الجهاز ضمن نطاق حسابك الحالي، وتُزامَن مع حسابك عند تسجيل الدخول."));
  let allNotes = readScoped("radar-notes");
  const noteArea = document.createElement("textarea");
  noteArea.className = "notes-area"; noteArea.rows = 5; noteArea.maxLength = 5000;
  noteArea.placeholder = "مثال: أطلب خطاب التوصية من دكتور… قبل نهاية الشهر"; noteArea.setAttribute("aria-label","ملاحظاتك الخاصة عن هذه المنحة");
  const initialNoteValue = allNotes[s.id] || "";
  noteArea.value = initialNoteValue;
  let noteUserEdited = false;
  noteArea.addEventListener("input",()=>{ noteUserEdited = noteArea.value !== initialNoteValue; });
  const noteRow = el("div","row");
  const noteSave = el("button","btn btn-gold","حفظ الملاحظات"); noteSave.type = "button";
  const noteMsg = el("p","msg"); noteMsg.setAttribute("role","status");
  let noteAccountFetchFailed = false;
  let noteAccountFetchPending = reqScope !== "guest";
  if (noteAccountFetchPending) noteSave.disabled = true;
  const settleNoteFetch = () => { noteAccountFetchPending = false; if (noteSave.isConnected) noteSave.disabled = false; };
  if (reqScope !== "guest") {
    sb.from("scholarship_notes").select("note").eq("user_id", reqScope).eq("scholarship_id", s.id).maybeSingle()
      .then(({ data, error }) => {
        if (seq !== detailLoadSeq || localScope !== reqScope) return;
        settleNoteFetch();
        if (error) {
          noteAccountFetchFailed = true;
          noteMsg.textContent = "تعذر جلب ملاحظتك من الحساب الآن؛ المعروض نسخة هذا الجهاز فقط";
          return;
        }
        if (data?.note == null) return;
        if (noteUserEdited || noteArea.value !== initialNoteValue) {
          noteMsg.textContent = "وصلت ملاحظة محفوظة من حسابك؛ لم نستبدل ما كتبته الآن.";
          return;
        }
        noteArea.value = data.note; allNotes[s.id] = data.note;
        try{localStorage.setItem(`radar-notes:${reqScope}`,JSON.stringify(allNotes));}catch{}
      })
      .catch(()=>{
        if (seq !== detailLoadSeq || localScope !== reqScope) return;
        settleNoteFetch();
        noteAccountFetchFailed = true;
        noteMsg.textContent = "تعذر جلب ملاحظتك من الحساب الآن؛ المعروض نسخة هذا الجهاز فقط";
      });
  }
  noteSave.addEventListener("click",async ()=>{
    if(!sessionVerified || localScope!==reqScope){noteMsg.textContent="تعذر التحقق من جلستك؛ لم تُحفظ الملاحظة.";return;}
    const valueAtSave = noteArea.value;
    allNotes[s.id] = valueAtSave;
    try { localStorage.setItem(`radar-notes:${reqScope}`, JSON.stringify(allNotes)); noteMsg.textContent = "حُفظت ملاحظاتك على هذا الجهاز."; }
    catch { noteMsg.textContent = "تعذر الحفظ على هذا الجهاز."; }
    if (sb && reqScope !== "guest" && noteAccountFetchPending) {
      noteMsg.textContent = "حُفظت على هذا الجهاز؛ ما زلنا نجلب ملاحظة حسابك، فلم نزامن بعد حتى لا نكتب فوقها. انتظر لحظة ثم احفظ مرة أخرى.";
    } else if (sb && reqScope !== "guest" && noteAccountFetchFailed) {
      // Never overwrite an account note we could not read first.
      noteMsg.textContent = "حُفظت على هذا الجهاز فقط؛ لم نكتب فوق ملاحظة حسابك لأن جلبها تعذر. حدّث الصفحة وحاول مرة أخرى للمزامنة.";
    } else if (sb && reqScope !== "guest") {
      noteSave.disabled = true;
      try {
        const { error } = await sb.from("scholarship_notes").upsert({ user_id: reqScope, scholarship_id: s.id, note: valueAtSave }, { onConflict: "user_id,scholarship_id" });
        if (localScope === reqScope) noteMsg.textContent = error ? "حُفظت على هذا الجهاز؛ تعذرت مزامنة الحساب الآن." : "حُفظت ملاحظاتك في حسابك وعلى هذا الجهاز.";
      } catch {
        if (localScope === reqScope) noteMsg.textContent = "حُفظت على هذا الجهاز؛ تعذرت مزامنة الحساب الآن.";
      } finally {
        if (noteSave.isConnected) noteSave.disabled = false;
      }
    }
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
    const icsMsg = el("p","msg"); icsMsg.setAttribute("role","status");
    btn.addEventListener("click",()=>{
      const parseDay=(value)=>{
        const text=String(value).trim();
        const dateOnly=text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if(dateOnly) return new Date(Date.UTC(Number(dateOnly[1]),Number(dateOnly[2])-1,Number(dateOnly[3])));
        const instant=parseDeadline(text);
        if(!instant) return null;
        const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(instant).map(p=>[p.type,Number(p.value)]));
        return new Date(Date.UTC(parts.year,parts.month-1,parts.day));
      };
      const deadline = parseDay(deadlineRaw);
      if(!deadline){ btn.textContent="الموعد غير صالح للتصدير"; return; }
      const esc = (t)=>String(t).replace(/\\/g,"\\\\").replace(/\r\n|\r|\n/g,"\\n").replace(/;/g,"\\;").replace(/,/g,"\\,");
      const fold=(line)=>{
        const out=[]; let cur="",bytes=0;
        for(const ch of line){ const n=new TextEncoder().encode(ch).length;
          if(bytes+n>73 && cur){ out.push(cur); cur=" "+ch; bytes=1+n; }
          else { cur+=ch; bytes+=n; } }
        out.push(cur); return out;
      };
      const day = (d)=>`${d.getUTCFullYear()}${String(d.getUTCMonth()+1).padStart(2,"0")}${String(d.getUTCDate()).padStart(2,"0")}`;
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
      const blob = new Blob([lines.flatMap(fold).join("\r\n")+"\r\n"], { type: "text/calendar;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `scholarship-${s.id}-dates.ics`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(()=>URL.revokeObjectURL(a.href), 4000);
      icsMsg.textContent = "تم تجهيز ملف المواعيد (.ics) وتنزيله؛ افتحه لإضافته إلى تقويمك.";
    });
    exportCard.append(btn, icsMsg);
  }

  paint();
  box.replaceChildren(hero,trust,compatibilityCard,fundingCard,...(missingCard?[missingCard]:[]),progress,...(timeline?[timeline]:[]),prep,beforePay,...(exportCard?[exportCard]:[]),notes,foot);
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
    // page (it would wipe unsaved notes, checks and open details).
    if (nextScope === lastAuthScope) return;
    lastAuthScope = nextScope;
    window.setTimeout(()=>load(session),0);
  });
  window.setTimeout(()=>{ if (!authBooted) load(); }, 3000);
} else {
  load(null);
}
