"use strict";

/* Scholarship Radar frontend.
   Security notes:
   - All DB/user data is rendered via textContent / DOM nodes, never innerHTML.
   - External URLs are allow-listed to http/https and opened with rel="noopener noreferrer".
   - Auth UI state is driven solely by sb.auth.onAuthStateChange. */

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
const RESEND_COOLDOWN_SECONDS = 60;
const STAGE_LABELS = { interested: "مهتم", preparing: "أجهّز", applied: "قدّمت", result: "النتيجة" };

let user = null;
let cyclesByScholarship = new Map();
let requirementsByTag = new Map();
let documentsByScholarship = new Map();
let eligibilityByScholarship = new Map();
let pipelineByCycle = new Map();
let profile = {};
let compareIds = new Set();
let documentChecks = {};
let lastPipeline = null; // { data, byCycle } for calendar refresh
let calendarCursor = null; // Date at first day of shown month
let allScholarships = [];
let activeFilter = "";
let advancedFilters = { country:"", degree:"", field:"", funding:"", language:"", status:"", fit:"" };
let documentPassport = {};
let scholarshipsLoaded = false;
let loadingScholarships = false;
let loadingPipeline = false;
let pipelineRefreshRequested = false;
let localScope = "guest";
let authBusy = false;
let resetBusy = false;
let logoutBusy = false;
let pendingConfirmationEmail = "";
let resendCooldownUntil = 0;
let resendTimer = null;
const addingCycleIds = new Set();
const PAGE = document.body?.dataset.page || "";
let recoveryMode = false;
let lastProfileRenderKey = "";
let profileAgeNationalityStorage = "device"; // server when available; device fallback is explicit in save messages

/* ---------- DOM helpers (no innerHTML for data) ---------- */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function dateFmt(value) {
  if (!value) return "غير معلن";
  const date = value instanceof Date ? value : parseDeadline(value);
  if (!date || Number.isNaN(date.getTime())) return "غير معلن";
  return new Intl.DateTimeFormat("ar-EG", { dateStyle: "medium", timeZone: "Africa/Cairo" }).format(date);
}
/* Deadline semantics: a date-only closes_on is the END of that day in
   Cairo, not UTC midnight. A naive timestamp is Cairo wall time. */
function cairoWallToDate(year, month, day, hour = 23, minute = 59, second = 59) {
  let utc = Date.UTC(year, month - 1, day, hour, minute, second);
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(utc));
    const got = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
    const asUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour, got.minute, got.second);
    const wanted = Date.UTC(year, month - 1, day, hour, minute, second);
    const next = utc + (wanted - asUtc);
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}
function parseDeadline(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const text = String(value).trim();
  const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) return cairoWallToDate(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]));
  const naive = text.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (naive) return cairoWallToDate(Number(naive[1]), Number(naive[2]), Number(naive[3]), Number(naive[4]), Number(naive[5]), Number(naive[6] || 0));
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}
function cairoTodayParts() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  return Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
}
function redirectUrl() {
  return new URL("account.html", window.location.href).href;
}
const RETURN_ALLOWLIST = new Set(["index.html", "scholarships.html", "pipeline.html", "overview.html", "calendar.html", "compare.html", "account.html"]);
function safeReturnPath(value) {
  if (!value) return "scholarships.html";
  try {
    const url = new URL(String(value), window.location.href);
    const file = url.pathname.split("/").pop() || "index.html";
    if (url.origin !== window.location.origin || !RETURN_ALLOWLIST.has(file)) return "scholarships.html";
    return file + url.search;
  } catch { return "scholarships.html"; }
}
function goAccount(reason, returnPath) {
  const current = (window.location.pathname.split("/").pop() || "scholarships.html") + window.location.search;
  const params = new URLSearchParams({ return: safeReturnPath(returnPath || current) });
  if (reason) params.set("reason", reason);
  window.location.href = `account.html?${params.toString()}`;
}

