"use strict";

/* «رؤية عامة» standalone page: where the signed-in user stands in every
   scholarship they follow, plus the rough weekly time estimate.
   All DB/user data is rendered via textContent / DOM nodes, never innerHTML. */

const sb = typeof window.getRadarSupabaseClient === "function" ? window.getRadarSupabaseClient() : null;

const $ = (id) => document.getElementById(id);
const STAGE_LABELS = { interested: "مهتم", preparing: "أجهّز", applied: "قدّمت", result: "النتيجة" };
const MONTH_NAMES = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

/* Shared documents: a document type (tag) checked once counts as ready in
   every scholarship that asks for it. Old per-scholarship keys
   ("<scholarshipId>:<tag>") are migrated to tag keys and removed. */
let documentChecks = {};
const plainObject=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:{};
let localScope="guest";
function loadDocumentChecks(){
  let raw=null; const key=`radar-document-checks:${localScope}`;
  try{raw=localStorage.getItem(key);}catch{}
  try{documentChecks=plainObject(JSON.parse(raw||"{}"));}catch{documentChecks={};}
  migrateDocumentChecks();
}
function migrateDocumentChecks() {
  let changed = false;
  for (const key of Object.keys(documentChecks)) {
    const sep = key.indexOf(":");
    if (sep > 0) {
      const tag = key.slice(sep + 1);
      if (documentChecks[key]) documentChecks[tag] = true;
      delete documentChecks[key];
      changed = true;
    }
  }
  if (changed) {
    try { localStorage.setItem(`radar-document-checks:${localScope}`, JSON.stringify(documentChecks)); } catch { /* private mode */ }
  }
}
function docDone(tag) { return Boolean(documentChecks[tag]); }

function cairoWallToDate(y,m,d,h=23,mi=59,se=59){let utc=Date.UTC(y,m-1,d,h,mi,se);for(let i=0;i<3;i++){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(utc));const got=Object.fromEntries(parts.map(p=>[p.type,Number(p.value)]));const asUtc=Date.UTC(got.year,got.month-1,got.day,got.hour,got.minute,got.second);const wanted=Date.UTC(y,m-1,d,h,mi,se);const next=utc+(wanted-asUtc);if(next===utc)break;utc=next;}return new Date(utc);}
function parseDeadline(v){if(!v)return null;if(v instanceof Date||typeof v==="number")return new Date(v);const t=String(v).trim();let m=t.match(/^(\d{4})-(\d{2})-(\d{2})$/);if(m)return cairoWallToDate(+m[1],+m[2],+m[3]);m=t.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);if(m)return cairoWallToDate(+m[1],+m[2],+m[3],+m[4],+m[5],+(m[6]||0));const d=new Date(t);return isNaN(d)?null:d;}
function deadlineOf(cycle) {
  return parseDeadline(cycle?.closes_at_effective || cycle?.closes_on);
}
function countdownText(cycle) {
  const deadline = deadlineOf(cycle);
  if (!deadline) return "الموعد غير معلن";
  const ms = deadline.getTime() - Date.now();
  if (ms < 0) return "انتهى موعد هذه الدورة";
  const days = Math.floor(ms / 864e5);
  const hours = Math.floor((ms % 864e5) / 36e5);
  if (days > 0) return `متبقٍ ${days} يوم و${hours} ساعة`;
  if (hours > 0) return `متبقٍ ${hours} ساعة فقط`;
  const minutes = Math.max(1, Math.ceil(ms / 6e4));
  return `متبقٍ ${minutes} دقيقة فقط`;
}

function messageState(title, body, linkText, href) {
  const box = el("div", "empty");
  const mark = el("span", "empty-mark radar-pulse", "◎");
  mark.setAttribute("aria-hidden", "true");
  box.append(mark, el("strong", "", title), document.createTextNode(body));
  if (linkText && href) {
    const link = el("a", "btn btn-ghost detail-btn", linkText);
    link.href = href;
    box.append(document.createElement("br"), link);
  }
  return box;
}

function errorState() {
  const box = el("div", "empty");
  const mark = el("span", "empty-mark radar-pulse", "◎");
  mark.setAttribute("aria-hidden", "true");
  const retry = el("button", "btn btn-gold detail-btn", "حاول مرة أخرى");
  retry.type = "button";
  retry.addEventListener("click", () => loadOverview());
  const link = el("a", "btn btn-ghost detail-btn", "العودة إلى المنح");
  link.href = "scholarships.html";
  box.append(mark, el("strong", "", "تعذر تحميل الرؤية العامة"),
    document.createTextNode("تحقق من اتصالك ثم حاول مرة أخرى."),
    document.createElement("br"), retry, document.createTextNode(" "), link);
  return box;
}