function readLocal(key, fallback) {
  try { const value = JSON.parse(localStorage.getItem(key)); return value ?? fallback; } catch { return fallback; }
}
function plainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function sanitizeCompareIds(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 3);
}
function scopedKey(base) { return `${base}:${localScope}`; }
function readScoped(base, fallback, validate) {
  /* Legacy unscoped keys are never adopted by an account (shared-device
     isolation). They are ignored here and only removed by explicit
     "clear device data". Guest data lives under the guest scope. */
  let raw = null;
  try { raw = localStorage.getItem(scopedKey(base)); } catch { /* private mode */ }
  let value = fallback;
  if (raw !== null) { try { value = JSON.parse(raw) ?? fallback; } catch { value = fallback; } }
  return validate ? validate(value) : value;
}
function loadLocalState() {
  profile = plainObject(readScoped("radar-profile-local", {}, plainObject));
  compareIds = new Set(sanitizeCompareIds(readScoped("radar-compare", [], sanitizeCompareIds)));
  documentChecks = plainObject(readScoped("radar-document-checks", {}, plainObject));
  documentPassport = plainObject(readScoped("radar-document-passport", {}, plainObject));
  migrateDocumentChecks();
}
function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}
/* Shared documents: a document type (tag) checked once counts as ready in
   every scholarship that asks for it. Old per-scholarship keys
   ("<scholarshipId>:<tag>") are migrated to tag keys and removed. */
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
  if (changed) writeLocal(scopedKey("radar-document-checks"), documentChecks);
}
function docDone(tag) { return Boolean(documentChecks[tag]); }
function setDocDone(tag, done) {
  documentChecks[tag] = done;
  writeLocal(scopedKey("radar-document-checks"), documentChecks);
  if (sb && user) sb.rpc("set_document_mark", { p_requirement_tag: tag, p_done: done })
    .then(({ error }) => { if (error) console.debug("document mark server sync unavailable", error.message); })
    .catch((error) => console.debug("document mark server sync unavailable", error));
  for (const box of document.querySelectorAll("[data-document-check]")) {
    if (box.dataset.documentCheck === tag) box.checked = done;
  }
}
const radarCore = window.RADAR_CORE || {};
function normalized(value) {
  return radarCore.normalizeSearchText
    ? radarCore.normalizeSearchText(value)
    : String(value || "").toLowerCase().replace(/[إأآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").trim();
}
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
  return `متبقٍ أقل من ساعة (${Math.max(1, Math.ceil(ms / 6e4))} دقيقة)`;
}

function matchesLevel(levelValue, target) {
  if (radarCore.matchesLevel) return radarCore.matchesLevel(levelValue, target);
  const level = ` ${normalized(levelValue)} `;
  if (target === "master") return /\b(master|masters|msc|ms|ma|m sc|m a)\b/.test(level) || level.includes(" ماجستير ");
  if (target === "phd") return /\b(phd|doctorate|doctoral|doctor)\b/.test(level) || level.includes(" دكتوراه ");
  if (target === "bachelor") return /\b(bachelor|bachelors|undergraduate|bsc|ba|b sc|b a)\b/.test(level) || level.includes(" بكالوريوس ");
  return false;
}
function positiveFieldsText(s) {
  const raw = `${s.fields || ""} ${s.name || ""} ${radarCore.stripNegatedClauses ? radarCore.stripNegatedClauses(s.search_aliases || "") : (s.search_aliases || "")}`;
  return radarCore.stripNegatedClauses ? `${radarCore.stripNegatedClauses(s.fields || "")} ${s.name || ""} ${radarCore.stripNegatedClauses(s.search_aliases || "")}` : raw;
}
function fundingLabel(value){return radarCore.fundingArabic?radarCore.fundingArabic({funding_type:value}).typeLabel:({full:"تمويل كامل",tuition_plus:"الرسوم وأكثر",partial:"تمويل جزئي"}[value]||"نوع التمويل غير معلن في البيانات المنظمة");}
function countryLabel(value){return radarCore.countryArabic?radarCore.countryArabic(value):(value||"الدولة غير معلنة في البيانات المنظمة");}
function levelLabel(value){return radarCore.levelArabic?radarCore.levelArabic(value):(value||"المستوى غير معلن في البيانات المنظمة");}
function fundingSummary(s){return radarCore.fundingArabic?radarCore.fundingArabic(s).summary:fundingLabel(s?.funding_type);}
function renderNearest(){
  const box=$("nearestDeadlines"); if(!box||!scholarshipsLoaded)return;
  const items=allScholarships.map(s=>({s,cycle:firstCycle(s)})).filter(x=>x.cycle&&deadlineOf(x.cycle)&&deadlineOf(x.cycle).getTime()>=Date.now()).sort((a,b)=>deadlineOf(a.cycle)-deadlineOf(b.cycle)).slice(0,3);
  if(!items.length){box.replaceChildren(emptyState("لا مواعيد قادمة منشورة الآن","تصفح المنح لرؤية الدورات المتوقعة والمصادر الرسمية.","تصفح المنح","scholarships.html"));return;}
  box.replaceChildren(...items.map(({s,cycle})=>{
    const card=el("article","nearest-card");const confirmed=cycle.status==="confirmed";
    card.append(el("span",`status ${confirmed?"confirmed":"expected"}`,confirmed?"موعد مؤكد":"موعد متوقع"),el("h3","",s.name||"منحة"),el("p","",[countryLabel(s.country),levelLabel(s.level),fundingLabel(s.funding_type)].filter(Boolean).join(" · ")),el("p","",`آخر موعد: ${dateFmt(cycle.closes_at_effective||cycle.closes_on)}`),el("p","",`آخر تحقق: ${dateFmt(cycle.last_verified)}`));
    const a=el("a","btn btn-ghost detail-btn","عرض التفاصيل ←");a.href=`scholarship.html?id=${encodeURIComponent(s.id)}`;card.append(a);return card;
  }));
}
function activeAdvancedEntries(){
  const labels={country:"الدولة",degree:"الدرجة",field:"المجال",funding:"التمويل",language:"اللغة",status:"حالة الموعد",fit:"التوافق الأولي"};
  const values={degree:{master:"ماجستير",phd:"دكتوراه",bachelor:"بكالوريوس"},funding:{full:"كامل",tuition_plus:"رسوم وأكثر",partial:"جزئي"},status:{confirmed:"موعد مؤكد",expected:"موعد متوقع",closing:"موعد إغلاق خلال 90 يومًا",open:"موعد إغلاق لم يمر"},fit:{"70":"70% فأكثر","50":"50% فأكثر"}};
  return Object.entries(advancedFilters).filter(([,v])=>v).map(([k,v])=>({key:k,label:`${labels[k]}: ${values[k]?.[v]||v}`}));
}
function renderFilterState(resultCount){
  const entries=activeAdvancedEntries();const count=$("filterCount");
  if(count){count.textContent=String(entries.length);count.classList.toggle("hidden",!entries.length);}
  const box=$("activeFilters");
  if(box){box.replaceChildren(...entries.map(({key,label})=>{const b=el("button","active-filter",`${label} ×`);b.type="button";b.setAttribute("aria-label",`إزالة فلتر ${label}`);b.addEventListener("click",()=>{advancedFilters[key]="";syncFilterInputs();syncCatalogUrl();renderCards();});return b;}));}
  const rc=$("resultCount");if(rc&&Number.isInteger(resultCount))rc.textContent=`${resultCount} منحة مطابقة`;
  const apply=$("applyFilters");if(apply&&Number.isInteger(resultCount))apply.textContent=`عرض النتائج (${resultCount})`;
}
function syncFilterInputs(){
  const map={country:"filterCountry",degree:"filterDegree",field:"filterField",funding:"filterFunding",language:"filterLanguage",status:"filterStatus",fit:"filterFit"};
  for(const [key,id] of Object.entries(map)) if($(id)) $(id).value=advancedFilters[key]||"";
}
function populateFilterOptions(){
  const select=$("filterCountry");if(!select)return;const current=advancedFilters.country;
  const countries=[...new Set(allScholarships.map(s=>s.country).filter(Boolean))].sort((a,b)=>String(a).localeCompare(String(b),"ar"));
  select.replaceChildren(new Option("كل الدول",""),...countries.map(c=>new Option(countryLabel(c),c)));select.value=countries.includes(current)?current:"";advancedFilters.country=select.value;
}
function matchesAdvanced(s,cycle){
  const f=advancedFilters;const hay=normalized([s.name,s.provider,s.country,s.level,radarCore.stripNegatedClauses?radarCore.stripNegatedClauses(s.fields||""):s.fields,s.funding_type,s.funding_coverage].filter(Boolean).join(" "));
  if(f.country&&s.country!==f.country)return false;
  if(f.degree&&!matchesLevel(s.level,f.degree))return false;
  if(f.field&&!(radarCore.matchesSearchText?radarCore.matchesSearchText(positiveFieldsText(s),f.field):normalized(positiveFieldsText(s)).includes(normalized(f.field))))return false;
  if(f.funding&&s.funding_type!==f.funding)return false;
  if(f.language&&!(radarCore.matchesSearchText?radarCore.matchesSearchText(hay,f.language):hay.includes(normalized(f.language))))return false;
  const deadline=deadlineOf(cycle);const days=deadline?(deadline.getTime()-Date.now())/864e5:null;
  if(f.status==="confirmed"&&cycle?.status!=="confirmed")return false;
  if(f.status==="expected"&&cycle?.status!=="expected")return false;
  if(f.status==="open"&&!(days!==null&&days>=0))return false;
  if(f.status==="closing"&&!(days!==null&&days>=0&&days<=90))return false;
  if(f.fit){const fitScore=compatibility(s,cycle).score;if(fitScore===null||fitScore<Number(f.fit))return false;}
  return true;
}
function clearAllFilters(){activeFilter="";advancedFilters={country:"",degree:"",field:"",funding:"",language:"",status:"",fit:""};if($("searchInput"))$("searchInput").value="";for(const chip of document.querySelectorAll(".chip[data-filter]")){const active=!(chip.dataset.filter||"");chip.classList.toggle("is-active",active);chip.setAttribute("aria-pressed",active?"true":"false");}syncFilterInputs();syncCatalogUrl();renderCards();}

function compatibility(s, cycle) {
  const readiness = radarCore.profileReadiness
    ? radarCore.profileReadiness(profile)
    : { completed: 0, sufficient: false, missing: ["ملفك الدراسي"], message: "أكمل ملفك لترى توافقك" };
  if (!readiness.sufficient) {
    return {
      score: null,
      needsProfile: true,
      completed: readiness.completed,
      missing: readiness.missing,
      reasons: [
        "لا نعرض نسبة توافق قبل وجود المستوى المستهدف والتخصص ومعلومتين إضافيتين على الأقل من ملفك.",
        `الناقص الآن: ${readiness.missing.join("، ")}.`,
        "التوافق بعد إكمال الملف مؤشر تنظيمي أولي، وليس احتمال قبول.",
      ],
      provisional: true,
    };
  }
  const reasons = [];
  let score = 0;
  const target = profile.target_level;
  if (!target) reasons.push("حدد المستوى المستهدف في ملفك لحساب أدق.");
  else if (matchesLevel(s.level, target)) {
    score += 30; reasons.push("المستوى يطابق هدفك (+30).");
  } else reasons.push("المستوى المعلن لا يطابق هدفك بوضوح (+0).");

  const field = normalized(profile.specialization);
  const fields = positiveFieldsText(s);
  const normalizedFields = ` ${normalized(fields)} `;
  const genericWords = new Set(["علوم", "علم", "دراسات", "عام", "عامه", "تخصص", "مجال", "science", "sciences", "studies", "general"]);
  const distinctive = field.split(/\s+/).filter((word) => word.length > 2 && !genericWords.has(word));
  const fieldMatches = Boolean(field) && (
    (radarCore.matchesSearchText && radarCore.matchesSearchText(fields, profile.specialization)) ||
    normalizedFields.includes(` ${field} `) ||
    (distinctive.length > 0 && distinctive.every((word) => normalizedFields.includes(` ${word} `)))
  );
  if (!field) reasons.push("أضف تخصصك لقياس ملاءمة المجال.");
  else if (fieldMatches) {
    score += 25; reasons.push("تخصصك يظهر ضمن مجالات المنحة (+25).");
  } else reasons.push("لم يظهر تخصصك صراحة في مجالات المنحة (+0).");

  const deadline = deadlineOf(cycle);
  const days = deadline ? (deadline.getTime() - Date.now()) / 864e5 : null;
  if (days === null) reasons.push("لا توجد دورة منشورة لحساب وقت التحضير.");
  else if (days < 0) reasons.push("الدورة منتهية، فلا وقت للتحضير (+0).");
  else if (days >= 60) { score += 20; reasons.push("لديك 60 يومًا أو أكثر للتحضير (+20)."); }
  else if (days >= 30) { score += 15; reasons.push("لديك من 30 إلى 59 يومًا للتحضير (+15)."); }
  else if (days >= 14) { score += 8; reasons.push("الوقت قصير: أقل من 30 يومًا (+8)."); }
  else { score += 3; reasons.push("الموعد قريب جدًا: أقل من 14 يومًا (+3)."); }

  if (s.funding_type === "full") { score += 15; reasons.push("التمويل مصنف كاملًا (+15)."); }
  else if (s.funding_type === "tuition_plus") { score += 10; reasons.push("التمويل يغطي الرسوم وأكثر (+10)."); }
  else if (s.funding_type === "partial") { score += 5; reasons.push("التمويل جزئي (+5)."); }
  else reasons.push("نوع التمويل غير مصنف بوضوح (+0).");

  const completed = readiness.completed;
  reasons.push(`اكتمال ملفك ${completed}/7؛ لا يضيف نقاطًا للتوافق، لكنه يجعل التقدير أدق.`);
  reasons.push("شروط مثل المعدل واللغة والعمر لا تُحسب رقميًا هنا لعدم نشر حدودها المنظمة؛ راجع شروط الأهلية والمصدر الرسمي.");
  return { score: Math.min(100, Math.round(score / 90 * 100)), reasons, provisional: completed < 7, needsProfile: false, completed };
}
function eligibilityReasons(s) {
  const labels = { nationality: "الجنسية", graduation: "سنة التخرج", english: "الإنجليزية", grade_min: "الحد الأدنى للمعدل", age_max: "الحد الأقصى للعمر", specialization: "التخصص", advisory: "شرط إرشادي" };
  const rules = eligibilityByScholarship.get(s.id) || [];
  if (!rules.length) return ["لم تُنشر قواعد أهلية منظمة لهذه المنحة بعد؛ راجع المصدر الرسمي."];
  return rules.map((rule) => `${labels[rule.kind] || rule.kind}: يوجد شرط منشور، لكن حدّه الرقمي غير متاح في الواجهة العامة الحالية؛ تحقق منه في المصدر الرسمي قبل الاعتماد عليه.`);
}

function setAuthMessage(text) {
  const msg = $("authMsg");
  if (msg) msg.textContent = text || "";
}

function emptyState(title, body, linkText, href) {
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

function errorState(title, body, onRetry) {
  const box = emptyState(title, body);
  const retry = el("button", "btn btn-ghost retry-btn", "حاول مرة أخرى");
  retry.type = "button";
  retry.addEventListener("click", onRetry);
  box.append(document.createElement("br"), retry);
  return box;
}

/* ---------- Scholarships ---------- */
async function loadScholarships() {
  const msg = $("loadMsg");
  const cards = $("cards");
  if (!sb) {
    if (msg) msg.textContent = "ضع مفتاح Supabase العام (anon/publishable) في config.js لتشغيل البيانات.";
    cards?.replaceChildren(emptyState("البيانات غير مفعّلة بعد", "إعداد الاتصال لم يكتمل في هذه النسخة.")); $("nearestDeadlines")?.replaceChildren(emptyState("تعذر تحميل المواعيد","تصفح المنح بعد اكتمال الاتصال.","تصفح المنح","scholarships.html"));
    return;
  }
  if (loadingScholarships) return;
  loadingScholarships = true;
  if (msg) msg.textContent = "جارٍ تحميل المنح…";
  cards?.setAttribute("aria-busy", "true");
  if (!scholarshipsLoaded && cards) {
    cards.replaceChildren(emptyState("جارٍ التحميل…", "نقرأ المنح الموثقة من قاعدة البيانات."));
  }
  try {
    const [s, c, req, docs, rules] = await Promise.all([
      queryPublicScholarships((columns) => sb.from("public_scholarships").select(columns).order("name")),
      sb.from("public_cycles").select("id,scholarship_id,status,closes_on,closes_at_effective,last_verified").order("closes_on"),
      sb.from("public_requirements").select("tag,name,lead_days,scope"),
      sb.from("public_scholarship_documents").select("scholarship_id,requirement_tag"),
      sb.from("public_eligibility_rules").select("scholarship_id,kind,source_url"),
    ]);
    const failed = [s, c, req, docs, rules].find((res) => res.error);
    if (failed) throw failed.error;
    requirementsByTag = new Map((req.data || []).map((item) => [item.tag, item]));
    documentsByScholarship = new Map();
    for (const doc of docs.data || []) {
      const list = documentsByScholarship.get(doc.scholarship_id) || [];
      if (!list.includes(doc.requirement_tag)) list.push(doc.requirement_tag);
      documentsByScholarship.set(doc.scholarship_id, list);
    }
    eligibilityByScholarship = new Map();
    for (const rule of rules.data || []) {
      const list = eligibilityByScholarship.get(rule.scholarship_id) || [];
      list.push(rule);
      eligibilityByScholarship.set(rule.scholarship_id, list);
    }
    cyclesByScholarship = new Map();
    for (const cycle of c.data || []) {
      const list = cyclesByScholarship.get(cycle.scholarship_id) || [];
      list.push(cycle);
      cyclesByScholarship.set(cycle.scholarship_id, list);
    }
    allScholarships = s.data || [];
    scholarshipsLoaded = true;
    if (msg) msg.textContent = "";
    populateFilterOptions();
    renderCards();
    renderNearest();
    if (user && ["scholarships","pipeline","calendar"].includes(PAGE)) loadPipeline();
  } catch (error) {
    console.error(error);
    if (msg) msg.textContent = "تعذر تحميل المنح الآن.";
    $("nearestDeadlines")?.replaceChildren(errorState("تعذر تحميل أقرب المواعيد","تحقق من اتصالك ثم حاول مرة أخرى.",()=>loadScholarships()));
    cards?.replaceChildren(
      errorState("حدث خطأ في التحميل", "تحقق من اتصالك ثم حاول مرة أخرى.", () => loadScholarships())
    );
  } finally {
    loadingScholarships = false;
    cards?.removeAttribute("aria-busy");
  }
}

function chooseCycle(cycles) {
  const sorted = [...(cycles || [])].sort((a, b) =>
    (deadlineOf(a)?.getTime() || Infinity) - (deadlineOf(b)?.getTime() || Infinity));
  const now = Date.now();
  return sorted.find((cycle) => {
    const deadline = deadlineOf(cycle);
    return deadline && deadline.getTime() >= now;
  }) || sorted[sorted.length - 1] || null;
}
function firstCycle(scholarship) {
  return chooseCycle(cyclesByScholarship.get(scholarship.id));
}

function renderCards() {
  const cards = $("cards");
  if (!cards || !scholarshipsLoaded) return;
  const q = $("searchInput")?.value || "";
  const list = allScholarships.filter((s) => {
    const cycle = firstCycle(s);
    if (!matchesAdvanced(s,cycle)) return false;
    if (activeFilter === "__confirmed" && cycle?.status !== "confirmed") return false;
    if (activeFilter === "__full" && s.funding_type !== "full") return false;
    if (activeFilter === "__closing") {
      const deadline = cycle?.closes_at_effective || cycle?.closes_on;
      if (!deadline) return false;
      const days = ((parseDeadline(deadline)?.getTime() || NaN) - Date.now()) / 864e5;
      if (!Number.isFinite(days) || days < 0 || days > 90) return false;
    }
    const hay = radarCore.scholarshipSearchText
      ? radarCore.scholarshipSearchText(s)
      : normalized([s.name, s.provider, s.country, s.level, s.fields, s.funding_type, s.funding_coverage].filter(Boolean).join(" "));
    if (activeFilter === "__master" && !matchesLevel(s.level, "master")) return false;
    if (activeFilter === "__phd" && !matchesLevel(s.level, "phd")) return false;
    if (activeFilter && !activeFilter.startsWith("__") && !(radarCore.matchesSearchText ? radarCore.matchesSearchText(hay, activeFilter) : hay.includes(normalized(activeFilter)))) return false;
    return !q || (radarCore.matchesScholarshipSearch ? radarCore.matchesScholarshipSearch(s, q) : hay.includes(normalized(q)));
  });
  const sortMode = $("sortSelect")?.value || "deadline";
  const openness = (s) => {
    const deadline = deadlineOf(firstCycle(s));
    if (deadline && deadline.getTime() >= Date.now()) return 0; // open first
    if (!deadline) return 1; // unpublished cycle next
    return 2; // closed last
  };
  list.sort((a, b) => {
    const group = openness(a) - openness(b);
    if (group) return group;
    if (sortMode === "compatibility") return (compatibility(b, firstCycle(b)).score ?? -1) - (compatibility(a, firstCycle(a)).score ?? -1);
    if (sortMode === "name") return String(a.name || "").localeCompare(String(b.name || ""), "ar");
    const da = deadlineOf(firstCycle(a))?.getTime() || Infinity;
    const db = deadlineOf(firstCycle(b))?.getTime() || Infinity;
    return openness(a) === 2 ? db - da : da - db;
  });
  renderFilterState(list.length);
  if (!list.length) {
    if(allScholarships.length){
      const readiness=radarCore.profileReadiness?radarCore.profileReadiness(profile):{sufficient:true};
      const box=advancedFilters.fit&&!readiness.sufficient
        ? emptyState("أكمل ملفك لترى توافقك","فلتر التوافق يحتاج المستوى والتخصص ومعلومتين إضافيتين على الأقل؛ قبلها لا نعرض نسبة أو نرتب بها.","أكمل ملفك","account.html#profile")
        : emptyState("ما لقيناش نتائج بهذه الاختيارات","جرّب كلمة عربية أو إنجليزية مختلفة مثل زراعة أو ألمانيا أو ماجستير، أو غيّر الفلاتر.");
      const clear=el("button","btn btn-ghost","مسح الفلاتر");clear.type="button";clear.addEventListener("click",clearAllFilters);box.append(document.createElement("br"),clear);cards.replaceChildren(box);
    }
    else cards.replaceChildren(emptyState("لا توجد منح منشورة وموثقة بعد", "ننشر المنحة فقط بعد التحقق من مصدرها الرسمي. عد قريبًا."));

    renderCompare();
    return;
  }
  cards.replaceChildren(...list.map(renderScholarship));
  renderCompare();
}

function renderScholarship(s) {
  const cycle = firstCycle(s);
  const article = el("article", "scholarship");
  if (cycle) {
    const topRow = el("div", "card-top");
    const confirmedTop = cycle.status === "confirmed";
    topRow.append(el("span", `status ${confirmedTop ? "confirmed" : "expected"}`, confirmedTop ? "موعد مؤكد" : "موعد متوقع"),
      el("span", "verified", `آخر تحقق: ${dateFmt(cycle.last_verified)}`));
    article.append(topRow);
  }
  article.append(el("h3", "", s.name || "منحة"));
  const detailBtn = el("a", "btn btn-ghost detail-btn", "عرض تفاصيل المنحة ←");
  detailBtn.href = `scholarship.html?id=${encodeURIComponent(s.id)}`;
  article.append(detailBtn);
  const meta = [s.provider, countryLabel(s.country), levelLabel(s.level), s.fields].filter(Boolean).join(" · ");
  if (meta) article.append(el("p", "meta", meta));
  article.append(el("p", "funding-summary", fundingSummary(s)));

  const coverageLabels = [["الرسوم",s.covers_tuition],["الراتب/المعيشة",s.covers_stipend],["السكن",s.covers_housing],["التأمين",s.covers_insurance],["السفر",s.covers_travel]]
    .filter(([,v]) => v === "yes" || v === "partial" || v === true)
    .map(([label,v]) => v === "partial" ? `${label} جزئيًا` : label);
  if (coverageLabels.length) {
    const tags = el("div", "tags"); tags.setAttribute("aria-label", "ما تغطيه المنحة");
    for (const label of coverageLabels) tags.append(el("span", "tag", label));
    article.append(tags);
  }

  const match = compatibility(s, cycle);
  const box = el("div", `compatibility${match.needsProfile ? " compatibility-empty" : ""}`);
  const head = el("div", "compatibility-head");
  const reasons = el("ul", "reason-list");
  for (const reason of match.reasons) reasons.append(el("li", "", reason));
  const reasonBox = el("details", "compat-reasons why-not-fit");
  reasonBox.append(el("summary", "", match.needsProfile ? "ما الناقص في ملفي؟" : "لماذا هذا التوافق؟"), reasons);
  if (match.needsProfile || match.score === null) {
    head.append(el("strong", "", "أكمل ملفك لترى توافقك"));
    const cta = el("a", "btn btn-gold profile-cta-link", "أكمل ملفك");
    cta.href = "account.html#profile";
    box.append(head,
      el("small", "", `اكتمال ملفك ${match.completed}/7. لا نعرض نسبة مضللة قبل المستوى والتخصص ومعلومتين إضافيتين على الأقل.`),
      cta, reasonBox);
  } else {
    head.append(el("strong", "", "توافق أولي من بيانات ملفك"), el("span", "compatibility-score", `${match.score}%`));
    const meter = el("div", "meter"); meter.setAttribute("role", "progressbar"); meter.setAttribute("aria-label", "درجة التوافق المبدئي"); meter.setAttribute("aria-valuemin", "0"); meter.setAttribute("aria-valuemax", "100"); meter.setAttribute("aria-valuenow", String(match.score)); const fill = el("i"); fill.style.width = `${match.score}%`; meter.append(fill);
    box.append(head, meter, el("small", "", "توافق أولي فقط؛ أهلية التقديم تحددها الجهة المانحة، وليس احتمال قبول."), reasonBox);
  }
  article.append(box);

  const deadline = el("div", "deadline");
  if (cycle) {
    const confirmed = cycle.status === "confirmed";
    const days = deadlineOf(cycle) ? (deadlineOf(cycle).getTime() - Date.now()) / 864e5 : 999;
    deadline.append(el("span", "", "آخر موعد للتقديم"), el("strong", "", dateFmt(cycle.closes_at_effective || cycle.closes_on)),
      el("span", `status ${confirmed ? "confirmed" : "expected"}`, confirmed ? "موعد مؤكد" : "موعد متوقع"),
      el("span", `countdown${days <= 14 ? " urgent" : ""}`, countdownText(cycle)));
    article.append(deadline, el("p", "verified", `آخر تحقق من المصدر: ${dateFmt(cycle.last_verified)}`));
  } else {
    deadline.append(el("span", "", "لا توجد دورة تقديم منشورة حاليًا"));
    article.append(deadline);
  }

  const eligibility = el("details", "service-box");
  eligibility.append(el("summary", "", "أسباب وشروط الأهلية"));
  const er = el("ul", "reason-list");
  for (const reason of eligibilityReasons(s)) er.append(el("li", "", reason));
  eligibility.append(er); article.append(eligibility);

  const docsBox = el("details", "service-box");
  docsBox.append(el("summary", "", "قائمة المستندات ومواعيد تجهيزها"));
  const tags = documentsByScholarship.get(s.id) || [];
  if (!tags.length) docsBox.append(el("p", "", "لم تُربط مستندات منظمة بهذه المنحة بعد؛ راجع المصدر الرسمي."));
  else {
    const list = el("ul", "checklist");
    for (const tag of tags) {
      const req = requirementsByTag.get(tag) || { name: tag, lead_days: 0 };
      const item = el("li"); const label = el("label");
      const check = document.createElement("input"); check.type = "checkbox"; check.checked = docDone(tag); check.dataset.documentCheck = tag;
      const guide = (window.REQUIREMENT_GUIDES||{})[tag]; const text = el("span", "", guide ? `${guide.name} · ${req.name}` : (req.name || tag));
      const due = deadlineOf(cycle) ? new Date(deadlineOf(cycle).getTime() - Number(req.lead_days || 0) * 864e5) : null;
      text.append(el("small", "", `ابدأ قبل الموعد بـ${req.lead_days || 0} يوم${due ? ` · تاريخ مقترح: ${dateFmt(due)}` : ""} · علامة الجاهزية تُحفظ على هذا الجهاز، وتُزامَن مع حسابك عند تسجيل الدخول؛ راجع صلاحية المستند لكل منحة`));
      label.append(check, text); item.append(label); list.append(item);
    }
    docsBox.append(list);
  }
  article.append(docsBox);

  const actions = el("div", "card-actions");
  const cycleId = Number(cycle?.id);
  if (cycle && Number.isInteger(cycleId) && cycleId > 0) {
    const saved = pipelineByCycle.has(cycleId);
    const add = el("button", "btn btn-gold", addingCycleIds.has(cycleId) ? "جارٍ الإضافة…" : saved ? "✓ محفوظة في قائمتي" : "تابع هذه المنحة");
    add.type = "button"; add.dataset.add = String(cycleId); add.disabled = addingCycleIds.has(cycleId) || saved;
    actions.append(add);
  }
  const compareLabel = el("label", "compare-toggle");
  const compare = document.createElement("input"); compare.type = "checkbox"; compare.checked = compareIds.has(Number(s.id)); compare.dataset.compare = String(s.id);
  compareLabel.append(compare, document.createTextNode("قارن")); actions.append(compareLabel);
  const officialUrl = safeUrl(s.official_url);
  if (officialUrl) {
    const link = el("a", "source-link", "تحقق من المصدر الرسمي ↗");
    link.href = officialUrl; link.target = "_blank"; link.rel = "noopener noreferrer"; actions.append(link);
  }
  article.append(actions);

  const report = el("details", "service-box");
  report.append(el("summary", "", "الإبلاغ عن خطأ في البيانات"));
  const form = el("form", "report-form"); form.dataset.reportScholarship = String(s.id);
  const label = el("label", "", "ما الخطأ؟ اذكر المعلومة والتصحيح إن عرفته");
  const textarea = document.createElement("textarea"); textarea.required = true; textarea.minLength = 3; textarea.maxLength = 1000; textarea.name = "message";
  label.append(textarea);
  const submit = el("button", "btn btn-ghost", user ? "إرسال البلاغ" : "سجّل الدخول للإبلاغ"); submit.type = "submit";
  form.append(label, submit, el("p", "msg")); report.append(form); article.append(report);
  return article;
}

function renderCompare() {
  const box = $("compareCards");
  if (!box) return;
  const selected = allScholarships.filter((s) => compareIds.has(Number(s.id)));
  const fullLink = $("compareFullLink");
  if (!selected.length) {
    if (fullLink) fullLink.replaceChildren();
    box.replaceChildren(emptyState("خلّي قرارك أوضح", "أضف منحتين أو ثلاثًا لمقارنة الشروط والتمويل والمواعيد.", "تصفح المنح", "scholarships.html"));
    return;
  }
  const summary = el("div", "compare-summary card");
  summary.append(el("strong", "", `اخترت ${selected.length} ${selected.length === 1 ? "منحة" : "منح"} للمقارنة`));
  const names = el("ul", "compare-names");
  for (const item of selected) names.append(el("li", "", item.name || "منحة"));
  summary.append(names);
  box.replaceChildren(summary);
  if (fullLink) {
    const a = el("a", "btn btn-gold", "افتح صفحة المقارنة الكاملة ←");
    a.href = `compare.html?ids=${selected.map((item) => encodeURIComponent(item.id)).join(",")}`;
    fullLink.replaceChildren(a);
  }
}

async function addPipeline(cycleId, button) {
  if (!Number.isInteger(cycleId) || cycleId <= 0 || addingCycleIds.has(cycleId)) return;
  if (!user) {
    goAccount("follow");
    return;
  }
  addingCycleIds.add(cycleId);
  let saved = false;
  if (button) {
    button.disabled = true;
    button.textContent = "جارٍ الإضافة…";
  }
  try {
    const { error } = await sb.rpc("add_pipeline_entry", { p_cycle_id: cycleId, p_stage: "interested" });
    if (error) throw error;
    saved = true;
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "أُضيفت المنحة إلى قائمتك.";
    await loadPipeline();
  } catch (error) {
    console.error(error);
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "تعذر الإضافة. قد تكون وصلت لحد النسخة المجانية أو انتهت الدورة.";
  } finally {
    addingCycleIds.delete(cycleId);
    if (button && button.isConnected) {
      if (saved || pipelineByCycle.has(cycleId)) {
        button.disabled = true;
        button.textContent = "✓ محفوظة في قائمتي";
      } else {
        button.disabled = false;
        button.textContent = "تابع هذه المنحة";
      }
    }
    updateSavedButtons();
  }
}

function updateSavedButtons() {
  for (const button of document.querySelectorAll("[data-add]")) {
    const saved = pipelineByCycle.has(Number(button.dataset.add));
    button.disabled = saved || addingCycleIds.has(Number(button.dataset.add));
    button.textContent = saved ? "✓ محفوظة في قائمتي" : "تابع هذه المنحة";
  }
}

/* ---------- Pipeline ---------- */
function clearPipeline(message) {
  pipelineByCycle = new Map();
  lastPipeline = null;
  const today=$("todayStep");if(today){today.classList.add("hidden");today.replaceChildren();}const passport=$("documentPassport");if(passport){passport.classList.add("hidden");$("passportList")?.replaceChildren();}
  renderCalendar();
  $("pipelineCards")?.replaceChildren();
  $("pipelineCards")?.removeAttribute("aria-busy");
  if ($("pipelineMsg")) $("pipelineMsg").textContent = message || "";
}


function renderTodayStep(data,byCycle){
  const box=$("todayStep");if(!box)return;
  const rows=(data||[]).map(entry=>({entry,...(byCycle.get(Number(entry.cycle_id))||{})})).filter(x=>x.scholarship);
  if(!rows.length){box.classList.add("hidden");box.replaceChildren();return;}
  const rank=x=>{const d=deadlineOf(x.cycle);return [x.entry.next_step?0:1,d?d.getTime():Infinity];};
  rows.sort((a,b)=>rank(a)[0]-rank(b)[0]||rank(a)[1]-rank(b)[1]);const x=rows[0];const cycle=x.cycle;const confirmed=cycle?.status==="confirmed";
  box.classList.remove("hidden");box.replaceChildren(el("p","eyebrow","خطوة اليوم"),el("h2","",x.entry.next_step||`راجع مرحلة «${STAGE_LABELS[x.entry.stage]||x.entry.stage}» في ${x.scholarship.name}`),el("p","today-meta",`${x.scholarship.name} · ${cycle?`${confirmed?"موعد مؤكد":"موعد متوقع"}: ${dateFmt(cycle.closes_at_effective||cycle.closes_on)}`:"لا توجد دورة منشورة"}${cycle&&!confirmed?" · لا نعتبره تأخيرًا لأن الموعد غير مؤكد":""}`));
  const a=el("a","btn btn-gold","افتح تفاصيل المنحة");a.href=`scholarship.html?id=${encodeURIComponent(x.scholarship.id)}`;box.append(a);
}
function renderDocumentPassport(data,byCycle){
  const box=$("documentPassport"),list=$("passportList");if(!box||!list)return;
  const tags=[...new Set((data||[]).flatMap(entry=>documentsByScholarship.get(byCycle.get(Number(entry.cycle_id))?.scholarship?.id)||[]))];
  if(!tags.length){box.classList.add("hidden");list.replaceChildren();return;}
  box.classList.remove("hidden");
  list.replaceChildren(...tags.map(tag=>{
    const req=requirementsByTag.get(tag)||{name:tag};const guide=(window.REQUIREMENT_GUIDES||{})[tag];const saved=plainObject(documentPassport[tag]);
    const row=el("div","passport-row");const title=el("div");title.append(el("strong","",guide?`${guide.name} · ${req.name}`:req.name),document.createElement("br"),el("span","storage-label","محفوظ على هذا الجهاز فقط"));
    row.append(title);
    const fields=[["issue","تاريخ الإصدار","date"],["valid_until","صالح حتى","date"],["language","اللغة","text"]];
    for(const [key,label,type] of fields){const lab=el("label","",label);const input=document.createElement("input");input.type=type;input.value=saved[key]||"";input.dataset.passportTag=tag;input.dataset.passportField=key;if(type==="text")input.placeholder="عربي / English";input.addEventListener("change",()=>{documentPassport[tag]={...plainObject(documentPassport[tag]),[key]:input.value};writeLocal(scopedKey("radar-document-passport"),documentPassport);});lab.append(input);row.append(lab);}
    return row;
  }));
}

async function loadPipeline() {
  if (!sb || !user) {
    clearPipeline("سجّل الدخول لعرض المنح التي تتابعها.");
    return;
  }
  if (loadingPipeline) { pipelineRefreshRequested = true; return; }
  loadingPipeline = true;
  const requestedUserId = user.id;
  const cards = $("pipelineCards");
  cards?.setAttribute("aria-busy", "true");
  if ($("pipelineMsg")) $("pipelineMsg").textContent = "جارٍ تحميل قائمتك…";
  try {
    const { data, error } = await sb
      .from("pipeline")
      .select("cycle_id,stage,next_step,updated_at")
      .eq("user_id", requestedUserId)
      .order("updated_at", { ascending: false });
    if (error) throw error;
    if (!user || user.id !== requestedUserId) return; // account changed while loading
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "";
    if (!data?.length) {
      pipelineByCycle = new Map();
      lastPipeline = null;
      renderCalendar(); renderTodayStep([],new Map()); renderDocumentPassport([],new Map());
      cards?.replaceChildren(
        emptyState("لسه ما أضفتش منحة لقائمتك", "اختر المنح التي تريد متابعتها وستظهر خطوتك التالية هنا.", "تصفح المنح", "scholarships.html")
      );
      return;
    }
    pipelineByCycle = new Map(data.map((entry) => [Number(entry.cycle_id), entry]));
    const byCycle = new Map();
    for (const s of allScholarships) for (const cycle of cyclesByScholarship.get(s.id) || []) byCycle.set(Number(cycle.id), { scholarship: s, cycle });
    lastPipeline = { data, byCycle };
    renderCalendar(); renderTodayStep(data,byCycle); renderDocumentPassport(data,byCycle);
    cards?.replaceChildren(...data.map((entry) => {
      const found = byCycle.get(Number(entry.cycle_id));
      const article = el("article", "scholarship pipeline-card");
      article.append(el("h3", "", found?.scholarship?.name || "منحة محفوظة في قائمتك"));
      if (found?.scholarship) {
        const detailBtn = el("a", "btn btn-ghost detail-btn", "عرض تفاصيل المنحة ←");
        detailBtn.href = `scholarship.html?id=${encodeURIComponent(found.scholarship.id)}`;
        article.append(detailBtn);
      }
      if (found?.cycle) article.append(el("p", "countdown", `${countdownText(found.cycle)} · آخر موعد ${dateFmt(found.cycle.closes_at_effective || found.cycle.closes_on)}`));
      const controls = el("form", "pipeline-controls"); controls.dataset.pipelineCycle = String(entry.cycle_id);
      const stageLabel = el("label", "", "مرحلة المتابعة");
      const stage = document.createElement("select"); stage.name = "stage";
      for (const [value,label] of Object.entries(STAGE_LABELS)) { const o=el("option","",label); o.value=value; o.selected=entry.stage===value; stage.append(o); }
      stageLabel.append(stage);
      const nextLabel = el("label", "", "الخطوة التالية");
      const next = document.createElement("input"); next.type="text"; next.name="next_step"; next.maxLength=300; next.value=entry.next_step || ""; next.placeholder="مثال: تجهيز خطاب الدافع"; nextLabel.append(next);
      const row = el("div", "row");
      const save = el("button", "btn btn-gold", "حفظ المرحلة"); save.type="submit";
      const remove = el("button", "btn danger-btn", "إلغاء المتابعة"); remove.type="button"; remove.dataset.removePipeline=String(entry.cycle_id);
      row.append(save, remove);
      controls.append(stageLabel, nextLabel, row, el("p","msg"));
      article.append(controls);
      if (found?.scholarship) {
        const s = found.scholarship, cycle = found.cycle;
        const prep = el("details", "service-box"); prep.open = entry.stage === "preparing";
        prep.append(el("summary", "", "كل ما تحتاج تجهيزه لهذه المنحة"));
        const tags = documentsByScholarship.get(s.id) || [];
        if (!tags.length) prep.append(el("p", "", "لم تُربط مستندات منظمة بهذه المنحة بعد؛ راجع المصدر الرسمي."));
        else {
          const list = el("ul", "checklist");
          for (const tag of tags) {
            const req = requirementsByTag.get(tag) || { name: tag, lead_days: 0 };
            const item = el("li"); const label = el("label");
            const check = document.createElement("input"); check.type = "checkbox"; check.checked = docDone(tag); check.dataset.documentCheck = tag;
            const guide = (window.REQUIREMENT_GUIDES||{})[tag]; const text = el("span", "", guide ? `${guide.name} · ${req.name}` : (req.name || tag));
            const due = deadlineOf(cycle) ? new Date(deadlineOf(cycle).getTime() - Number(req.lead_days || 0) * 864e5) : null;
            label.append(check, text); item.append(label);
            const timing = el("details", "doc-timing");
            timing.append(el("summary", "", "التوقيت والتفاصيل"),
              el("small", "", `ابدأ قبل الموعد بـ${req.lead_days || 0} يوم${due ? ` · تاريخ مقترح: ${dateFmt(due)}` : ""} · علامة الجاهزية تُحفظ على هذا الجهاز، وتُزامَن مع حسابك عند تسجيل الدخول؛ راجع صلاحية المستند لكل منحة`));
            item.append(timing); list.append(item);
          }
          prep.append(list);
        }
        const elig = el("details", "service-box");
        elig.append(el("summary", "", "أسباب وشروط الأهلية"));
        const er = el("ul", "reason-list");
        for (const reason of eligibilityReasons(s)) er.append(el("li", "", reason));
        elig.append(er);
        article.append(prep, elig);
      }
      return article;
    }));
    updateSavedButtons();
  } catch (error) {
    console.error(error);
    if (!user || user.id !== requestedUserId) return;
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "تعذر تحميل قائمتك.";
    cards?.replaceChildren(errorState("حدث خطأ في التحميل", "حاول مرة أخرى.", () => loadPipeline()));
  } finally {
    loadingPipeline = false;
    cards?.removeAttribute("aria-busy");
    if (pipelineRefreshRequested) {
      pipelineRefreshRequested = false;
      loadPipeline();
    }
  }
}

/* ---------- Profile ---------- */
function fillProfileForm() {
  if (!$("profileLevel")) return;
  $("profileLevel").value = profile.target_level || "";
  $("profileField").value = profile.specialization || "";
  $("profileGrade").value = profile.grade_pct ?? "";
  $("profileEnglish").value = profile.english_level || "";
  $("profileGraduation").value = profile.graduation_year ?? "";
  $("profileAge").value = profile.age ?? "";
  $("profileNationality").value = profile.nationality || "";
}
async function syncProtectedUserState() {
  if (!sb || !user) return;
  const uid = user.id;
  try {
    const [marksRes, compareRes] = await Promise.all([
      sb.from("checklist").select("requirement_tag,done").eq("user_id", uid).eq("scope", "student"),
      sb.from("compare_selection").select("scholarship_id,position").eq("user_id", uid).order("position"),
    ]);
    if (!user || user.id !== uid) return;
    if (!marksRes.error && Array.isArray(marksRes.data)) {
      for (const row of marksRes.data) documentChecks[row.requirement_tag] = Boolean(row.done);
      writeLocal(scopedKey("radar-document-checks"), documentChecks);
      for (const box of document.querySelectorAll("[data-document-check]")) box.checked = Boolean(documentChecks[box.dataset.documentCheck]);
      // Upload account-scoped local marks the server does not have yet.
      const serverTags = new Set(marksRes.data.map((r) => r.requirement_tag));
      for (const [tag, done] of Object.entries(documentChecks)) {
        if (done && !serverTags.has(tag)) sb.rpc("set_document_mark", { p_requirement_tag: tag, p_done: true })
          .then(({ error }) => { if (error) console.debug("document mark upload unavailable", error.message); })
          .catch((error) => console.debug("document mark upload unavailable", error));
      }
    }
    if (!compareRes.error && Array.isArray(compareRes.data)) {
      if (compareRes.data.length) {
        compareIds = new Set(compareRes.data.map((r) => Number(r.scholarship_id)).filter(Boolean).slice(0, 3));
        writeLocal(scopedKey("radar-compare"), [...compareIds]);
      } else if (compareIds.size) {
        sb.rpc("set_compare_selection", { p_scholarship_ids: [...compareIds] })
          .then(({ error }) => { if (error) console.debug("compare selection upload unavailable", error.message); })
          .catch((error) => console.debug("compare selection upload unavailable", error));
      }
      for (const box of document.querySelectorAll("[data-compare]")) box.checked = compareIds.has(Number(box.dataset.compare));
      if (PAGE === "scholarships") renderCompare();
    }
  } catch (error) { console.debug("protected user state sync unavailable", error); }
}
async function loadProfile() {
  const requestedUserId = user?.id || null;
  const local = plainObject(readScoped("radar-profile-local", {}, plainObject));
  profile = user ? { age: local.age, nationality: local.nationality } : { ...local };
  profileAgeNationalityStorage = "device";
  if (sb && user) {
    let { data, error } = await sb.from("profiles")
      .select("grade_pct,english_level,graduation_year,specialization,target_level,age_years,age_recorded_on,nationality,last_active_at")
      .eq("user_id", requestedUserId).maybeSingle();
    if ((user?.id || null) !== requestedUserId) return;
    if (error) {
      // If server columns are unavailable, keep the honest device-only fallback for
      // age/nationality while still loading the pre-06 profile columns.
      const fallback = await sb.from("profiles")
        .select("grade_pct,english_level,graduation_year,specialization,target_level")
        .eq("user_id", requestedUserId).maybeSingle();
      if ((user?.id || null) !== requestedUserId) return;
      data = fallback.data; error = fallback.error;
    } else {
      profileAgeNationalityStorage = "server";
      if (data) {
        const serverAge = data.age_years ?? null;
        const serverNationality = data.nationality || "";
        profile = { ...profile, ...data, age: serverAge ?? local.age ?? null,
                    nationality: serverNationality || local.nationality || "" };
        // One-time account-scoped migration: upload local values only where
        // the server is empty; never overwrite a server value from a device.
        const patch = {};
        if (serverAge == null && Number.isInteger(local.age) && local.age >= 18 && local.age <= 100) {
          patch.age_years = local.age;
          patch.age_recorded_on = new Date().toISOString().slice(0, 10);
        }
        if (!serverNationality && typeof local.nationality === "string" && local.nationality.trim()) {
          patch.nationality = local.nationality.trim().slice(0, 80);
        }
        if (Object.keys(patch).length) {
          const migrated = await sb.from("profiles").update(patch)
            .eq("user_id", requestedUserId).select("user_id");
          if ((user?.id || null) !== requestedUserId) return;
          if (migrated.error || migrated.data?.length !== 1) {
            profileAgeNationalityStorage = "device";
            console.debug("age/nationality migration unavailable", migrated.error?.message);
          }
        }
      }
    }
    if (!error && data && profileAgeNationalityStorage !== "server") profile = { ...profile, ...data };
    else if (error) console.error(error);
  }
  fillProfileForm();
  const key = JSON.stringify(profile);
  if (PAGE === "scholarships" && key !== lastProfileRenderKey) {
    lastProfileRenderKey = key;
    renderCards();
  }
}
async function handleProfileSubmit(event) {
  event.preventDefault();
  const numberOrNull = (id) => $(id).value === "" ? null : Number($(id).value);
  profile = {
    target_level: $("profileLevel").value || null,
    specialization: $("profileField").value.trim(),
    grade_pct: numberOrNull("profileGrade"),
    english_level: $("profileEnglish").value || null,
    graduation_year: numberOrNull("profileGraduation"),
    age: numberOrNull("profileAge"),
    nationality: $("profileNationality").value.trim(),
  };
  const msg = $("profileMsg");
  if (profile.age !== null && (!Number.isInteger(profile.age) || profile.age < 18 || profile.age > 100)) {
    msg.textContent = "حسابات Alpha للبالغين: أدخل عمرًا صحيحًا من 18 إلى 100، أو اتركه فارغًا.";
    return;
  }
  profile.nationality = profile.nationality.slice(0, 80);
  writeLocal(scopedKey("radar-profile-local"), { age: profile.age, nationality: profile.nationality });
  if (!user || !sb) {
    writeLocal(scopedKey("radar-profile-local"), profile);
    msg.textContent = "حُفظ ملفك على هذا الجهاز. سجّل الدخول لحفظ الحقول المدعومة في حسابك.";
  } else {
    const baseProfile = {
      user_id: user.id,
      target_level: profile.target_level,
      specialization: profile.specialization,
      grade_pct: profile.grade_pct,
      english_level: profile.english_level,
      graduation_year: profile.graduation_year,
      updated_at: new Date().toISOString(),
    };
    let { data: savedProfile, error } = await sb.from("profiles").upsert({
      ...baseProfile,
      age_years: profile.age,
      age_recorded_on: profile.age === null ? null : new Date().toISOString().slice(0, 10),
      nationality: profile.nationality || null,
    }, { onConflict: "user_id" }).select("user_id");
    if (!error && savedProfile?.length === 1) {
      profileAgeNationalityStorage = "server";
      msg.textContent = "حُفظ ملفك في حسابك، بما فيه العمر والجنسية.";
    } else {
      // Server-column fallback: save the older profile fields
      // and label age/nationality as device-only instead of claiming sync.
      const fallback = await sb.from("profiles").upsert(baseProfile, { onConflict: "user_id" }).select("user_id");
      profileAgeNationalityStorage = "device";
      msg.textContent = fallback.error || fallback.data?.length !== 1
        ? "حُفظ العمر والجنسية على الجهاز، لكن تعذر حفظ ملف الحساب الآن."
        : "حُفظت بيانات الملف الأساسية. تعذر تأكيد حفظ العمر والجنسية في الحساب الآن، فبقيا على هذا الجهاز مؤقتًا.";
      console.debug("age/nationality server sync unavailable", error?.message || "no row returned");
    }
  }
  lastProfileRenderKey = JSON.stringify(profile);
  if (PAGE === "scholarships") renderCards();
}

/* ---------- Auth UI ---------- */
function renderAuth() {
  const authBox = $("authBox");
  if (authBox) {
    authBox.replaceChildren();
    const link = el("a", "auth-chip-link", user?.email || "تسجيل الدخول");
    link.href = "account.html";
    link.title = user?.email || "تسجيل الدخول";
    authBox.append(link);
  }
  $("authForm")?.classList.toggle("hidden", Boolean(user) || recoveryMode);
  $("authTabs")?.classList.toggle("hidden", Boolean(user) || recoveryMode);
  const authCardTitle = $("authCardTitle");
  if (authCardTitle) authCardTitle.textContent = recoveryMode ? "استعادة كلمة السر" : user ? "أنت مسجل الدخول" : "حسابك في رادار المنح";
  $("logout")?.classList.toggle("hidden", !user || recoveryMode);
  $("accountTools")?.classList.toggle("hidden", !user || recoveryMode);
  $("resetForm")?.classList.toggle("hidden", !recoveryMode);
  const onboarding=$("onboarding"); if(onboarding){const dismissed=readScoped("radar-onboarding-dismissed",false,v=>v===true);onboarding.classList.toggle("hidden",!user||dismissed);}
  const heroCta = $("heroAuthCta");
  if (heroCta) {
    heroCta.textContent = user ? "✓ تم تسجيل دخولك — اذهب إلى قائمتي" : "أكمل ملفك لترى توافقك";
    heroCta.href = user ? "pipeline.html" : "account.html#profile";
  }
  if (user) hideCheckEmail();
  else if (PAGE === "pipeline" || PAGE === "calendar") {
    clearPipeline("سجّل الدخول لعرض المنح التي تتابعها.");
  }
}

function showCheckEmail(email) {
  pendingConfirmationEmail = email;
  $("checkEmailText").textContent = `أرسلنا رسالة تأكيد إلى ${email}. افتح الرابط فيها لإكمال إنشاء الحساب، ثم سجّل الدخول.`;
  $("checkEmail").classList.remove("hidden");
  startResendCooldown();
}

function hideCheckEmail() {
  $("checkEmail")?.classList.add("hidden");
}

function startResendCooldown() {
  resendCooldownUntil = Date.now() + RESEND_COOLDOWN_SECONDS * 1000;
  updateResendButton();
  window.clearInterval(resendTimer);
  resendTimer = window.setInterval(updateResendButton, 1000);
}

function updateResendButton() {
  const button = $("resendConfirmation");
  if (!button) return;
  const remaining = Math.ceil((resendCooldownUntil - Date.now()) / 1000);
  if (remaining > 0) {
    button.disabled = true;
    button.textContent = `إعادة إرسال رسالة التأكيد (${remaining} ثانية)`;
  } else {
    button.disabled = false;
    button.textContent = "إعادة إرسال رسالة التأكيد";
    window.clearInterval(resendTimer);
    resendTimer = null;
  }
}

function setAuthBusy(busy) {
  authBusy = busy;
  for (const button of $("authForm")?.querySelectorAll("button") || []) button.disabled = busy;
  for (const id of ["tabLogin", "tabSignup"]) { const tab = $(id); if (tab) tab.disabled = busy; }
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  if (authBusy) return;
  if (!sb) {
    setAuthMessage("الإعدادات غير مكتملة بعد.");
    return;
  }
  const mode = event.submitter?.dataset.mode || $("authSubmit")?.dataset.mode || "login";
  const email = $("email").value.trim();
  const password = $("password").value;
  if (mode === "signup" && password.length < 10) {
    setAuthMessage("كلمة السر يجب أن تكون 10 أحرف على الأقل.");
    return;
  }
  setAuthBusy(true);
  setAuthMessage(mode === "signup" ? "جارٍ إنشاء الحساب…" : "جارٍ تسجيل الدخول…");
  try {
    if (mode === "signup") {
      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: redirectUrl(), data: { invite_code: ($('inviteCode')?.value || '').trim().toUpperCase() } },
      });
      if (error) throw error;
      if (!data.session) {
        setAuthMessage("تحقق من بريدك لإكمال إنشاء الحساب. لو ما لقيتش الإيميل في الوارد، دور في Spam / الرسائل غير المرغوبة وعلّمه إنه مش Spam.");
        showCheckEmail(email);
      } else {
        setAuthMessage("تم إنشاء الحساب وتسجيل الدخول.");
      }
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      setAuthMessage("تم تسجيل الدخول.");
    }
  } catch (error) {
    console.error(error);
    const message = String(error?.message || "").toLowerCase();
    if (message.includes("email not confirmed")) {
      setAuthMessage("بريدك لم يُؤكَّد بعد. افتح رسالة التأكيد أو أعد إرسالها.");
      showCheckEmail(email);
    } else if (message.includes("invalid login credentials")) {
      setAuthMessage("البريد أو كلمة السر غير صحيحة.");
    } else if (message.includes("already registered") || message.includes("already been registered")) {
      setAuthMessage("تعذر إنشاء الحساب بهذه البيانات. جرّب تسجيل الدخول أو استعادة كلمة السر إذا كان لديك حساب.");
    } else if (message.includes("database error") || message.includes("saving new user")) {
      setAuthMessage(mode === "signup" ? "تعذر إنشاء الحساب. تأكد من كود الدعوة، فالنسخة التجريبية بالدعوات فقط وكل كود يستخدم مرة واحدة." : "تعذر تسجيل الدخول الآن. حاول مرة أخرى بعد قليل.");
    } else if (message.includes("invite")) {
      setAuthMessage("كود الدعوة غير صحيح أو مستخدم من قبل. النسخة التجريبية بالدعوات فقط.");
    } else if (message.includes("password")) {
      setAuthMessage("كلمة السر لا تستوفي الشروط. استخدم 10 أحرف على الأقل.");
    } else {
      setAuthMessage("تعذر إتمام العملية. تحقق من البيانات وحاول مرة أخرى.");
    }
  } finally {
    $("password").value = "";
    setAuthBusy(false);
  }
}