/* ---------- Realistic time estimate (rough, shared documents counted once) ---------- */
const DOC_HOURS = { language: 40, research_plan: 20, motivation: 10, recommendation: 6,
  admission: 10, nomination: 10, apostille: 6, translation: 4,
  transcript: 3, degree: 3, birth_certificate: 3, residence: 3, medical: 3,
  photo: 3, passport: 3, cv: 3 };

function timeEstimate(rows) {
  const now = Date.now();
  const byTag = new Map(); // tag -> earliest deadline among scholarships needing it
  for (const r of rows) {
    if (!r.s || !r.deadline) continue;
    if (r.entry.stage === "applied" || r.entry.stage === "result") continue;
    if (r.deadline.getTime() < now) continue;
    for (const tag of r.tags) {
      if (docDone(tag)) continue;
      const prev = byTag.get(tag);
      if (!prev || r.deadline < prev) byTag.set(tag, r.deadline);
    }
  }
  if (!byTag.size) return null;
  let weekly = 0, total = 0;
  const byMonth = new Map();
  for (const [tag, deadline] of byTag) {
    const hours = DOC_HOURS[tag] ?? 3;
    total += hours;
    const weeks = Math.max((deadline.getTime() - now) / (7 * 864e5), 1);
    weekly += hours / weeks;
    const cairoParts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "numeric" }).formatToParts(deadline).map((part) => [part.type, Number(part.value)]));
    const key = `${cairoParts.year}-${cairoParts.month - 1}`;
    byMonth.set(key, (byMonth.get(key) || 0) + hours);
  }
  let busiest = null;
  for (const [key, hours] of byMonth) {
    if (!busiest || hours > busiest.hours) {
      const [y, m] = key.split("-").map(Number);
      busiest = { label: `${MONTH_NAMES[m]} ${y}`, hours };
    }
  }
  const verdict = weekly <= 3 ? "الوضع مريح، الوقت يكفي بهدوء."
    : weekly <= 7 ? "الوضع مشغول لكنه ممكن إذا بدأت الآن ولم تؤجل."
    : "الوضع مزدحم جدًا؛ فكّر في تأجيل منحة أو البدء فورًا بأثقل المستندات.";
  return { weekly, total, busiest, verdict };
}

function renderOverview(data, byCycle, documentsByScholarship) {
  const box = $("pipelineOverview");
  if (!box) return;
  const rows = data.map((entry) => {
    const found = byCycle.get(Number(entry.cycle_id));
    const s = found?.scholarship, cycle = found?.cycle;
    const tags = s ? (documentsByScholarship.get(s.id) || []) : [];
    const done = tags.filter((t) => docDone(t)).length;
    const deadline = cycle ? deadlineOf(cycle) : null;
    return { entry, s, cycle, tags, done, deadline };
  }).sort((a, b) => (a.deadline || Infinity) - (b.deadline || Infinity));
  const wrap = el("div", "card overview");
  const table = el("div", "overview-rows");
  for (const r of rows) {
    const row = el("a", "overview-row");
    if (r.s) row.href = `scholarship.html?id=${encodeURIComponent(r.s.id)}&return=${encodeURIComponent("overview.html" + location.search)}`;
    const pct = r.tags.length ? Math.round(r.done / r.tags.length * 100) : 0;
    row.append(el("strong", "", r.s?.name || "منحة محفوظة"));
    row.append(el("span", "stage-chip", STAGE_LABELS[r.entry.stage] || r.entry.stage));
    const meter = el("span", "meter mini"); meter.setAttribute("role","progressbar"); meter.setAttribute("aria-label","تقدم تجهيز المستندات"); meter.setAttribute("aria-valuemin","0"); meter.setAttribute("aria-valuemax","100"); meter.setAttribute("aria-valuenow",String(pct)); const fill = el("i", ""); fill.style.width = pct + "%"; meter.append(fill);
    row.append(meter);
    row.append(el("span", "muted", r.tags.length ? `${r.done}/${r.tags.length} مستندات` : ""));
    row.append(el("span", "muted", r.cycle ? countdownText(r.cycle) : ""));
    row.append(el("span", "muted", r.entry.next_step ? `التالي: ${r.entry.next_step}` : ""));
    table.append(row);
  }
  wrap.append(table);
  const estimate = timeEstimate(rows);
  if (estimate) {
    const est = el("div", "estimate");
    est.append(el("h4", "", "كم ساعة تحتاج أسبوعيًا؟ (تقدير تقريبي)"));
    est.append(el("p", "", `المستندات المتبقية تحتاج نحو ${Math.round(estimate.total)} ساعة تجهيز في المجمل، أي حوالي ${estimate.weekly.toFixed(1)} ساعة أسبوعيًا حتى مواعيد الإغلاق. ${estimate.verdict}`));
    if (estimate.busiest) est.append(el("p", "muted", `أزحم شهر في خطتك: ${estimate.busiest.label}. المستند المشترك بين أكثر من منحة يُحسب مرة واحدة فقط.`));
    wrap.append(est);
  }
  box.replaceChildren(wrap);
}