async function handleResendConfirmation() {
  if (!sb || !pendingConfirmationEmail || Date.now() < resendCooldownUntil) return;
  const button = $("resendConfirmation");
  button.disabled = true;
  try {
    const { error } = await sb.auth.resend({
      type: "signup",
      email: pendingConfirmationEmail,
      options: { emailRedirectTo: redirectUrl(), data: { invite_code: ($('inviteCode')?.value || '').trim().toUpperCase() } },
    });
    if (error) throw error;
    setAuthMessage("أعدنا إرسال رسالة التأكيد. لو ما لقيتش الإيميل في الوارد، دور في Spam / الرسائل غير المرغوبة وعلّمه إنه مش Spam.");
  } catch (error) {
    console.error(error);
    setAuthMessage("تعذر إعادة الإرسال الآن. انتظر قليلًا ثم حاول مرة أخرى.");
  } finally {
    startResendCooldown();
  }
}

async function handleForgotPassword() {
  if (authBusy) return;
  if (!sb) {
    setAuthMessage("الإعدادات غير مكتملة بعد.");
    return;
  }
  const email = $("email").value.trim();
  if (!email || !$("email").checkValidity()) {
    setAuthMessage("اكتب بريدك الإلكتروني أولًا، ثم اضغط «نسيت كلمة السر؟».");
    $("email").focus();
    return;
  }
  setAuthBusy(true);
  try {
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl() });
    if (error) throw error;
    setAuthMessage("إذا كان هذا البريد مسجلًا، فستصلك رسالة لاستعادة كلمة السر. افتح الرابط فيها لتعيين كلمة سر جديدة. لو ما لقيتش الإيميل في الوارد، دور في Spam / الرسائل غير المرغوبة وعلّمه إنه مش Spam.");
  } catch (error) {
    console.error(error);
    setAuthMessage("تعذر إرسال رسالة الاستعادة الآن. حاول مرة أخرى لاحقًا.");
  } finally {
    setAuthBusy(false);
  }
}

async function handleResetSubmit(event) {
  event.preventDefault();
  if (resetBusy || !sb) return;
  const password = $("newPassword").value;
  const confirmation = $("confirmPassword").value;
  if (password.length < 10) {
    setAuthMessage("كلمة السر الجديدة يجب أن تكون 10 أحرف على الأقل.");
    return;
  }
  if (password !== confirmation) {
    setAuthMessage("كلمتا السر غير متطابقتين.");
    return;
  }
  resetBusy = true;
  for (const button of $("resetForm").querySelectorAll("button")) button.disabled = true;
  try {
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;
    recoveryMode = false;
    renderAuth();
    setAuthMessage("تم تعيين كلمة السر الجديدة. يمكنك الآن متابعة المنح.");
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  } catch (error) {
    console.error(error);
    setAuthMessage("تعذر تعيين كلمة السر. قد يكون رابط الاستعادة منتهيًا؛ اطلب رابطًا جديدًا.");
  } finally {
    $("newPassword").value = "";
    $("confirmPassword").value = "";
    resetBusy = false;
    for (const button of $("resetForm").querySelectorAll("button")) button.disabled = false;
  }
}

async function handleLogout() {
  if (logoutBusy || !sb) return;
  logoutBusy = true;
  $("logout").disabled = true;
  try {
    const { error } = await sb.auth.signOut();
    if (error) throw error;
    setAuthMessage("تم تسجيل الخروج.");
  } catch (error) {
    console.error(error);
    setAuthMessage("تعذر تسجيل الخروج الآن. حاول مرة أخرى.");
  } finally {
    logoutBusy = false;
    $("logout").disabled = false;
  }
}