let overviewLoadSeq = 0;
let authBooted = false;
let lastAuthScope = null;

async function loadOverview(sessionArg) {
  const seq = ++overviewLoadSeq;
  const box = $("pipelineOverview");
  if (!box) return;
  if (!sb) {
    box.replaceChildren(messageState("البيانات غير مفعّلة بعد", "إعداد الاتصال لم يكتمل في هذه النسخة.", "العودة إلى القائمة الرئيسية", "index.html"));
    return;
  }
  try {
    let session = sessionArg;
    if (session === undefined) {
      const { data, error } = await sb.auth.getSession();
      if (seq !== overviewLoadSeq) return;
      if (error) throw error;
      session = data?.session || null;
    }
    const user = session?.user || null;
    const reqScope = user?.id || "guest";
    localScope = reqScope;
    loadDocumentChecks();
    if (user) {
      // Protected marks sync (falls back to account-scoped localStorage).
      const { data: marks, error: marksError } = await sb.from("checklist").select("requirement_tag,done").eq("user_id", user.id).eq("scope", "student");
      if (seq !== overviewLoadSeq) return;
      if (!marksError && Array.isArray(marks)) {
        for (const row of marks) documentChecks[row.requirement_tag] = Boolean(row.done);
        try { localStorage.setItem(`radar-document-checks:${reqScope}`, JSON.stringify(documentChecks)); } catch {}
      }
    }
    if (seq !== overviewLoadSeq) return;
    if (!user) {
      box.replaceChildren(messageState(
        "سجّل الدخول لترى رؤيتك العامة",
        "بعد تسجيل الدخول ومتابعة منحة، تظهر هنا مرحلة كل منحة وتقدم مستنداتها وخطوتك التالية.",
        "تسجيل الدخول",
        "account.html?return=overview.html"
      ));
      return;
    }
    const [s, c, docs, pipeline] = await Promise.all([
      sb.from("public_scholarships").select("id,name").order("name"),
      sb.from("public_cycles").select("id,scholarship_id,status,closes_on,closes_at_effective,last_verified").order("closes_on"),
      sb.from("public_scholarship_documents").select("scholarship_id,requirement_tag"),
      sb.from("pipeline").select("cycle_id,stage,next_step,updated_at").eq("user_id", user.id).order("updated_at", { ascending: false }),
    ]);
    if (seq !== overviewLoadSeq) return;
    const failed = [s, c, docs, pipeline].find((res) => res.error);
    if (failed) throw failed.error;
    if (!pipeline.data?.length) {
      box.replaceChildren(messageState(
        "لسه ما أضفتش منحة لقائمتك",
        "اختر منحة من صفحة المنح واضغط «تابع هذه المنحة»، وستظهر هنا رؤيتك العامة لكل منحك.",
        "تصفح المنح",
        "scholarships.html"
      ));
      return;
    }
    const documentsByScholarship = new Map();
    for (const doc of docs.data || []) {
      const list = documentsByScholarship.get(doc.scholarship_id) || [];
      if (!list.includes(doc.requirement_tag)) list.push(doc.requirement_tag);
      documentsByScholarship.set(doc.scholarship_id, list);
    }
    const cyclesByScholarship = new Map();
    for (const cycle of c.data || []) {
      const list = cyclesByScholarship.get(cycle.scholarship_id) || [];
      list.push(cycle);
      cyclesByScholarship.set(cycle.scholarship_id, list);
    }
    const byCycle = new Map();
    for (const scholarship of s.data || []) {
      for (const cycle of cyclesByScholarship.get(scholarship.id) || []) {
        byCycle.set(Number(cycle.id), { scholarship, cycle });
      }
    }
    if (seq !== overviewLoadSeq) return;
    renderOverview(pipeline.data, byCycle, documentsByScholarship);
  } catch (error) {
    if (seq !== overviewLoadSeq) return;
    console.error(error);
    box.replaceChildren(errorState());
  }
}

if (sb) {
  sb.auth.onAuthStateChange((event, session) => {
    const nextScope = session?.user?.id || "guest";
    if (!authBooted) {
      if (event !== "INITIAL_SESSION") return;
      authBooted = true;
      lastAuthScope = nextScope;
      window.setTimeout(() => loadOverview(session), 0);
      return;
    }
    // TOKEN_REFRESHED / USER_UPDATED for the same scope must not rebuild
    // the page or refetch; only an identity change reloads.
    if (nextScope === lastAuthScope) return;
    lastAuthScope = nextScope;
    window.setTimeout(() => loadOverview(session), 0);
  });
  // Safety net only: if INITIAL_SESSION never arrives, load via getSession.
  window.setTimeout(() => { if (!authBooted) loadOverview(); }, 3000);
} else {
  loadOverview(null);
}