async function touchMyActivity() {
  if (!sb || !user) return;
  const uid = user.id;
  const today = new Date().toISOString().slice(0, 10);
  if (readScoped("radar-activity-touch", "", (v) => typeof v === "string" ? v : "") === today) return;
  const { error } = await sb.rpc("touch_my_activity");
  if (!user || user.id !== uid) return;
  if (error) { console.debug("activity touch unavailable", error.message); return; }
  writeLocal(scopedKey("radar-activity-touch"), today);
}

/* ---------- Account tools ---------- */
function accountToolsMessage(text) { const m = $("accountToolsMsg"); if (m) m.textContent = text || ""; }
async function handleChangePassword(event) {
  event.preventDefault();
  if (!sb || !user) return;
  const password = $("changePassword").value;
  if (password.length < 10) { accountToolsMessage("كلمة السر يجب أن تكون 10 أحرف على الأقل."); return; }
  const button = event.submitter || $("changePasswordForm")?.querySelector("button[type=submit]");
  if (button) button.disabled = true;
  try {
    const { error } = await sb.auth.updateUser({ password });
    $("changePassword").value = "";
    accountToolsMessage(error ? "تعذر تغيير كلمة السر الآن." : "تم تغيير كلمة السر.");
    if (error) console.error(error);
  } finally { if (button?.isConnected) button.disabled = false; }
}
async function handleLogoutAll() {
  if (!sb || !user) return;
  const button = $("logoutAll"); if (button) button.disabled = true;
  try {
    const { error } = await sb.auth.signOut({ scope: "global" });
    accountToolsMessage(error ? "تعذر تسجيل الخروج من كل الجلسات الآن." : "تم تسجيل الخروج من كل الجلسات.");
    if (error) console.error(error);
  } finally { if (button?.isConnected) button.disabled = false; }
}
async function handleExportData() {
  if (!sb || !user) return;
  accountToolsMessage("جارٍ تجهيز نسخة بياناتك…");
  try {
    const [profileRes, pipelineRes, reportsRes, checklistRes, notesRes, compareRes] = await Promise.all([
      sb.from("profiles").select("*").eq("user_id", user.id),
      sb.from("pipeline").select("*").eq("user_id", user.id),
      sb.from("reports").select("*").eq("user_id", user.id),
      sb.from("checklist").select("*").eq("user_id", user.id),
      sb.from("scholarship_notes").select("*").eq("user_id", user.id),
      sb.from("compare_selection").select("*").eq("user_id", user.id),
    ]);
    const failed = [profileRes, pipelineRes, reportsRes].find((r) => r.error);
    if (failed) throw failed.error;
    const serverProfile = Array.isArray(profileRes.data) ? (profileRes.data[0] || {}) : {};
    const localProfile = plainObject(readScoped("radar-profile-local", {}, plainObject));
    const ageNationality = {
      age_years: serverProfile.age_years ?? localProfile.age ?? null,
      age_recorded_on: serverProfile.age_recorded_on ?? null,
      nationality: serverProfile.nationality ?? localProfile.nationality ?? "",
      storage: ("age_years" in serverProfile || "nationality" in serverProfile)
        ? "server_profile" : "device_only_fallback",
    };
    const payload = {
      exported_at: new Date().toISOString(),
      account: { id: user.id, email: user.email },
      profile: profileRes.data || [],
      age_nationality: ageNationality,
      pipeline: pipelineRes.data || [],
      reports: reportsRes.data || [],
      protected_state: {
        checklist: checklistRes.error ? [] : (checklistRes.data || []),
        scholarship_notes: notesRes.error ? [] : (notesRes.data || []),
        compare_selection: compareRes.error ? [] : (compareRes.data || []),
        unavailable: [
          ...(checklistRes.error ? ["checklist"] : []),
          ...(notesRes.error ? ["scholarship_notes"] : []),
          ...(compareRes.error ? ["compare_selection"] : []),
        ],
      },
      device_only: {
        profile_local: readScoped("radar-profile-local", {}, plainObject),
        compare_ids: [...compareIds],
        document_checks: documentChecks,
        notes: readScoped("radar-notes", {}, plainObject),
        document_passport: documentPassport,
        onboarding_dismissed: readScoped("radar-onboarding-dismissed", false, v=>v===true),
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "scholarship-radar-my-data.json";
    document.body.append(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    accountToolsMessage("نزّلت نسخة بياناتك JSON.");
  } catch (error) {
    console.error(error);
    accountToolsMessage("تعذر تصدير البيانات الآن.");
  }
}
async function handleDeleteAccount() {
  if (!sb || !user) return;
  if ($("deleteConfirm").value.trim() !== "DELETE") {
    accountToolsMessage("اكتب DELETE بالضبط لتأكيد حذف الحساب.");
    return;
  }
  /* Self-deletion needs a server-side RPC (delete_my_account) running as
     the authenticated user; the anon client cannot delete auth users.
     Never fake success if the RPC is not installed yet. */
  const deleteButton = $("deleteAccount"); if (deleteButton) deleteButton.disabled = true;
  const { error } = await sb.rpc("delete_my_account");
  if (error) {
    if (deleteButton?.isConnected) deleteButton.disabled = false;
    console.error(error);
    accountToolsMessage("تعذر تنفيذ حذف الحساب الآن، ولم يُحذف حسابك. حاول مرة أخرى أو تواصل مع إدارة النسخة التجريبية.");
    return;
  }
  try {
    for (const base of ["radar-profile-local", "radar-compare", "radar-document-checks", "radar-notes", "radar-document-passport", "radar-onboarding-dismissed", "radar-activity-touch"]) {
      localStorage.removeItem(scopedKey(base));
    }
  } catch { /* account is deleted server-side; browser cleanup is best-effort */ }
  await sb.auth.signOut({ scope: "global" }).catch(() => {});
  accountToolsMessage("تم حذف حسابك وبيانات هذا الجهاز المرتبطة به.");
}

/* ---------- Wiring ---------- */
function syncCatalogUrl() {
  if (PAGE !== "scholarships") return;
  const params = new URLSearchParams();
  const q = $("searchInput")?.value.trim();
  if (q) params.set("q", q);
  if (activeFilter) params.set("filter", activeFilter);
  for(const [k,v] of Object.entries(advancedFilters)) if(v) params.set(k,v);
  const sort = $("sortSelect")?.value;
  if (sort && sort !== "deadline") params.set("sort", sort);
  const query = params.toString();
  history.replaceState(null, "", window.location.pathname + (query ? `?${query}` : ""));
}
function applyCatalogUrl() {
  if (PAGE !== "scholarships") return;
  const params = new URLSearchParams(window.location.search);
  const q = params.get("q") || "";
  if ($("searchInput")) $("searchInput").value = q.slice(0, 120);
  const allowedFilters = new Set(["", "__master", "__phd", "__closing", "__confirmed", "__full"]);
  const allowedAdvanced={degree:new Set(["","master","phd","bachelor"]),funding:new Set(["","full","tuition_plus","partial"]),status:new Set(["","confirmed","expected","closing","open"]),fit:new Set(["","50","70"])};
  for(const k of Object.keys(advancedFilters)){const v=(params.get(k)||"").slice(0,80);advancedFilters[k]=allowedAdvanced[k]&&!allowedAdvanced[k].has(v)?"":v;}
  syncFilterInputs();
  activeFilter = allowedFilters.has(params.get("filter") || "") ? (params.get("filter") || "") : "";
  for (const chip of document.querySelectorAll(".chip[data-filter]")) {
    const active = (chip.dataset.filter || "") === activeFilter;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", active ? "true" : "false");
  }
  const sort = params.get("sort");
  if ($("sortSelect") && ["deadline", "compatibility", "name"].includes(sort)) $("sortSelect").value = sort;
}
function wireEvents() {
  let searchTimer = null;
  $("heroSearch")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const q = $("searchInput")?.value.trim() || "";
    if (PAGE === "home") {
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (activeFilter) params.set("filter", activeFilter);
      window.location.href = "scholarships.html" + (params.toString() ? `?${params}` : "");
      return;
    }
    syncCatalogUrl();
    renderCards();
  });
  $("searchInput")?.addEventListener("input", () => {
    if (PAGE !== "scholarships") return;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { syncCatalogUrl(); renderCards(); }, 180);
  });

  for (const chip of document.querySelectorAll(".chip[data-filter]")) {
    chip.setAttribute("aria-pressed", chip.classList.contains("is-active") ? "true" : "false");
    chip.addEventListener("click", () => {
      for (const other of document.querySelectorAll(".chip[data-filter]")) {
        other.classList.remove("is-active");
        other.setAttribute("aria-pressed", "false");
      }
      chip.classList.add("is-active");
      chip.setAttribute("aria-pressed", "true");
      activeFilter = chip.dataset.filter || "";
      if (PAGE === "home") {
        const params = new URLSearchParams();
        const q = $("searchInput")?.value.trim();
        if (q) params.set("q", q);
        if (activeFilter) params.set("filter", activeFilter);
        window.location.href = "scholarships.html" + (params.toString() ? `?${params}` : "");
        return;
      }
      syncCatalogUrl();
      renderCards();
    });
  }

  $("sortSelect")?.addEventListener("change", () => { syncCatalogUrl(); renderCards(); });
  $("openFilters")?.addEventListener("click",()=>{const d=$("advancedFilters");if(d?.showModal)d.showModal();else d?.setAttribute("open","");});
  const filterMap={filterCountry:"country",filterDegree:"degree",filterField:"field",filterFunding:"funding",filterLanguage:"language",filterStatus:"status",filterFit:"fit"};
  let filterDebounce = null;
  for(const [id,key] of Object.entries(filterMap)) $(id)?.addEventListener("input",event=>{advancedFilters[key]=event.target.value;if(key==="funding"&&activeFilter==="__full"&&advancedFilters.funding!=="full"){activeFilter="";for(const chip of document.querySelectorAll(".chip[data-filter]")){const active=!(chip.dataset.filter||"");chip.classList.toggle("is-active",active);chip.setAttribute("aria-pressed",active?"true":"false");}}if(event.target.type==="search"){window.clearTimeout(filterDebounce);filterDebounce=window.setTimeout(renderCards,180);}else renderCards();});
  $("advancedFilters")?.addEventListener("keydown",event=>{if(event.key==="Enter"&&event.target.matches("input"))event.preventDefault();});
  $("advancedFilters")?.addEventListener("close",()=>{syncCatalogUrl();renderCards();});
  $("clearFilters")?.addEventListener("click",clearAllFilters);
  $("skipOnboarding")?.addEventListener("click",()=>{writeLocal(scopedKey("radar-onboarding-dismissed"),true);$("onboarding")?.classList.add("hidden");});
  $("profileForm")?.addEventListener("submit", handleProfileSubmit);
  $("clearProfile")?.addEventListener("click", () => {
    try {
      for (const base of ["radar-profile-local", "radar-compare", "radar-document-checks", "radar-notes", "radar-document-passport", "radar-onboarding-dismissed", "radar-activity-touch"]) {
        localStorage.removeItem(scopedKey(base));
        localStorage.removeItem(base); // legacy unscoped, shared-device safety
      }
      compareIds = new Set();
      documentChecks = {};
      documentPassport = {};
    } catch {
      $("profileMsg").textContent = "تعذر مسح بيانات الجهاز من هذا المتصفح.";
      return;
    }
    profile = {};
    fillProfileForm(); if (PAGE === "scholarships") renderCards();
    $("profileMsg").textContent = "مُسحت بيانات الجهاز لهذا الحساب. بيانات الحساب المحفوظة لم تُحذف.";
  });
  $("cards")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-add]");
    if (!button || button.disabled) return;
    addPipeline(Number(button.dataset.add), button);
  });
  $("cards")?.addEventListener("change", (event) => {
    if (event.target.matches("[data-document-check]")) {
      setDocDone(event.target.dataset.documentCheck, event.target.checked);
    }
    if (event.target.matches("[data-compare]")) {
      const id = Number(event.target.dataset.compare);
      if (event.target.checked && compareIds.size >= 3) {
        event.target.checked = false;
        $("loadMsg").textContent = "يمكن مقارنة 3 منح كحد أقصى.";
        return;
      }
      event.target.checked ? compareIds.add(id) : compareIds.delete(id);
      writeLocal(scopedKey("radar-compare"), [...compareIds]);
      if (sb && user) sb.rpc("set_compare_selection", { p_scholarship_ids: [...compareIds] })
        .then(({ error }) => { if (error) console.debug("compare server sync unavailable", error.message); })
        .catch((error) => console.debug("compare server sync unavailable", error));
      renderCompare();
    }
  });
  $("cards")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-report-scholarship]");
    if (!form) return;
    event.preventDefault();
    const msg = form.querySelector(".msg");
    if (!user || !sb) { goAccount("report"); return; }
    const message = form.elements.message.value.trim();
    const scholarshipId = Number(form.dataset.reportScholarship);
    if (!Number.isInteger(scholarshipId) || scholarshipId <= 0 || message.length < 3) {
      msg.textContent = "اكتب وصفًا واضحًا للخطأ في 3 أحرف على الأقل.";
      return;
    }
    const button = form.querySelector("button[type=submit]"); button.disabled = true;
    const { error } = await sb.from("reports").insert({
      user_id: user.id,
      scholarship_id: scholarshipId,
      message,
      status: "new",
    });
    button.disabled = false;
    if (error) { console.error(error); msg.textContent = "تعذر إرسال البلاغ الآن."; return; }
    form.reset(); msg.textContent = "وصل بلاغك، شكرًا. سنراجعه مقابل المصدر الرسمي.";
  });
  $("pipelineCards")?.addEventListener("change", (event) => {
    if (event.target.matches("[data-document-check]")) {
      setDocDone(event.target.dataset.documentCheck, event.target.checked);
    }
  });
  $("pipelineCards")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-pipeline-cycle]");
    if (!form || !user || !sb) return;
    event.preventDefault();
    const msg = form.querySelector(".msg");
    const submitButton = event.submitter || form.querySelector("button[type=submit]");
    if (submitButton) submitButton.disabled = true;
    const { data: savedStage, error } = await sb.from("pipeline").update({
      stage: form.elements.stage.value,
      next_step: form.elements.next_step.value.trim(),
    }).eq("user_id", user.id).eq("cycle_id", Number(form.dataset.pipelineCycle)).select("cycle_id");
    if (error || savedStage?.length !== 1) { console.error(error); msg.textContent = "تعذر حفظ المرحلة. حدّث الصفحة وحاول مرة أخرى."; if (submitButton?.isConnected) submitButton.disabled = false; return; }
    msg.textContent = "حُفظت المرحلة والخطوة التالية.";
    await loadPipeline();
  });
  $("pipelineCards")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-remove-pipeline]");
    if (!button || !user || !sb) return;
    button.disabled = true;
    const { data: removed, error } = await sb.from("pipeline").delete().eq("user_id", user.id).eq("cycle_id", Number(button.dataset.removePipeline)).select("cycle_id");
    if (error || removed?.length !== 1) { console.error(error); button.disabled = false; if ($("pipelineMsg")) $("pipelineMsg").textContent = "تعذر إلغاء المتابعة الآن."; return; }
    await loadPipeline();
  });

  $("authForm")?.addEventListener("submit", handleAuthSubmit);
  $("forgotPassword")?.addEventListener("click", handleForgotPassword);
  $("resendConfirmation")?.addEventListener("click", handleResendConfirmation);
  $("resetForm")?.addEventListener("submit", handleResetSubmit);
  $("logout")?.addEventListener("click", handleLogout);
  $("changePasswordForm")?.addEventListener("submit", handleChangePassword);
  $("logoutAll")?.addEventListener("click", handleLogoutAll);
  $("exportData")?.addEventListener("click", handleExportData);
  $("deleteAccount")?.addEventListener("click", handleDeleteAccount);

  // Correct password-manager hint for the action the user is about to take.
  for (const button of $("authForm")?.querySelectorAll("[data-mode]") || []) {
    const hint = () => {
      $("password").autocomplete = button.dataset.mode === "signup" ? "new-password" : "current-password";
    };
    button.addEventListener("pointerdown", hint);
    button.addEventListener("focus", hint);
  }
}

function showReturnNotice() {
  if (PAGE !== "account") return;
  const params = new URLSearchParams(window.location.search);
  const reason = params.get("reason");
  const notice = $("returnNotice");
  if (!notice || !reason) return;
  const messages = {
    follow: "سجّل الدخول أولًا لتتابع المنحة، ثم ارجع لصفحة المنح وأكمل من حيث وقفت.",
    report: "سجّل الدخول أولًا لإرسال البلاغ، ثم ارجع لصفحة المنح وأكمل من حيث وقفت.",
  };
  if (!messages[reason]) return;
  notice.replaceChildren(document.createTextNode(messages[reason] + " "));
  const back = el("a", "", "العودة إلى المنح");
  back.href = safeReturnPath(params.get("return"));
  notice.append(back);
  notice.classList.remove("hidden");
}
function init() {
  loadLocalState();
  applyCatalogUrl();
  wireEvents();
  showReturnNotice();
  fillProfileForm();
  renderAuth();
  if (PAGE === "scholarships") renderCompare();
  const needsCatalog = ["home","scholarships", "pipeline", "calendar"].includes(PAGE);
  if (needsCatalog) loadScholarships();
  if (!sb) {
    setAuthMessage("الإعدادات غير مكتملة بعد.");
    if (PAGE === "pipeline" || PAGE === "calendar") clearPipeline("سجّل الدخول لعرض المنح التي تتابعها.");
    return;
  }
  // Single source of truth for auth state (fires INITIAL_SESSION on load).
  sb.auth.onAuthStateChange((event, session) => {
    const previousUserId = user?.id || null;
    user = session?.user || null;
    const nextScope = user?.id || "guest";
    const scopeChanged = nextScope !== localScope;
    if (scopeChanged) {
      localScope = nextScope;
      loadLocalState();
      lastProfileRenderKey = "";
      fillProfileForm();
      if (PAGE === "scholarships") renderCompare();
    }
    if (event === "PASSWORD_RECOVERY") {
      recoveryMode = true;
      setAuthMessage("عيّن كلمة سر جديدة لحسابك.");
      if (PAGE !== "account") {
        window.location.href = "account.html" + window.location.search + window.location.hash;
        return;
      }
    } else if (event === "SIGNED_OUT") {
      recoveryMode = false;
      pendingConfirmationEmail = "";
      hideCheckEmail();
    }
    renderAuth();
    // Defer data calls out of the auth callback to avoid client deadlocks.
    // Page-aware: home loads nothing; account loads profile only;
    // scholarships loads profile+pipeline; pipeline/calendar pipeline only.
    // Auth events never rebuild the 50 cards unless the account scope
    // actually changed on the scholarships page.
    const identityEvent = scopeChanged || ["INITIAL_SESSION", "SIGNED_IN", "SIGNED_OUT"].includes(event);
    if (!identityEvent) return;
    window.setTimeout(() => {
      if (PAGE === "account" || PAGE === "scholarships") loadProfile();
      if (user && ["scholarships", "pipeline", "calendar", "account"].includes(PAGE)) { syncProtectedUserState(); touchMyActivity(); }
      if (["scholarships", "pipeline", "calendar"].includes(PAGE)) {
        // Pipeline rendering needs the catalog; loadScholarships triggers it
        // once data arrives, so auth does not fetch it twice on first open.
        if (user && scholarshipsLoaded) loadPipeline();
        else if (!user) clearPipeline("سجّل الدخول لعرض المنح التي تتابعها.");
      }
      if (scopeChanged && PAGE === "scholarships" && scholarshipsLoaded) renderCards();
      void previousUserId;
    }, 0);
  });
}

init();

// Auth tabs: login vs signup
(function(){
  const tabLogin=document.getElementById("tabLogin"), tabSignup=document.getElementById("tabSignup");
  const submit=document.getElementById("authSubmit"), invite=document.getElementById("inviteCodeLabel");
  if(!tabLogin||!tabSignup||!submit) return;
  function setMode(mode){
    const signup=mode==="signup";
    tabLogin.classList.toggle("is-active",!signup);
    tabSignup.classList.toggle("is-active",signup);
    tabLogin.setAttribute("aria-pressed", String(!signup));
    tabSignup.setAttribute("aria-pressed", String(signup));
    submit.dataset.mode=mode;
    submit.textContent=signup?"إنشاء الحساب":"تسجيل الدخول";
    if(invite) invite.classList.toggle("hidden",!signup);
  }
  tabLogin.addEventListener("click",()=>setMode("login"));
  tabSignup.addEventListener("click",()=>setMode("signup"));
})();

/* ---------- Deadlines calendar (saved scholarships only) ---------- */
const MONTH_NAMES = ["يناير","فبراير","مارس","أبريل","مايو","يونيو","يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"];
const DAY_NAMES = ["الأحد","الاثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];

function pipelineEvents() {
  const events = [];
  if (!lastPipeline) return events;
  for (const entry of lastPipeline.data) {
    const found = lastPipeline.byCycle.get(Number(entry.cycle_id));
    const s = found?.scholarship, cycle = found?.cycle;
    const deadline = cycle ? deadlineOf(cycle) : null;
    if (!s || !deadline) continue;
    events.push({ at: deadline, kind: "close", s, label: `إغلاق التقديم: ${s.name}` });
    for (const tag of [...new Set(documentsByScholarship.get(s.id) || [])]) {
      const req = requirementsByTag.get(tag) || { name: tag, lead_days: 0 };
      const guide = (window.REQUIREMENT_GUIDES || {})[tag];
      const start = new Date(deadline.getTime() - Number(req.lead_days || 0) * 864e5);
      events.push({ at: start, kind: "start", s, label: `ابدأ تجهيز ${guide?.name || req.name} — ${s.name}` });
    }
  }
  return events;
}

let calendarView = null; // "month" | "upcoming"; mobile defaults to upcoming
function renderCalendar() {
  const box = $("calendarBox");
  if (!box) return;
  if (!user) {
    box.replaceChildren(emptyState("سجّل الدخول لترى تقويمك", "بعد تسجيل الدخول ومتابعة منحة، تظهر هنا مواعيد إغلاقها وبدء تجهيز مستنداتها.", "تسجيل الدخول", "account.html?return=calendar.html"));
    return;
  }
  if (!lastPipeline?.data?.length) {
    box.replaceChildren(emptyState("لا توجد مواعيد مسجلة بعد", "ستظهر هنا مواعيد المنح التي تتابعها وبدء تجهيز مستنداتها.", "تصفح المنح", "scholarships.html"));
    return;
  }
  if (!calendarView) calendarView = window.matchMedia("(max-width: 700px)").matches ? "upcoming" : "month";
  const events = pipelineEvents().sort((a, b) => a.at - b.at);
  if (!calendarCursor) {
    const todayParts = cairoTodayParts();
    calendarCursor = new Date(todayParts.year, todayParts.month - 1, 1);
  }
  const year = calendarCursor.getFullYear(), month = calendarCursor.getMonth();
  const wrap = el("div", "card calendar-card");
  const head = el("div", "calendar-head");
  const toggle = el("div", "calendar-toggle");
  toggle.setAttribute("aria-label", "طريقة عرض التقويم");
  for (const [view, label] of [["month", "الشهر"], ["upcoming", "القادم"]]) {
    const btn = el("button", "calendar-tab" + (calendarView === view ? " is-active" : ""), label);
    btn.type = "button";
    btn.setAttribute("aria-pressed", calendarView === view ? "true" : "false");
    btn.addEventListener("click", () => { calendarView = view; renderCalendar(); });
    toggle.append(btn);
  }
  head.append(el("h3", "", calendarView === "month" ? `${MONTH_NAMES[month]} ${year}` : "مواعيدك القادمة"), toggle);
  wrap.append(head);
  const legend = el("div", "calendar-legend");
  legend.append(el("span", "legend-close", "إغلاق التقديم"), el("span", "legend-start", "بدء تجهيز مستند"), el("span", "muted", "اضغط أي موعد لفتح صفحة المنحة."));
  wrap.append(legend);

  if (calendarView === "upcoming") {
    const tp = cairoTodayParts();
    const startOfToday = cairoWallToDate(tp.year, tp.month, tp.day, 0, 0, 0);
    const upcoming = events.filter((ev) => ev.at >= startOfToday).slice(0, 40);
    if (!upcoming.length) {
      wrap.append(emptyState("لا مواعيد قادمة", "كل مواعيد منحك المحفوظة مرت أو لم تُعلن بعد."));
    } else {
      const list = el("div", "upcoming-list");
      for (const ev of upcoming) {
        const a = el("a", "upcoming-item " + ev.kind);
        a.href = `scholarship.html?id=${encodeURIComponent(ev.s.id)}`;
        a.append(el("span", "upcoming-date", dateFmt(ev.at)),
          el("span", "upcoming-label", ev.label),
          el("span", "upcoming-kind", ev.kind === "close" ? "إغلاق" : "بدء تجهيز"));
        list.append(a);
      }
      wrap.append(list);
    }
    box.replaceChildren(wrap);
    return;
  }

  const nav = el("div", "calendar-nav");
  const prev = el("button", "btn btn-ghost", "→ الشهر السابق"); prev.type = "button";
  const next = el("button", "btn btn-ghost", "الشهر التالي ←"); next.type = "button";
  prev.addEventListener("click", () => { calendarCursor = new Date(year, month - 1, 1); renderCalendar(); });
  next.addEventListener("click", () => { calendarCursor = new Date(year, month + 1, 1); renderCalendar(); });
  nav.append(prev, next);
  wrap.append(nav);

  const cairoPartsOf = (date) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date).map((part) => [part.type, Number(part.value)]));
  const monthEvents = events.filter((ev) => { const p = cairoPartsOf(ev.at); return p.year === year && p.month === month + 1; });
  if (!monthEvents.length) {
    const tp = cairoTodayParts();
    const startOfToday = cairoWallToDate(tp.year, tp.month, tp.day, 0, 0, 0);
    const upcomingCount = events.filter((ev) => ev.at >= startOfToday).length;
    const quiet = el("div", "calendar-quiet");
    quiet.append(el("strong", "", "شهر هادئ"));
    quiet.append(el("p", "", upcomingCount
      ? `لا توجد مواعيد لك هذا الشهر، ولديك ${upcomingCount} موعدًا قادمًا في منحك المحفوظة.`
      : "لا توجد مواعيد لك هذا الشهر."));
    const showUpcoming = el("button", "btn btn-gold", "عرض المواعيد القادمة ←");
    showUpcoming.type = "button";
    showUpcoming.addEventListener("click", () => { calendarView = "upcoming"; renderCalendar(); });
    quiet.append(showUpcoming);
    wrap.append(quiet);
  }

  const grid = el("div", "calendar-grid");
  for (const name of DAY_NAMES) grid.append(el("div", "calendar-dayname", name));
  const firstOffset = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayParts = cairoTodayParts();
  for (let i = 0; i < firstOffset; i++) grid.append(el("div", "calendar-cell empty"));
  for (let day = 1; day <= daysInMonth; day++) {
    const cell = el("div", "calendar-cell" +
      (todayParts.year === year && todayParts.month === month + 1 && todayParts.day === day ? " today" : ""));
    cell.append(el("span", "calendar-num", String(day)));
    for (const ev of monthEvents) {
      if (cairoPartsOf(ev.at).day === day) {
        const a = el("a", "calendar-event " + ev.kind, ev.label);
        a.href = `scholarship.html?id=${encodeURIComponent(ev.s.id)}`;
        a.title = ev.label;
        cell.append(a);
      }
    }
    grid.append(cell);
  }
  wrap.append(grid);
  box.replaceChildren(wrap);
}
