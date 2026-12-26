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
/* Consent evidence: exact policy bundle accepted at signup. Must match
   terms.html (1.1-alpha), privacy.html (1.2-alpha) and the server-side
   allowlist in record_signup_consent(). Bump all three together. */
const CONSENT_POLICY_VERSION = "terms-1.1-alpha+privacy-1.2-alpha";
const STAGE_LABELS = { interested: "محفوظة", preparing: "أستعد", applied: "تقدمت", result: "النتيجة" };

let user = null;
let cyclesByScholarship = new Map();
let requirementsByTag = new Map();
let documentsByScholarship = new Map();
let eligibilityByScholarship = new Map();
let factsByScholarship = new Map();
let factsLoadState = "loading"; // loading | loaded | failed
let pipelineByCycle = new Map();
let profile = {};
let compareIds = new Set();
let documentChecks = {};
let lastPipeline = null; // { data, byCycle } for calendar refresh
let calendarCursor = null; // Date at first day of shown month
let calendarSelectedDay = null;
let calendarLoadError = false;
let allScholarships = [];
let activeFilter = "";
let catalogViewExplicit = null; // "fit" | "all" | null (profile default)
let catalogSortExplicit = false;
let catalogProfilePending = false;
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

const DATE_FMT = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Cairo" });
const CAIRO_WALL_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const CAIRO_DAY_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
function dateFmt(value) {
  if (!value) return "غير معلن";
  const date = value instanceof Date ? value : parseDeadline(value);
  if (!date || Number.isNaN(date.getTime())) return "غير معلن";
  return DATE_FMT.format(date);
}
/* Deadline semantics: a date-only closes_on is the END of that day in
   Cairo, not UTC midnight. A naive timestamp is Cairo wall time. */
function cairoWallToDate(year, month, day, hour = 23, minute = 59, second = 59) {
  let utc = Date.UTC(year, month - 1, day, hour, minute, second);
  for (let i = 0; i < 3; i++) {
    const parts = CAIRO_WALL_FMT.formatToParts(new Date(utc));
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
  const parts = CAIRO_DAY_FMT.formatToParts(new Date());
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
function detailHref(id) {
  const current = (window.location.pathname.split("/").pop() || "scholarships.html") + window.location.search;
  const params = new URLSearchParams({ id: String(id), return: safeReturnPath(current) });
  return `scholarship.html?${params.toString()}`;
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
const GUEST_PIPELINE_KEY = "radar-guest-pipeline:guest";
const GUEST_PIPELINE_MAX = 50;
const PIPELINE_STAGES = new Set(Object.keys(STAGE_LABELS));
function sanitizeGuestPipeline(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set(); const out = [];
  for (const raw of value) {
    const cycleId = Number(raw?.cycle_id);
    if (!Number.isInteger(cycleId) || cycleId <= 0 || seen.has(cycleId)) continue;
    seen.add(cycleId);
    const stage = PIPELINE_STAGES.has(raw?.stage) ? raw.stage : "interested";
    const savedAt = Number.isFinite(Date.parse(raw?.saved_at)) ? new Date(raw.saved_at).toISOString() : new Date(0).toISOString();
    const updatedAt = Number.isFinite(Date.parse(raw?.updated_at)) ? new Date(raw.updated_at).toISOString() : savedAt;
    out.push({ cycle_id: cycleId, stage, next_step: String(raw?.next_step || "").slice(0, 300), saved_at: savedAt, updated_at: updatedAt });
    if (out.length >= GUEST_PIPELINE_MAX) break;
  }
  return out;
}
function readGuestPipeline() {
  try { return sanitizeGuestPipeline(JSON.parse(localStorage.getItem(GUEST_PIPELINE_KEY) || "[]")); }
  catch { return []; }
}
function writeGuestPipeline(entries) {
  try { localStorage.setItem(GUEST_PIPELINE_KEY, JSON.stringify(sanitizeGuestPipeline(entries))); return true; }
  catch { return false; }
}
function classifyGuestMigration(entries, serverCycleIds, cycleStateById, now = Date.now()) {
  const server = new Set([...serverCycleIds].map(Number));
  const result = { ready: [], duplicates: [], expired: [], unknown: [] };
  for (const entry of sanitizeGuestPipeline(entries)) {
    if (server.has(entry.cycle_id)) { result.duplicates.push(entry); continue; }
    const state = cycleStateById?.get ? cycleStateById.get(entry.cycle_id) : cycleStateById?.[entry.cycle_id];
    if (!state) { result.unknown.push(entry); continue; }
    const deadline = state.deadline ? new Date(state.deadline).getTime() : NaN;
    if (Number.isFinite(deadline) && deadline < now) { result.expired.push(entry); continue; }
    result.ready.push(entry);
  }
  return result;
}
function guestNoticeText() {
  return "قائمتك كزائر محفوظة على هذا الجهاز فقط، بلا حساب أو بريد. تغيير الجهاز أو مسح بيانات المتصفح يضيعها، وعلى جهاز مشترك قد يراها غيرك. نزّل نسخة JSON أو سجّل دخولك لاحقًا وانقلها بسؤال صريح.";
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.append(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function handleGuestExport() {
  const payload = {
    exported_at: new Date().toISOString(),
    scope: "guest_device_only",
    warning: guestNoticeText(),
    guest_pipeline: readGuestPipeline(),
    profile_local: plainObject(readLocal("radar-profile-local:guest", {})),
    profile_extended: plainObject(readLocal("radar-profile-extended:guest", {})),
    compare_ids: sanitizeCompareIds(readLocal("radar-compare:guest", [])),
    document_checks: plainObject(readLocal("radar-document-checks:guest", {})),
    notes: plainObject(readLocal("radar-notes:guest", {})),
    document_passport: plainObject(readLocal("radar-document-passport:guest", {})),
  };
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), "scholarship-radar-guest-data.json");
  if ($("pipelineMsg")) $("pipelineMsg").textContent = "نزّلت نسخة JSON من قائمة الزائر وبيانات هذا الجهاز.";
}
function icsEscape(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,");
}
function icsFold(line) {
  const out = []; let cur = "", bytes = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (bytes + n > 73 && cur) { out.push(cur); cur = " " + ch; bytes = 1 + n; }
    else { cur += ch; bytes += n; }
  }
  out.push(cur); return out;
}
function icsDay(date) {
  const parts = Object.fromEntries(CAIRO_DAY_FMT.formatToParts(date).map((part) => [part.type, Number(part.value)]));
  return `${parts.year}${String(parts.month).padStart(2, "0")}${String(parts.day).padStart(2, "0")}`;
}
function downloadPipelineIcs() {
  const events = pipelineEvents().sort((a, b) => a.at - b.at);
  if (!events.length) {
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "لا توجد مواعيد معلنة في قائمتك لتصديرها الآن.";
    return false;
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Scholarship Radar//AR//EN", "CALSCALE:GREGORIAN"];
  events.forEach((ev, index) => {
    const end = new Date(ev.at.getTime() + 864e5);
    lines.push("BEGIN:VEVENT",
      `UID:radar-pipeline-${ev.cycleId || ev.s.id}-${ev.kind}-${ev.tag || index}@scholarship-radar`,
      `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${icsDay(ev.at)}`, `DTEND;VALUE=DATE:${icsDay(end)}`,
      `SUMMARY:${icsEscape(ev.label)}`, "END:VEVENT");
  });
  lines.push("END:VCALENDAR");
  downloadBlob(new Blob([lines.flatMap(icsFold).join("\r\n") + "\r\n"], { type: "text/calendar;charset=utf-8" }), "scholarship-radar-my-dates.ics");
  if ($("pipelineMsg")) $("pipelineMsg").textContent = "تم تجهيز ملف مواعيد قائمتك (.ics) وتنزيله؛ افتحه لإضافته إلى تقويمك.";
  return true;
}
function clearGuestPipeline() {
  try { localStorage.removeItem(GUEST_PIPELINE_KEY); } catch { return false; }
  if (!user) {
    pipelineByCycle = new Map(); lastPipeline = { data: [], byCycle: new Map() };
    renderCalendar(); renderTodayStep([], new Map()); renderDocumentPassport([], new Map());
    updateSavedButtons();
  }
  return true;
}
function loadLocalState() {
  const localCore = plainObject(readScoped("radar-profile-local", {}, plainObject));
  const localExtended = plainObject(readScoped("radar-profile-extended", {}, plainObject));
  profile = window.RADAR_PROFILE_MODEL
    ? window.RADAR_PROFILE_MODEL.sanitizeProfile({ ...localCore, ...localExtended })
    : { ...localCore, ...localExtended };
  compareIds = new Set(sanitizeCompareIds(readScoped("radar-compare", [], sanitizeCompareIds)));
  documentChecks = plainObject(readScoped("radar-document-checks", {}, plainObject));
  documentPassport = plainObject(readScoped("radar-document-passport", {}, plainObject));
  pipelineByCycle = localScope === "guest"
    ? new Map(readGuestPipeline().map((entry) => [entry.cycle_id, entry]))
    : new Map();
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
    card.append(el("span",`status ${confirmed?"confirmed":"expected"}`,confirmed?"موعد مؤكد":"موعد متوقع"),el("h3","",s.name||"منحة"),el("p","",[countryLabel(s.country),levelLabel(s.level),fundingLabel(s.funding_type)].filter(Boolean).join(" · ")),el("p","",`آخر موعد: ${dateFmt(cycle.closes_at_effective||cycle.closes_on)}`),el("p","",`آخر تحديث للدفعة: ${dateFmt(cycle.last_verified)}`));
    const a=el("a","btn btn-ghost detail-btn","عرض التفاصيل ←");a.href=detailHref(s.id);card.append(a);return card;
  }));
}
function activeAdvancedEntries(){
  const labels={country:"الدولة",degree:"الدرجة",field:"المجال",funding:"التمويل",language:"اللغة",status:"حالة الموعد",fit:"التوافق الأولي"};
  const values={degree:{master:"ماجستير",phd:"دكتوراه",bachelor:"بكالوريوس"},funding:{full:"كامل",tuition_plus:"رسوم وأكثر",partial:"جزئي"},status:{confirmed:"موعد مؤكد",expected:"موعد متوقع",closing:"موعد إغلاق خلال 90 يومًا",open:"موعد إغلاق لم يمر"},fit:{"70":"70% فأكثر","50":"50% فأكثر"}};
  return Object.entries(advancedFilters).filter(([,v])=>v).map(([k,v])=>({key:k,label:`${labels[k]}: ${values[k]?.[v]||v}`}));
}
function renderFilterState(resultCount, forceSearching=false){
  const entries=activeAdvancedEntries();const count=$("filterCount");
  if(count){count.textContent=String(entries.length);count.classList.toggle("hidden",!entries.length);}
  const box=$("activeFilters");
  if(box){box.replaceChildren(...entries.map(({key,label})=>{const b=el("button","active-filter",`${label} ×`);b.type="button";b.setAttribute("aria-label",`إزالة فلتر ${label}`);b.addEventListener("click",()=>{advancedFilters[key]="";syncFilterInputs();syncChipState();syncCatalogUrl();renderCards();});return b;}));}
  const rc=$("resultCount");
  if(rc&&Number.isInteger(resultCount)){
    const searching=forceSearching||Boolean($("searchInput")?.value.trim()||activeFilter||entries.length);
    rc.textContent=searching?`${resultCount} منحة مطابقة`:`${resultCount} منحة منشورة`;
  }
  const apply=$("applyFilters");if(apply&&Number.isInteger(resultCount))apply.textContent=`عرض النتائج (${resultCount})`;
  const clear=$("clearCatalogFilters");
  if(clear){const has=Boolean($("searchInput")?.value.trim()||activeFilter||entries.length);clear.classList.toggle("hidden",!has);clear.onclick=clearAllFilters;}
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
function clearAllFilters(){activeFilter="";advancedFilters={country:"",degree:"",field:"",funding:"",language:"",status:"",fit:""};if($("searchInput"))$("searchInput").value="";syncChipState("");syncFilterInputs();syncCatalogUrl();renderCards();}

function structuredFactsFor(s) {
  return factsByScholarship.get(Number(s?.id)) || [];
}
function sanitizeFactRows(rows) {
  const clean = window.RADAR_PROFILE_MODEL?.sanitizeFacts
    ? window.RADAR_PROFILE_MODEL.sanitizeFacts(rows)
    : (Array.isArray(rows) ? rows : []);
  return clean.filter((fact) => Number.isInteger(Number(fact.scholarship_id)) && Number(fact.scholarship_id) > 0);
}
async function fetchEligibilityFacts() {
  try {
    const result = await sb.from("public_eligibility_facts")
      .select("id,scholarship_id,cycle_label,fact_kind,operator,value_jsonb,unit,scale,applies_to,status,source_url,source_checked_at,source_locator,notes_ar")
      .order("scholarship_id").order("fact_kind").limit(1000);
    if (result.error) throw result.error;
    return { data: sanitizeFactRows(result.data || []), error: null };
  } catch (error) {
    console.warn("Eligibility facts unavailable; falling back to general rules.", error);
    return { data: [], error };
  }
}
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
  else if (target === "other") reasons.push("اخترت «أخرى» في المستوى المستهدف، فلا نضيف نقاط مستوى (+0). لو هدفك بكالوريوس أو ماجستير أو دكتوراه، اختره في ملفك لحساب أدق.");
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
  reasons.push(`اكتمال الحقول الأساسية ${completed}/7؛ لا يضيف نقاطًا للتوافق، لكنه يجعل التقدير أدق.`);
  let assessment = null;
  if (window.RADAR_PROFILE_MODEL?.assessScholarship) {
    assessment = window.RADAR_PROFILE_MODEL.assessScholarship(
      profile, s, cycle,
      documentsByScholarship.get(s.id) || [],
      eligibilityByScholarship.get(s.id) || [],
      {
        matchesLevel: radarCore.matchesLevel,
        matchesText: radarCore.matchesSearchText,
        facts: structuredFactsFor(s),
        factsState: factsLoadState,
      },
    );
    reasons.push(...assessment.summary);
  } else {
    reasons.push("شروط مثل المعدل واللغة والعمر لا تُحسب رقميًا هنا لعدم نشر حدودها المنظمة؛ راجع شروط الأهلية والمصدر الرسمي.");
  }
  return {
    score: Math.min(100, Math.round(score / 90 * 100)),
    reasons,
    provisional: completed < 7 || Boolean(assessment?.unknowns?.length),
    needsProfile: false,
    completed,
    assessment,
  };
}
function eligibilityReasons(s) {
  const facts = structuredFactsFor(s);
  if (facts.length && window.RADAR_PROFILE_MODEL?.assessScholarship) {
    const assessment = window.RADAR_PROFILE_MODEL.assessScholarship(
      profile, s, firstCycle(s), documentsByScholarship.get(s.id) || [],
      eligibilityByScholarship.get(s.id) || [],
      { matchesLevel: radarCore.matchesLevel, matchesText: radarCore.matchesSearchText, facts, factsState: factsLoadState },
    );
    const statusText = { match:"مطابق", conflict:"متعارض مؤكد", partial:"جزئي/متوقع", unknown:"غير محسوم" };
    return assessment.facts.components.map((item) =>
      `${item.label} — ${statusText[item.status] || item.status}: ${item.reason} المصدر الرسمي فُحص ${item.sourceCheckedAt}.`);
  }
  const labels = { nationality: "الجنسية", graduation: "سنة التخرج", english: "الإنجليزية", grade_min: "الحد الأدنى للمعدل", age_max: "الحد الأقصى للعمر", specialization: "التخصص", advisory: "شرط إرشادي" };
  const rules = eligibilityByScholarship.get(s.id) || [];
  const fallback = !rules.length
    ? ["لم تُنشر قواعد أهلية منظمة لهذه المنحة بعد؛ راجع المصدر الرسمي."]
    : rules.map((rule) => `${labels[rule.kind] || rule.kind}: يوجد شرط منشور، لكن حدّه الرقمي غير متاح في الواجهة العامة الحالية؛ تحقق منه في المصدر الرسمي قبل الاعتماد عليه.`);
  return factsLoadState === "failed"
    ? ["تعذر تحميل الحقائق المنظمة الآن؛ المعروض هنا قواعد عامة فقط، وغياب الحقيقة لا يعني المطابقة.", ...fallback]
    : fallback;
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

function skeletonCards(count = 3, label = "جارٍ التحميل", variant = "result") {
  const box = el("div", `skeleton-grid skeleton-${variant}`);
  box.setAttribute("role", "status");
  box.setAttribute("aria-label", label);
  const lines = {
    result: ["badge", "title", "title-short", "meta", "meta-short", "actions"],
    profile: ["avatar", "title", "meta", "meter", "meta-short", "actions"],
    detail: ["badge", "title", "meta", "panel", "panel-short", "actions"],
    list: ["journey", "title", "meta", "meta-short", "actions"],
    calendar: ["toolbar", "weekdays", "days", "days", "panel"]
  }[variant] || ["badge", "title", "meta", "actions"];
  for (let i = 0; i < count; i++) {
    const card = el("span", `skeleton-card skeleton-card-${variant}`);
    card.setAttribute("aria-hidden", "true");
    for (const line of lines) card.append(el("i", `skeleton-line skeleton-${line}`));
    box.append(card);
  }
  return box;
}
function errorState(title, body, onRetry, note = "") {
  const box = el("div", "empty error-state");
  box.setAttribute("role", "alert");
  const icon = el("span", "error-state-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = '<svg viewBox="0 0 24 24" focusable="false"><path d="M12 3 2.8 20h18.4L12 3Z"/><path d="M12 9v5M12 17.2h.01"/></svg>';
  const copy = el("div", "error-state-copy");
  copy.append(el("strong", "", title), el("p", "", body));
  if (note) copy.append(el("small", "error-state-note", note));
  box.append(icon, copy);
  if (onRetry) {
    const retry = el("button", "btn btn-ghost retry-btn", "حاول مرة أخرى");
    retry.type = "button";
    retry.addEventListener("click", onRetry);
    box.append(retry);
  }
  return box;
}

/* ---------- Scholarships ---------- */
function withTimeout(promise, ms = 12000) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("load_timeout")), ms))]);
}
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
  homeRadarLoadError = false;
  if (PAGE === "home") renderHomeRadar();
  if (msg) msg.textContent = "جارٍ تحميل المنح…";
  cards?.setAttribute("aria-busy", "true");
  if (!scholarshipsLoaded && cards) {
    cards.replaceChildren(skeletonCards(6, "جارٍ تحميل المنح", "result"));
  }
  try {
    const [s, c, req, docs, rules, factsResult] = await withTimeout(Promise.all([
      queryPublicScholarships((columns) => sb.from("public_scholarships").select(columns).order("name")),
      sb.from("public_cycles").select("id,scholarship_id,status,closes_on,closes_at_effective,last_verified").order("closes_on"),
      sb.from("public_requirements").select("tag,name,lead_days,scope"),
      sb.from("public_scholarship_documents").select("scholarship_id,requirement_tag"),
      sb.from("public_eligibility_rules").select("scholarship_id,kind,source_url"),
      fetchEligibilityFacts(),
    ]));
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
    factsByScholarship = new Map();
    factsLoadState = factsResult.error ? "failed" : "loaded";
    for (const fact of factsResult.data || []) {
      const list = factsByScholarship.get(Number(fact.scholarship_id)) || [];
      list.push(fact);
      factsByScholarship.set(Number(fact.scholarship_id), list);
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
    if (PAGE === "home") renderHomeRadar();
    if (["scholarships","pipeline","calendar"].includes(PAGE)) loadPipeline();
  } catch (error) {
    console.error(error);
    homeRadarLoadError = true;
    if (PAGE === "home") renderHomeRadar();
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

function profileReadiness() {
  return radarCore.profileReadiness
    ? radarCore.profileReadiness(profile)
    : { completed: 0, sufficient: false, missing: ["ملفك الدراسي"] };
}
function effectiveCatalogView() {
  return radarCore.effectiveCatalogView
    ? radarCore.effectiveCatalogView(catalogViewExplicit, profileReadiness().sufficient)
    : (catalogViewExplicit || (profileReadiness().sufficient ? "fit" : "all"));
}
function syncCatalogViewControls(view = effectiveCatalogView()) {
  for (const button of document.querySelectorAll("[data-catalog-view]")) {
    const active = button.dataset.catalogView === view;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
}
const CHIP_ADVANCED = {
  __bachelor: ["degree", "bachelor"],
  __master: ["degree", "master"],
  __phd: ["degree", "phd"],
  __full: ["funding", "full"],
  __closing: ["status", "closing"],
  __confirmed: ["status", "confirmed"],
};
function deriveChipFromAdvanced() {
  const mapped = [["degree", advancedFilters.degree], ["funding", advancedFilters.funding], ["status", advancedFilters.status]]
    .filter(([, value]) => value);
  if (!mapped.length) return "";
  if (mapped.length !== 1) return null;
  const found = Object.entries(CHIP_ADVANCED).find(([, pair]) => pair[0] === mapped[0][0] && pair[1] === mapped[0][1]);
  return found ? found[0] : null;
}
function syncChipState(forceFilter) {
  activeFilter = forceFilter === undefined ? deriveChipFromAdvanced() : forceFilter;
  for (const chip of document.querySelectorAll(".chip[data-filter]")) {
    const active = activeFilter !== null && (chip.dataset.filter || "") === activeFilter;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", active ? "true" : "false");
  }
}
function applyChipFilter(filter) {
  advancedFilters.degree = "";
  advancedFilters.funding = "";
  advancedFilters.status = "";
  const mapped = CHIP_ADVANCED[filter];
  if (mapped) advancedFilters[mapped[0]] = mapped[1];
  syncFilterInputs();
  syncChipState(filter || "");
}
function fitAssessment(s, cycle, nowMs = Date.now()) {
  const readiness = profileReadiness();
  const match = compatibility(s, cycle);
  const deadline = deadlineOf(cycle);
  const input = {
    sufficient: readiness.sufficient,
    targetLevel: profile.target_level,
    level: s.level,
    score: match.score,
    deadlineMs: deadline ? deadline.getTime() : null,
    nowMs,
  };
  const result = radarCore.classifyFit
    ? radarCore.classifyFit(input)
    : { fit: false, reasons: ["profile"] };
  const structuredConflicts = match.assessment?.facts?.confirmedConflicts || 0;
  const structuredUnknowns = match.assessment?.facts?.unknownComponents || 0;
  if (structuredConflicts && profile.target_level !== "other") {
    return {
      ...result, fit: false,
      reasons: [...new Set([...(result.reasons || []), "structured"])],
      score: match.score, readiness, structuredConflicts, structuredUnknowns,
      assessment: match.assessment,
    };
  }
  return {
    ...result,
    reasons: structuredConflicts ? [...new Set([...(result.reasons || []), "structured"])] : result.reasons,
    score: match.score, readiness, structuredConflicts, structuredUnknowns,
    assessment: match.assessment,
  };
}
function fitReasonCounts(assessments) {
  const counts = { expired: 0, level: 0, low: 0, profile: 0, structured: 0 };
  for (const item of assessments.values()) {
    for (const reason of item.reasons) if (reason in counts) counts[reason] += 1;
  }
  return counts;
}
function fitExclusionText(counts) {
  const parts = [];
  if (counts.level) parts.push(`مستوى مختلف ${counts.level}`);
  if (counts.low) parts.push(`توافق أقل من 50% ${counts.low}`);
  if (counts.expired) parts.push(`موعد منتهٍ ${counts.expired}`);
  if (counts.structured) parts.push(`تعارض مؤكد في حقائق منظمة ${counts.structured}`);
  return parts.length ? `بره الترشيح الأولي: ${parts.join("، ")} (الأسباب قد تتداخل).` : "";
}

/* ---------- Home radar gateway (branch B) ----------
   Selection reuses compatibility()/fitAssessment() so the home radar can
   never invent a second scoring system. The visual is CSS/SVG only:
   transform/opacity sweep, no canvas loop and no network writes. */
let homeRadarAuthResolved = !sb;
let homeRadarProfileLoaded = !sb;
let homeRadarLoadError = false;
let homeRadarCompletedScanKey = "";
let homeRadarScanTimer = null;
let homeRadarSelectedCountry = "";

function homeRadarPrimaryCountry(scholarship) {
  const label = countryLabel(scholarship?.country).split("/")[0].trim();
  return label || "الدولة غير معلنة";
}
function homeRadarDetailHref(id) {
  const href = detailHref(id);
  return /^scholarship\.html\?id=\d+(?:&return=[^#]*)?$/.test(href) ? href : "scholarships.html?view=all";
}
function homeRadarFundingRank(scholarship) {
  return { full: 3, tuition_plus: 2, partial: 1 }[scholarship?.funding_type] || 0;
}
function homeRadarSort(a, b) {
  const scoreDiff = (b.match.score ?? -1) - (a.match.score ?? -1);
  if (scoreDiff) return scoreDiff;
  const conflictDiff = (a.fit.structuredConflicts || 0) - (b.fit.structuredConflicts || 0);
  if (conflictDiff) return conflictDiff;
  // Do not penalize a scholarship merely for having structured facts:
  // unknown counts are shown, but absence of facts is not evidence of fit.
  const fundingDiff = homeRadarFundingRank(b.s) - homeRadarFundingRank(a.s);
  if (fundingDiff) return fundingDiff;
  const aDeadline = a.deadline ? a.deadline.getTime() : Infinity;
  const bDeadline = b.deadline ? b.deadline.getTime() : Infinity;
  if (aDeadline !== bDeadline) return aDeadline - bDeadline;
  return String(a.s.name || "").localeCompare(String(b.s.name || ""), "ar");
}
function homeRadarSelection(nowMs = Date.now()) {
  const items = allScholarships.map((s) => {
    const cycle = firstCycle(s);
    const match = compatibility(s, cycle);
    const fit = fitAssessment(s, cycle, nowMs);
    const deadline = deadlineOf(cycle);
    return { s, cycle, match, fit, deadline, expired: Boolean(deadline && deadline.getTime() < nowMs) };
  });
  const isOther = profile.target_level === "other";
  const pool = items.filter((item) => !item.expired && !(item.fit.structuredConflicts > 0) && (isOther || item.fit.fit)).sort(homeRadarSort);
  const top = pool.slice(0, 3);
  const topIds = new Set(top.map((item) => item.s.id));
  const alternatives = items
    .filter((item) => !item.expired && !topIds.has(item.s.id))
    .sort(homeRadarSort)
    .slice(0, 3);
  const assessments = new Map(items.map((item) => [item.s.id, item.fit]));
  return { items, pool, top, alternatives, isOther, reasonCounts: fitReasonCounts(assessments) };
}
function homeRadarReasonText(item) {
  const positive = (item.match.reasons || [])
    .filter((reason) => /\(\+\d+\)/.test(reason))
    .map((reason) => reason.replace(/\s*\([+]?\d+\)\.?$/, ""))
    .slice(0, 2);
  if (positive.length) return positive.join("؛ ") + ".";
  return "ظهرت ضمن الأقرب رقميًا من بيانات ملفك الحالية، لكن أسباب الملاءمة الصريحة محدودة؛ راجع الشروط قبل الاعتماد عليها.";
}
function homeRadarUnknowns(item) {
  const unknowns = [];
  if (profile.target_level === "other") unknowns.push("المستوى المستهدف «أخرى» غير مقاس في المؤشر، فالترتيب ناقص عنصر المستوى.");
  if (!item.cycle) unknowns.push("لا توجد دورة تقديم منشورة حاليًا، فالموعد غير معروف.");
  else if (item.cycle.status !== "confirmed") unknowns.push("الموعد متوقع ولم يُعلن رسميًا بعد.");
  const funding = radarCore.fundingArabic ? radarCore.fundingArabic(item.s) : null;
  if (!item.s.funding_type) unknowns.push("نوع التمويل غير معلن في البيانات المنظمة.");
  else if (funding?.unknown?.length) unknowns.push(`تفاصيل تغطية غير معلنة: ${funding.unknown.slice(0, 3).join("، ")}.`);
  const structuredFacts = structuredFactsFor(item.s);
  if (structuredFacts.length) {
    const factAssessment = item.match.assessment?.facts;
    unknowns.push(`${factAssessment?.unknownComponents || 0} بندًا من ${structuredFacts.length} حقيقة منظمة غير محسوم لملفك أو من المصدر؛ التفاصيل والمصدر وتاريخ الفحص في صفحة المنحة.`);
    if (factAssessment?.counts?.expected) unknowns.push(`${factAssessment.counts.expected} حقيقة متوقعة لم تُعلن نهائيًا، ولا تُستخدم كتعارض نهائي.`);
  } else if (factsLoadState === "failed") {
    unknowns.push("تعذر تحميل الحقائق المنظمة الآن؛ الترشيح يعتمد مؤقتًا على القواعد العامة فقط.");
  } else if (!(eligibilityByScholarship.get(item.s.id) || []).length) {
    unknowns.push("قواعد الأهلية المنظمة غير منشورة هنا؛ حدود المعدل واللغة والعمر تحتاج تحققًا من المصدر الرسمي.");
  }
  if (!safeUrl(item.s.official_url)) unknowns.push("رابط المصدر الرسمي غير متاح في البيانات الحالية.");
  return [...new Set(unknowns)].slice(0, 3);
}
function homeRadarCard(item, rank) {
  const country = homeRadarPrimaryCountry(item.s);
  const card = el("article", "home-radar-card");
  card.id = `home-radar-card-${item.s.id}`;
  card.tabIndex = -1;
  card.dataset.countryKey = country;
  card.dataset.scholarshipId = String(item.s.id);
  const top = el("div", "home-radar-card-top");
  top.append(
    el("span", "home-radar-rank", `الأقرب ${rank}`),
    el("span", "home-radar-score", profile.target_level === "other"
      ? "المستوى غير مقاس · ترتيب أولي"
      : `توافق أولي ${item.match.score}%`),
    el("span", `status ${item.cycle?.status === "confirmed" ? "confirmed" : "expected"}`,
      !item.cycle ? "لا دورة منشورة" : item.cycle.status === "confirmed" ? "موعد مؤكد" : "موعد متوقع"),
  );
  const title = el("h3", "", item.s.name || "منحة");
  const meta = el("p", "home-radar-card-meta",
    [countryLabel(item.s.country), levelLabel(item.s.level), item.s.provider].filter(Boolean).join(" · "));
  const facts = el("dl", "home-radar-facts");
  const factRows = [
    ["الدولة", countryLabel(item.s.country)],
    ["آخر موعد", item.cycle
      ? `${dateFmt(item.cycle.closes_at_effective || item.cycle.closes_on)} · ${countdownText(item.cycle)}`
      : "غير معلن لعدم وجود دورة منشورة"],
    ["التمويل", fundingSummary(item.s)],
  ];
  for (const [label, value] of factRows) {
    const row = el("div");
    row.append(el("dt", "", label), el("dd", "", value));
    facts.append(row);
  }
  const reason = el("p", "home-radar-reason");
  reason.append(el("strong", "", "ليه ظهرت؟ "), document.createTextNode(homeRadarReasonText(item)));
  const unknowns = homeRadarUnknowns(item);
  const unknownBox = el("div", "home-radar-unknowns");
  unknownBox.append(el("strong", "", "غير معروف / يحتاج تحقق"));
  const unknownList = el("ul");
  for (const text of unknowns.length ? unknowns : ["الشروط التفصيلية والمستندات والمبالغ في المصدر الرسمي."]) {
    unknownList.append(el("li", "", text));
  }
  unknownBox.append(unknownList);
  const actions = el("div", "home-radar-actions");
  const detail = el("a", "btn btn-gold", "عرض التفاصيل");
  detail.href = homeRadarDetailHref(item.s.id);
  actions.append(detail);
  if (item.cycle) {
    const follow = el("button", "btn btn-ghost home-radar-follow", "تابع هذه المنحة");
    follow.type = "button";
    follow.dataset.add = String(item.cycle.id);
    follow.setAttribute("aria-pressed", pipelineByCycle.has(Number(item.cycle.id)) ? "true" : "false");
    actions.append(follow);
  } else {
    actions.append(el("span", "home-radar-no-cycle", "المتابعة تتاح عند نشر دورة تقديم."));
  }
  card.append(top, title, meta, facts, reason, unknownBox, actions);
  return card;
}
function homeRadarAlternatives(items) {
  if (!items.length) return null;
  const box = el("div", "home-radar-alternatives");
  box.append(el("h3", "", "بدائل للمراجعة، مش ترشيح"),
    el("p", "", "دي أقرب بدائل رقميًا بعد اللي ظهر، لكنها لم تعدّ حد الترشيح أو ناقصها عنصر مهم. راجع سبب عدم ظهورها قبل ما تعتمد عليها."));
  const list = el("ul");
  const reasonLabels = { level: "مستوى مختلف", low: "توافق أقل من 50%", expired: "موعد منتهٍ", profile: "ملف غير كافٍ", structured: "تعارض مؤكد في حقائق منظمة" };
  for (const item of items) {
    const li = el("li");
    const link = el("a", "", item.s.name || "منحة");
    link.href = homeRadarDetailHref(item.s.id);
    const reasons = (item.fit.reasons || []).map((reason) => reasonLabels[reason] || reason).filter(Boolean);
    li.append(link, document.createTextNode(
      ` — ${homeRadarPrimaryCountry(item.s)} · مؤشر أولي ${item.match.score ?? "غير محسوب"}%${reasons.length ? ` · ${reasons.join("، ")}` : ""}`));
    list.append(li);
  }
  box.append(list);
  return box;
}
function selectHomeRadarCountry(country, focusCard = true, scholarshipId = null) {
  homeRadarSelectedCountry = country;
  for (const blip of document.querySelectorAll(".home-radar-blip")) {
    const active = blip.dataset.countryKey === country;
    blip.classList.toggle("is-selected", active);
    blip.setAttribute("aria-pressed", active ? "true" : "false");
  }
  const cards = [...document.querySelectorAll(".home-radar-card")];
  for (const card of cards) {
    card.classList.toggle("is-selected", scholarshipId
      ? Number(card.dataset.scholarshipId) === Number(scholarshipId)
      : card.dataset.countryKey === country);
  }
  const first = scholarshipId
    ? cards.find((card) => Number(card.dataset.scholarshipId) === Number(scholarshipId))
    : cards.find((card) => card.dataset.countryKey === country);
  const selectedBlip = document.querySelector(`.home-radar-blip[data-country-key="${CSS.escape(country)}"]`);
  const explanation = document.getElementById("homeRadarSelectionNote");
  const explanationText = selectedBlip?.querySelector(".is-extra-countries")
    ? `${selectedBlip.querySelector(".is-extra-countries").textContent} تعني دولًا إضافية ضمن المنحة نفسها.`
    : selectedBlip?.querySelector(".is-multiple")
      ? `${selectedBlip.querySelector(".is-multiple").textContent} تعني منحًا متعددة في ${country}.`
      : "";
  if (explanation) {
    explanation.textContent = explanationText;
    explanation.hidden = !explanationText;
  }
  // Keep the meaning beside the selected card too: selecting a node scrolls
  // to the card, so a note that only lives inside the radar can leave view.
  for (const note of document.querySelectorAll(".home-radar-card-selection-note")) note.remove();
  if (first && explanationText) {
    const cardNote = el("p", `home-radar-card-selection-note ${selectedBlip?.querySelector(".is-multiple") ? "is-multiple-note" : "is-extra-note"}`, explanationText);
    cardNote.setAttribute("role", "note");
    first.insertBefore(cardNote, first.children[1] || null);
  }
  selectedBlip?.classList.remove("is-tooltip-dismissed");
  if (first && focusCard) {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (document.activeElement === selectedBlip) selectedBlip.blur();
    first.focus({ preventScroll: true });
    const note = first.querySelector(".home-radar-card-selection-note");
    if (note) {
      const scrollToNote = () => {
        const currentNote = document.querySelector(".home-radar-card.is-selected .home-radar-card-selection-note");
        const currentCard = currentNote?.closest(".home-radar-card");
        if (!currentNote || !currentCard) return;
        const header = document.querySelector(".site-header")?.getBoundingClientRect().height || 0;
        const bottomSafe = window.innerWidth <= 700 ? 116 : 64;
        const noteRect = currentNote.getBoundingClientRect();
        let delta = 0;
        if (noteRect.bottom > window.innerHeight - bottomSafe) {
          delta = noteRect.bottom - (window.innerHeight - bottomSafe);
          const currentBlip = document.querySelector(".home-radar-blip.is-selected");
          const blipRect = currentBlip?.getBoundingClientRect();
          if (blipRect && delta <= window.innerHeight * 0.85) {
            const keepBlipDelta = blipRect.top - (header + 12);
            if (keepBlipDelta > 0) delta = Math.min(delta, keepBlipDelta);
          }
        } else if (noteRect.top < header + 12) {
          delta = noteRect.top - (header + 12);
        }
        if (Math.abs(delta) > 2) {
          const behavior = reduced || Math.abs(delta) > window.innerHeight * 0.85 ? "instant" : "smooth";
          window.scrollBy({ top: delta, behavior });
        }
        currentCard.focus({ preventScroll: true });
      };
      const initialDelta = Math.abs(note.getBoundingClientRect().bottom - window.innerHeight);
      // A touch focus can start its own scroll; let it settle before the
      // larger selection jump so the explanation is not pulled back off-screen.
      if (!reduced && window.innerWidth <= 700 && initialDelta > window.innerHeight * 0.85) {
        window.setTimeout(scrollToNote, 480);
      } else {
        scrollToNote();
      }
    } else {
      first.scrollIntoView({ behavior: reduced ? "instant" : "smooth", block: "nearest" });
    }
    window.setTimeout(() => first.focus({ preventScroll: true }), reduced ? 0 : 340);
  }
}

function homeRadarFlagBackground(item, countryLabelText) {
  const raw = String(item.s.country || "").split("/")[0].trim().toLowerCase();
  const key = raw || countryLabelText;
  const flags = {
    germany:"linear-gradient(180deg,#111 0 33%,#dd0000 33% 66%,#ffce00 66%)",
    "ألمانيا":"linear-gradient(180deg,#111 0 33%,#dd0000 33% 66%,#ffce00 66%)",
    italy:"linear-gradient(90deg,#009246 0 33%,#fff 33% 66%,#ce2b37 66%)",
    "إيطاليا":"linear-gradient(90deg,#009246 0 33%,#fff 33% 66%,#ce2b37 66%)",
    "saudi arabia":"linear-gradient(180deg,#006c35 0 72%,#fff 72% 80%,#006c35 80%)",
    "السعودية":"linear-gradient(180deg,#006c35 0 72%,#fff 72% 80%,#006c35 80%)",
    sweden:"linear-gradient(90deg,transparent 0 30%,#fecc00 30% 44%,transparent 44%),linear-gradient(180deg,transparent 0 40%,#fecc00 40% 60%,transparent 60%),#006aa7",
    "السويد":"linear-gradient(90deg,transparent 0 30%,#fecc00 30% 44%,transparent 44%),linear-gradient(180deg,transparent 0 40%,#fecc00 40% 60%,transparent 60%),#006aa7",
    "south korea":"radial-gradient(circle at 50% 42%,#cd2e3a 0 24%,transparent 25%),radial-gradient(circle at 50% 62%,#0047a0 0 24%,transparent 25%),#fff",
    korea:"radial-gradient(circle at 50% 42%,#cd2e3a 0 24%,transparent 25%),radial-gradient(circle at 50% 62%,#0047a0 0 24%,transparent 25%),#fff",
    "كوريا الجنوبية":"radial-gradient(circle at 50% 42%,#cd2e3a 0 24%,transparent 25%),radial-gradient(circle at 50% 62%,#0047a0 0 24%,transparent 25%),#fff",
    belgium:"linear-gradient(90deg,#111 0 33%,#fdda24 33% 66%,#ef3340 66%)",
    "بلجيكا":"linear-gradient(90deg,#111 0 33%,#fdda24 33% 66%,#ef3340 66%)",
    netherlands:"linear-gradient(180deg,#ae1c28 0 33%,#fff 33% 66%,#21468b 66%)",
    "هولندا":"linear-gradient(180deg,#ae1c28 0 33%,#fff 33% 66%,#21468b 66%)",
    france:"linear-gradient(90deg,#0055a4 0 33%,#fff 33% 66%,#ef4135 66%)",
    "فرنسا":"linear-gradient(90deg,#0055a4 0 33%,#fff 33% 66%,#ef4135 66%)",
    spain:"linear-gradient(180deg,#aa151b 0 25%,#f1bf00 25% 75%,#aa151b 75%)",
    "إسبانيا":"linear-gradient(180deg,#aa151b 0 25%,#f1bf00 25% 75%,#aa151b 75%)",
    japan:"radial-gradient(circle,#bc002d 0 30%,transparent 31%),#fff",
    "اليابان":"radial-gradient(circle,#bc002d 0 30%,transparent 31%),#fff",
    canada:"radial-gradient(circle,#d80621 0 18%,transparent 19%),linear-gradient(90deg,#d80621 0 24%,#fff 24% 76%,#d80621 76%)",
    "كندا":"radial-gradient(circle,#d80621 0 18%,transparent 19%),linear-gradient(90deg,#d80621 0 24%,#fff 24% 76%,#d80621 76%)",
    austria:"linear-gradient(180deg,#ed2939 0 33%,#fff 33% 66%,#ed2939 66%)",
    "النمسا":"linear-gradient(180deg,#ed2939 0 33%,#fff 33% 66%,#ed2939 66%)",
    denmark:"linear-gradient(90deg,transparent 0 30%,#fff 30% 44%,transparent 44%),linear-gradient(180deg,transparent 0 40%,#fff 40% 60%,transparent 60%),#c8102e",
    "الدنمارك":"linear-gradient(90deg,transparent 0 30%,#fff 30% 44%,transparent 44%),linear-gradient(180deg,transparent 0 40%,#fff 40% 60%,transparent 60%),#c8102e",
    finland:"linear-gradient(90deg,transparent 0 30%,#002f6c 30% 46%,transparent 46%),linear-gradient(180deg,transparent 0 38%,#002f6c 38% 62%,transparent 62%),#fff",
    "فنلندا":"linear-gradient(90deg,transparent 0 30%,#002f6c 30% 46%,transparent 46%),linear-gradient(180deg,transparent 0 38%,#002f6c 38% 62%,transparent 62%),#fff",
    ireland:"linear-gradient(90deg,#169b62 0 33%,#fff 33% 66%,#ff883e 66%)",
    "أيرلندا":"linear-gradient(90deg,#169b62 0 33%,#fff 33% 66%,#ff883e 66%)",
    poland:"linear-gradient(180deg,#fff 0 50%,#dc143c 50%)",
    "بولندا":"linear-gradient(180deg,#fff 0 50%,#dc143c 50%)",
    hungary:"linear-gradient(180deg,#ce2939 0 33%,#fff 33% 66%,#477050 66%)",
    "المجر":"linear-gradient(180deg,#ce2939 0 33%,#fff 33% 66%,#477050 66%)",
    romania:"linear-gradient(90deg,#002b7f 0 33%,#fcd116 33% 66%,#ce1126 66%)",
    "رومانيا":"linear-gradient(90deg,#002b7f 0 33%,#fcd116 33% 66%,#ce1126 66%)",
    china:"radial-gradient(circle at 28% 30%,#ffde00 0 13%,transparent 14%),#de2910",
    "الصين":"radial-gradient(circle at 28% 30%,#ffde00 0 13%,transparent 14%),#de2910",
    turkey:"radial-gradient(circle at 42% 50%,#fff 0 24%,transparent 25%),radial-gradient(circle at 48% 50%,#e30a17 0 20%,transparent 21%),#e30a17",
    turkiye:"radial-gradient(circle at 42% 50%,#fff 0 24%,transparent 25%),radial-gradient(circle at 48% 50%,#e30a17 0 20%,transparent 21%),#e30a17",
    "تركيا":"radial-gradient(circle at 42% 50%,#fff 0 24%,transparent 25%),radial-gradient(circle at 48% 50%,#e30a17 0 20%,transparent 21%),#e30a17",
    qatar:"linear-gradient(90deg,#fff 0 34%,#8a1538 34%)",
    "قطر":"linear-gradient(90deg,#fff 0 34%,#8a1538 34%)",
    uae:"linear-gradient(90deg,#ff0000 0 28%,transparent 28%),linear-gradient(180deg,#00732f 0 33%,#fff 33% 66%,#111 66%)",
    "الإمارات":"linear-gradient(90deg,#ff0000 0 28%,transparent 28%),linear-gradient(180deg,#00732f 0 33%,#fff 33% 66%,#111 66%)",
    egypt:"linear-gradient(180deg,#ce1126 0 33%,#fff 33% 66%,#111 66%)",
    "مصر":"linear-gradient(180deg,#ce1126 0 33%,#fff 33% 66%,#111 66%)",
    portugal:"linear-gradient(90deg,#046a38 0 40%,#da291c 40%)",
    "البرتغال":"linear-gradient(90deg,#046a38 0 40%,#da291c 40%)",
    estonia:"linear-gradient(180deg,#0072ce 0 33%,#111 33% 66%,#fff 66%)",
    "إستونيا":"linear-gradient(180deg,#0072ce 0 33%,#111 33% 66%,#fff 66%)",
    ghana:"linear-gradient(180deg,#ce1126 0 33%,#fcd116 33% 66%,#006b3f 66%)",
    "غانا":"linear-gradient(180deg,#ce1126 0 33%,#fcd116 33% 66%,#006b3f 66%)",
    lithuania:"linear-gradient(180deg,#fdb913 0 33%,#006a44 33% 66%,#c1272d 66%)",
    "ليتوانيا":"linear-gradient(180deg,#fdb913 0 33%,#006a44 33% 66%,#c1272d 66%)",
    croatia:"linear-gradient(180deg,#e8112d 0 33%,#fff 33% 66%,#003087 66%)",
    "كرواتيا":"linear-gradient(180deg,#e8112d 0 33%,#fff 33% 66%,#003087 66%)",
    mexico:"linear-gradient(90deg,#006847 0 33%,#fff 33% 66%,#ce1126 66%)",
    "المكسيك":"linear-gradient(90deg,#006847 0 33%,#fff 33% 66%,#ce1126 66%)",
    azerbaijan:"linear-gradient(180deg,#00b5e2 0 33%,#ef3340 33% 66%,#509e2f 66%)",
    "أذربيجان":"linear-gradient(180deg,#00b5e2 0 33%,#ef3340 33% 66%,#509e2f 66%)",
    slovakia:"linear-gradient(180deg,#fff 0 33%,#0b4ea2 33% 66%,#ee1c25 66%)",
    "سلوفاكيا":"linear-gradient(180deg,#fff 0 33%,#0b4ea2 33% 66%,#ee1c25 66%)",
    greece:"repeating-linear-gradient(180deg,#0d5eaf 0 18%,#fff 18% 36%)",
    "اليونان":"repeating-linear-gradient(180deg,#0d5eaf 0 18%,#fff 18% 36%)",
    kazakhstan:"radial-gradient(circle at 42% 50%,#fec50c 0 22%,transparent 23%),#00afca",
    "كازاخستان":"radial-gradient(circle at 42% 50%,#fec50c 0 22%,transparent 23%),#00afca",
    switzerland:"linear-gradient(90deg,transparent 0 40%,#fff 40% 60%,transparent 60%),linear-gradient(180deg,transparent 0 34%,#fff 34% 66%,transparent 66%),#da291c",
    "سويسرا":"linear-gradient(90deg,transparent 0 40%,#fff 40% 60%,transparent 60%),linear-gradient(180deg,transparent 0 34%,#fff 34% 66%,transparent 66%),#da291c"
  };
  return flags[key] || flags[countryLabelText] || "";
}

function renderHomeRadarBlips(top) {
  const box = $("homeRadarBlips");
  if (!box) return;
  const groups = new Map();
  for (const item of top) {
    const country = homeRadarPrimaryCountry(item.s);
    if (!groups.has(country)) groups.set(country, []);
    groups.get(country).push(item);
  }
  const positions = groups.size === 1
    ? [{ x: 66, y: 32 }]
    : groups.size === 2
      ? [{ x: 68, y: 30 }, { x: 30, y: 62 }]
      : [{ x: 68, y: 27 }, { x: 27, y: 43 }, { x: 63, y: 70 }];
  box.replaceChildren(...[...groups.entries()].map(([country, items], index) => {
    const button = el("button", "home-radar-blip");
    button.type = "button";
    button.dataset.countryKey = country;
    button.style.left = `${positions[index].x}%`;
    button.style.top = `${positions[index].y}%`;
    button.style.setProperty("--blip-delay", `${index * 220}ms`);
    button.setAttribute("aria-pressed", homeRadarSelectedCountry === country ? "true" : "false");
    button.setAttribute("aria-controls", items.map((item) => `home-radar-card-${item.s.id}`).join(" "));
    const fullCountries = [...new Set(items.flatMap((item) => countryLabel(item.s.country).split("/").map((part) => part.trim()).filter(Boolean)))];
    const extraCountriesForLabel = Math.max(0, fullCountries.length - 1);
    const plusMeaning = items.length === 1 && extraCountriesForLabel
      ? `، و+${extraCountriesForLabel} تعني ${extraCountriesForLabel} دولة إضافية تغطيها نفس المنحة، لا فرصًا إضافية`
      : items.length > 1 ? `، و×${items.length} تعني ${items.length} منح من نفس الدولة` : "";
    button.title = items.length === 1 && extraCountriesForLabel
      ? `${country} +${extraCountriesForLabel}: نفس المنحة تغطي دولًا إضافية`
      : items.length > 1 ? `${country} ×${items.length}: منح متعددة من نفس الدولة` : country;
    button.setAttribute("aria-label", `${fullCountries.join(" / ") || country}${plusMeaning}: ${items.map((item) => item.s.name || "منحة").join("، ")}. اضغط لتمييز البطاقة.`);
    button.classList.toggle("is-selected", homeRadarSelectedCountry === country);
    const dot = el("span", "home-radar-blip-dot");
    dot.setAttribute("aria-hidden", "true");
    const extraCountries = Math.max(0, fullCountries.length - 1);
    const label = el("span", "home-radar-blip-label", country);
    const badge = items.length > 1
      ? el("span", "home-radar-count-badge is-multiple", `×${items.length}`)
      : extraCountries ? el("span", "home-radar-count-badge is-extra-countries", `+${extraCountries}`) : null;
    if (badge) badge.setAttribute("aria-hidden", "true");
    const badgeTip = badge ? el("span", "home-radar-badge-tip", items.length > 1
      ? `×${items.length} = ${items.length} منح في ${country}`
      : `+${extraCountries} = دول إضافية ضمن نفس المنحة`) : null;
    if (badgeTip) { badgeTip.setAttribute("role", "tooltip"); badgeTip.setAttribute("aria-hidden", "true"); }
    const flagBackground = homeRadarFlagBackground(items[0], country);
    if (flagBackground) {
      const flag = el("span", "home-radar-flag");
      flag.setAttribute("aria-hidden", "true");
      flag.style.background = flagBackground;
      button.append(dot, flag, label, ...(badge ? [badge, badgeTip] : []));
    } else {
      button.append(dot, label, ...(badge ? [badge, badgeTip] : []));
    }
    if (document.body.dataset.homeRadarState === "scanning") {
      button.disabled = true;
      button.classList.add("is-disabled");
      button.setAttribute("aria-disabled", "true");
    }
    if (items.length > 1) {
      button.setAttribute("aria-haspopup", "menu");
      button.setAttribute("aria-expanded", "false");
    }
    button.addEventListener("mouseenter", () => button.classList.remove("is-tooltip-dismissed"));
    button.addEventListener("focus", () => button.classList.remove("is-tooltip-dismissed"));
    button.addEventListener("click", () => {
      button.classList.remove("is-tooltip-dismissed");
      if (items.length > 1) openHomeRadarChooser(country, items, button);
      else { closeHomeRadarChooser(false); selectHomeRadarCountry(country, true); }
    });
    return button;
  }));
}
function homeRadarEmpty(title, body, ctaText, href) {
  const box = el("div", "home-radar-empty");
  box.append(el("strong", "", title), el("p", "", body));
  if (ctaText && href) {
    const link = el("a", "btn btn-gold", ctaText);
    link.href = href;
    box.append(link);
  }
  return box;
}
function setHomeRadarProfileCard(title, text, actionText, href, completed) {
  const card = $("homeRadarProfileCard");
  if (!card) return;
  if ($("homeRadarProfileTitle")) $("homeRadarProfileTitle").textContent = title;
  if ($("homeRadarProfileText")) $("homeRadarProfileText").textContent = text;
  const action = $("homeRadarProfileAction");
  if (action) { action.textContent = actionText; action.href = href; }
  const pct = Math.max(0, Math.min(100, Math.round((Number(completed) || 0) / 7 * 100)));
  card.style.setProperty("--profile-progress", `${pct}%`);
  card.dataset.complete = completed >= 4 ? "true" : "false";
}
function wireHomeRadarVisibility(section) {
  if (section.dataset.observerWired || !("IntersectionObserver" in window)) {
    document.body.classList.add("home-radar-inview");
    return;
  }
  section.dataset.observerWired = "true";
  // Adopted from ChatGPT radar-home.js review: pause motion in hidden tabs too.
  document.addEventListener("visibilitychange", () => {
    document.body.classList.toggle("home-radar-tab-hidden", document.visibilityState !== "visible");
  });
  document.body.classList.toggle("home-radar-tab-hidden", document.visibilityState !== "visible");
  const target = document.querySelector(".home-radar-visual") || section;
  new IntersectionObserver((entries) => {
    document.body.classList.toggle("home-radar-inview", entries.some((entry) => entry.isIntersecting));
  }, { threshold: 0.08 }).observe(target);
}
function closeHomeRadarChooser(returnFocus = false) {
  const chooser = $("homeRadarChooser");
  if (!chooser || chooser.hidden) return;
  chooser.hidden = true;
  chooser.replaceChildren();
  const opener = document.querySelector('.home-radar-blip[aria-expanded="true"]');
  opener?.setAttribute("aria-expanded", "false");
  if (returnFocus) opener?.focus();
}
function openHomeRadarChooser(country, items, opener) {
  const chooser = $("homeRadarChooser");
  if (!chooser) { selectHomeRadarCountry(country, true); return; }
  chooser.replaceChildren(
    el("strong", "home-radar-chooser-title", `${country} · اختر منحة`),
    el("p", "home-radar-chooser-note", `×${items.length} تعني ${items.length} منح متعددة في ${country}، وليست دولًا إضافية.`));
  for (const item of items) {
    const option = el("button", "home-radar-chooser-option", item.s.name || "منحة");
    option.type = "button";
    option.setAttribute("role", "menuitem");
    option.addEventListener("click", () => {
      closeHomeRadarChooser(false);
      selectHomeRadarCountry(country, true, item.s.id);
    });
    chooser.append(option);
  }
  chooser.hidden = false;
  opener?.setAttribute("aria-expanded", "true");
  chooser.querySelector("button")?.focus();
}
function renderHomeRadar() {
  const section = $("homeRadar");
  if (!section || PAGE !== "home") return;
  const status = $("homeRadarStatus");
  const results = $("homeRadarResults");
  const blips = $("homeRadarBlips");
  const coreTitle = $("homeRadarCoreTitle");
  const coreText = $("homeRadarCoreText");
  if (!section.dataset.followWired) {
    section.dataset.followWired = "true";
    results?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-add]");
      if (!button || button.disabled) return;
      addPipeline(Number(button.dataset.add), button);
    });
  }
  wireHomeRadarVisibility(section);
  if (!section.dataset.chooserWired) {
    section.dataset.chooserWired = "true";
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      const chooser = $("homeRadarChooser");
      if (chooser && !chooser.hidden) {
        closeHomeRadarChooser(true);
        return;
      }
      const blip = event.target.closest?.(".home-radar-blip")
        || document.querySelector(".home-radar-blip.is-selected");
      if (blip?.querySelector(".home-radar-badge-tip")) {
        blip.classList.add("is-tooltip-dismissed");
        if (document.activeElement === blip) blip.blur();
      }
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest("#homeRadarChooser,.home-radar-blip")) closeHomeRadarChooser(false);
    });
  }
  const readiness = profileReadiness();
  const setHomeRadarState = (state) => {
    section.dataset.state = state;
    document.body.dataset.homeRadarState = state;
  };
  const setCore = (title, text) => {
    if (coreTitle) coreTitle.textContent = title;
    if (coreText) coreText.textContent = text;
  };
  if (!homeRadarAuthResolved || (user && !homeRadarProfileLoaded)) {
    setHomeRadarState("loading");
    if (status) status.textContent = "جارٍ قراءة ملفك قبل تشغيل الرادار…";
    setCore("ملفك", "");
    setHomeRadarProfileCard("بنقرأ ملفك", "جارٍ تجهيز حالة الرادار…", "ملفك", "profile.html", readiness.completed);
    homeRadarSelectedCountry = "";
    closeHomeRadarChooser(false);
    blips?.replaceChildren();
    results?.replaceChildren(skeletonCards(3, "جارٍ قراءة ملفك وتجهيز الرادار", "profile"));
    results?.setAttribute("aria-busy", "true");
    return;
  }
  if (!readiness.sufficient) {
    window.clearTimeout(homeRadarScanTimer);
    homeRadarCompletedScanKey = "";
    homeRadarSelectedCountry = "";
    setHomeRadarState("incomplete");
    setCore("أكمل ملفك", `${readiness.completed}/7`);
    setHomeRadarProfileCard(
      `ملفك اكتمل ${Math.round(readiness.completed / 7 * 100)}%`,
      `الناقص: ${readiness.missing.join("، ")}. الرادار هادي وبلا نتائج لحد ما يكفي.`,
      "أكمل ملفك", "profile.html", readiness.completed);
    if (status) status.textContent = `الرادار هادي لحد ما ملفك يكفي للترشيح. الناقص: ${readiness.missing.join("، ")}.`;
    blips?.replaceChildren();
    results?.removeAttribute("aria-busy");
    results?.replaceChildren(homeRadarEmpty(
      "شغّل الرادار بملفك، من غير نتائج وهمية",
      `محتاج المستوى المستهدف والتخصص ومعلومتين إضافيتين على الأقل. الناقص الآن: ${readiness.missing.join("، ")}. تقدر تكمله كزائر على جهازك أو من حسابك، وبعدها تظهر أقرب 3 أوليًا.`,
      "أكمل ملفك الدراسي",
      "profile.html",
    ));
    return;
  }
  setCore("ملفك", "");
  setHomeRadarProfileCard("ملفك جاهز!", "جارٍ تجهيز أقرب 3 لملفك أوليًا، من غير تأكيد أهلية.", "عرض النتائج", "#homeRadar", readiness.completed);
  if (homeRadarLoadError) {
    setHomeRadarState("error");
    if (status) status.textContent = "تعذر تحميل المنح، فالرادار لم يعرض نتائج من بيانات ناقصة.";
    setHomeRadarProfileCard("ملفك جاهز!", "تعذر تحميل المنح الآن، فمفيش نتائج من بيانات ناقصة.", "حاول من النتائج", "#homeRadar", readiness.completed);
    blips?.replaceChildren();
    const retry = errorState("تعذر تشغيل الرادار الآن", "تحقق من اتصالك وحاول مرة أخرى. ملفك محفوظ، ومفيش نتيجة اتحسبت من بيانات ناقصة.", () => loadScholarships(), "لن تظهر نتائج قديمة باعتبارها جديدة.");
    results?.removeAttribute("aria-busy");
    results?.replaceChildren(retry);
    return;
  }
  if (!scholarshipsLoaded) {
    setHomeRadarState("loading");
    if (status) status.textContent = "ملفك كافٍ. جارٍ تحميل المنح قبل المسح…";
    closeHomeRadarChooser(false);
    blips?.replaceChildren();
    results?.replaceChildren(skeletonCards(3, "جارٍ تحميل المنح وتجهيز الرادار"));
    results?.setAttribute("aria-busy", "true");
    return;
  }
  const selection = homeRadarSelection();
  const scanKey = [
    localScope,
    JSON.stringify(profile),
    selection.top.map((item) => `${item.s.id}:${item.match.score}`).join(","),
    selection.pool.length,
    allScholarships.length,
  ].join("|");
  if (["complete", "zero"].includes(section.dataset.state) && homeRadarCompletedScanKey === scanKey && results?.querySelector(".home-radar-card,.home-radar-empty")) {
    updateSavedButtons();
    return;
  }
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const scanning = !reducedMotion && homeRadarCompletedScanKey !== scanKey;
  setHomeRadarState(scanning ? "scanning" : selection.top.length ? "complete" : "zero");
  results?.setAttribute("aria-busy", scanning ? "true" : "false");
  if (status) {
    status.textContent = scanning
      ? "جارٍ مسح المنح حسب ملفك…"
      : selection.top.length
        ? `ظهرت ${selection.top.length} من أقرب المنح لملفك أوليًا. النقاط بأسماء الدول؛ اضغط دولة لتمييز بطاقتها.`
        : "اكتمل المسح، ومفيش منحة عدّت حد الترشيح الأولي لملفك الحالي.";
  }
  setHomeRadarProfileCard(
    "ملفك جاهز!",
    scanning
      ? "جارٍ مسح أقرب 3 لملفك أوليًا، من غير تأكيد أهلية."
      : selection.top.length
        ? `ظهرت ${selection.top.length} أقرب أوليًا. راجع الشروط والمصدر الرسمي.`
        : "اكتمل المسح ومفيش منحة عدّت حد الترشيح الحالي.",
    selection.top.length ? "عرض النتائج" : "عدّل ملفك",
    selection.top.length ? "#homeRadar" : "profile.html",
    readiness.completed);
  renderHomeRadarBlips(selection.top);
  const nodes = [];
  if (selection.isOther) {
    nodes.push(el("p", "home-radar-note", "اخترت «أخرى»، فالمستوى غير مقاس هنا. دي أقرب 3 بالمؤشر الناقص عنصر المستوى، من غير إخفاء باقي المنح؛ شوف الكتالوج كله مرتبًا لو هدفك دبلومة أو زمالة أو دراسة حرة."));
  } else if (selection.top.length && selection.top.length < 3) {
    nodes.push(el("p", "home-radar-note", `وجدنا ${selection.top.length} فقط عدّت حد الترشيح الأولي، فمش هنكمل العدد بمنح أضعف ونسميها ترشيحًا. البدائل تحت للمراجعة فقط.`));
  }
  if (selection.top.length) {
    nodes.push(...selection.top.map((item, index) => homeRadarCard(item, index + 1)));
  } else {
    nodes.push(homeRadarEmpty(
      "مفيش منحة عدّت حد الترشيح الأولي",
      `${fitExclusionText(selection.reasonCounts)} عدم الظهور هنا لا يعني عدم الأهلية؛ ممكن تكون الشروط أو التخصص أو المستوى محتاجة مراجعة، أو البيانات المنظمة ناقصة. عدّل ملفك أو شوف كل المنح وأسباب الاستبعاد.`,
      "عدّل ملفك",
      "profile.html",
    ));
  }
  if (selection.top.length < 3) {
    const alternatives = homeRadarAlternatives(selection.alternatives);
    if (alternatives) nodes.push(alternatives);
  }
  results?.replaceChildren(...nodes);
  updateSavedButtons();
  if (homeRadarSelectedCountry) selectHomeRadarCountry(homeRadarSelectedCountry, false);
  window.clearTimeout(homeRadarScanTimer);
  if (scanning) {
    homeRadarScanTimer = window.setTimeout(() => {
      if (!$("homeRadar")) return;
      homeRadarCompletedScanKey = scanKey;
      setHomeRadarState(selection.top.length ? "complete" : "zero");
      for (const blip of document.querySelectorAll(".home-radar-blip")) {
        blip.disabled = false;
        blip.classList.remove("is-disabled");
        blip.removeAttribute("aria-disabled");
      }
      results?.setAttribute("aria-busy", "false");
      if (status) {
        status.textContent = selection.top.length
          ? `اكتمل المسح. ظهرت ${selection.top.length} من أقرب المنح لملفك أوليًا. النقاط بأسماء الدول؛ اضغط دولة لتمييز بطاقتها.`
          : "اكتمل المسح، ومفيش منحة عدّت حد الترشيح الأولي لملفك الحالي. البدائل تحت للمراجعة فقط.";
      }
      setHomeRadarProfileCard(
        "ملفك جاهز!",
        selection.top.length
          ? `ظهرت ${selection.top.length} أقرب أوليًا. راجع الشروط والمصدر الرسمي.`
          : "اكتمل المسح ومفيش منحة عدّت حد الترشيح الحالي.",
        selection.top.length ? "عرض النتائج" : "عدّل ملفك",
        selection.top.length ? "#homeRadar" : "profile.html",
        readiness.completed);
    }, 2500);
  } else {
    homeRadarCompletedScanKey = scanKey;
  }
}
async function loadHomePipelineState() {
  if (PAGE !== "home") return;
  if (!user) { updateSavedButtons(); return; }
  if (!sb) return;
  const requestedUserId = user.id;
  const { data, error } = await sb.from("pipeline").select("cycle_id").eq("user_id", requestedUserId);
  if (error || !user || user.id !== requestedUserId) return;
  pipelineByCycle = new Map((data || []).map((row) => [Number(row.cycle_id), { cycle_id: Number(row.cycle_id) }]));
  updateSavedButtons();
}

function syncProfileBanner(){
  const title=$("profile-first-title"),text=$("profile-first-text"),cta=$("profile-first-cta"),fitCta=$("profile-fit-cta");
  if(!title||!text||!cta)return;
  const readiness=profileReadiness();
  const readinessTitle=$("catalogReadinessTitle"),readinessText=$("catalogReadinessText"),readinessMeter=$("catalogReadinessMeter"),readinessFill=$("catalogReadinessFill");
  if(readinessTitle)readinessTitle.textContent=`جاهزية ملفك ${readiness.completed}/7`;
  if(readinessText)readinessText.textContent=readiness.sufficient?"كافٍ لترشيح أولي، من غير وعد أهلية.":`الناقص: ${readiness.missing.join("، ")}.`;
  if(readinessMeter)readinessMeter.setAttribute("aria-valuenow",String(readiness.completed));
  if(readinessFill)readinessFill.style.width=`${Math.round(readiness.completed/7*100)}%`;
  if(readiness.sufficient){
    if(profile.target_level==="other"){
      title.textContent="كل المنح مرتبة حسب توافقك الأولي";
      text.textContent="اخترت «أخرى»، فمستواك غير مقاس هنا. هنعرض كل المنح مرتبة بالتوافق من غير ما نخفي أي منحة باسم الترشيح؛ النسبة مؤشر تنظيمي ناقص عنصر المستوى، وليست احتمال قبول أو حكم أهلية.";
      if(fitCta)fitCta.textContent="شوف كل المنح مرتبة ليك";
    }else{
      title.textContent="المنح المناسبة ليك أوليًا جاهزة";
      text.textContent="ملفك جاهز للترشيح الأولي. النسبة مؤشر تنظيمي من بياناتك، وليست احتمال قبول؛ تقدر تشوف كل المنح وأسباب الاستبعاد في أي وقت.";
      if(fitCta)fitCta.textContent="شوف المنح المناسبة ليك";
    }
    cta.textContent="عدّل ملفك";
    fitCta?.classList.remove("hidden");
  }else{
    title.textContent="خصص ملفك الدراسي لترى المناسبة ليك";
    text.textContent="من غير مستوى وتخصص ومعلومتين إضافيتين على الأقل، هنعرض كل المنح من غير نسبة توافق مضللة. تقدر تبحث بالعربية مثل: زراعة، ألمانيا، ماجستير.";
    cta.textContent="خصص ملفك الدراسي";
    fitCta?.classList.add("hidden");
  }
}
function syncProfileFitCta(force) {
  const cta = $("profileFitCta");
  if (!cta) return;
  const show = force === undefined ? profileReadiness().sufficient : Boolean(force);
  cta.textContent = profile.target_level === "other" ? "شوف كل المنح مرتبة ليك" : "شوف المنح المناسبة ليك";
  cta.classList.toggle("hidden", !show);
}
function resolveCatalogProfile() {
  if (!catalogProfilePending) return;
  catalogProfilePending = false;
  if (PAGE === "scholarships") renderCards();
}
function renderCards() {
  syncProfileBanner();
  const cards = $("cards");
  if (!cards || !scholarshipsLoaded) return;
  const view = effectiveCatalogView();
  syncCatalogViewControls(view);
  if (catalogProfilePending && catalogViewExplicit !== "all") {
    cards.setAttribute("aria-busy", "true");
    if ($("loadMsg")) $("loadMsg").textContent = "جارٍ تجهيز عرض المنح حسب ملفك…";
    cards.replaceChildren(skeletonCards(6, "جارٍ تجهيز الترشيح حسب ملفك"));
    return;
  }
  cards.removeAttribute("aria-busy");
  if ($("loadMsg")) $("loadMsg").textContent = "";
  const q = $("searchInput")?.value || "";
  const nowMs = Date.now();
  const assessments = new Map(allScholarships.map((s) => [s.id, fitAssessment(s, firstCycle(s), nowMs)]));
  const fitTotal = [...assessments.values()].filter((item) => item.fit).length;
  const reasonCounts = fitReasonCounts(assessments);
  const baseList = allScholarships.filter((s) => {
    const cycle = firstCycle(s);
    if (!matchesAdvanced(s, cycle)) return false;
    const hay = radarCore.scholarshipSearchText
      ? radarCore.scholarshipSearchText(s)
      : normalized([s.name, s.provider, s.country, s.level, s.fields, s.funding_type, s.funding_coverage].filter(Boolean).join(" "));
    return !q || (radarCore.matchesSearchText ? radarCore.matchesSearchText(hay, q) : hay.includes(normalized(q)));
  });
  const list = view === "fit" ? baseList.filter((s) => assessments.get(s.id)?.fit) : baseList;
  const requestedSort = $("sortSelect")?.value || "deadline";
  const sortMode = view === "fit" && !catalogSortExplicit ? "compatibility" : requestedSort;
  const openness = (s) => {
    const deadline = deadlineOf(firstCycle(s));
    if (deadline && deadline.getTime() >= nowMs) return 0;
    if (!deadline) return 1;
    return 2;
  };
  list.sort((a, b) => {
    const group = openness(a) - openness(b);
    if (group) return group;
    const da = deadlineOf(firstCycle(a))?.getTime() || Infinity;
    const db = deadlineOf(firstCycle(b))?.getTime() || Infinity;
    if (sortMode === "compatibility") {
      const byScore = (assessments.get(b.id)?.score ?? -1) - (assessments.get(a.id)?.score ?? -1);
      const byConflict = (assessments.get(a.id)?.structuredConflicts || 0) - (assessments.get(b.id)?.structuredConflicts || 0);
      return byScore || byConflict || da - db;
    }
    if (sortMode === "name") return String(a.name || "").localeCompare(String(b.name || ""), "ar");
    return openness(a) === 2 ? db - da : da - db;
  });

  const summary = $("fitSummary");
  if (summary) {
    if (view === "fit") {
      const readiness = profileReadiness();
      summary.classList.remove("hidden");
      if (!readiness.sufficient) {
        summary.textContent = `الترشيح الأولي محتاج ملفًا كافيًا: الناقص ${readiness.missing.join("، ")}. كل المنح (${allScholarships.length}) لسه متاحة من زر «كل المنح».`;
      } else if (profile.target_level === "other") {
        const filteredNote = baseList.length !== allScholarships.length
          ? ` المعروض بعد بحثك وفلاترك: ${list.length} من ${allScholarships.length}.`
          : ` المعروض: كل المنح (${allScholarships.length}).`;
        summary.textContent = `اخترت «أخرى»، فمستواك غير مقاس هنا؛ عشان كده مش هنخفي أي منحة باسم الترشيح.${filteredNote} الترتيب الافتراضي: المفتوحة أولًا، وداخل كل حالة بالتوافق الأولي ثم الإغلاق، والمنتهية آخرًا من غير إخفاء. النسبة ناقصة عنصر المستوى وليست حكم أهلية؛ راجع المصدر الرسمي.`;
      } else {
        const filteredNote = baseList.length !== allScholarships.length
          ? ` المعروض بعد بحثك وفلاترك: ${list.length}.`
          : "";
        summary.textContent = `مناسبة ليك أوليًا: ${fitTotal} من ${allScholarships.length}. ${fitExclusionText(reasonCounts)}${filteredNote} ده ترشيح أولي لا حكم أهلية؛ راجع المصدر الرسمي.`;
      }
    } else {
      summary.classList.add("hidden");
      summary.textContent = "";
    }
  }
  renderFilterState(list.length, view === "fit");
  if (!list.length) {
    if (allScholarships.length) {
      const readiness = profileReadiness();
      let box;
      if (view === "fit" && !readiness.sufficient) {
        box = emptyState("خصص ملفك الدراسي الأول", `الناقص: ${readiness.missing.join("، ")}. قبلها لا نعرض نسبة أو ترشيحًا مضللًا، وكل المنح متاحة.`, "خصص ملفك الدراسي", "profile.html");
      } else if (view === "fit" && fitTotal === 0) {
        box = emptyState("مفيش منحة عدّت حد الترشيح الأولي", `${fitExclusionText(reasonCounts)} جرّب تعديل ملفك أو شوف كل المنح؛ عدم الترشيح لا يعني عدم الأهلية.`, "عدّل ملفك", "profile.html");
      } else if (view === "fit") {
        box = emptyState("مفيش مناسبة ليك بهذه الاختيارات", "غيّر البحث أو الفلاتر، أو شوف كل المنح. الترشيح الأولي لا يخفي المنح نهائيًا.", "عدّل ملفك", "profile.html");
      } else if (advancedFilters.fit && !readiness.sufficient) {
        box = emptyState("أكمل ملفك لترى توافقك", "فلتر التوافق يحتاج المستوى والتخصص ومعلومتين إضافيتين على الأقل؛ قبلها لا نعرض نسبة أو نرتب بها.", "خصص ملفك الدراسي", "profile.html");
      } else {
        box = emptyState("ما لقيناش نتائج بهذه الاختيارات", "جرّب كلمة عربية أو إنجليزية مختلفة مثل زراعة أو ألمانيا أو ماجستير، أو غيّر الفلاتر.");
      }
      if (view === "fit") {
        const allButton = el("button", "btn btn-gold", "شوف كل المنح");
        allButton.type = "button";
        allButton.addEventListener("click", () => {
          catalogViewExplicit = "all";
          syncCatalogUrl();
          renderCards();
        });
        box.append(document.createElement("br"), allButton);
      }
      const hasFilters = Boolean(q.trim() || activeFilter || activeAdvancedEntries().length);
      if (hasFilters) {
        const clear = el("button", "btn btn-ghost", "مسح الفلاتر");
        clear.type = "button";
        clear.addEventListener("click", clearAllFilters);
        box.append(document.createElement("br"), clear);
      }
      cards.replaceChildren(box);
    } else {
      cards.replaceChildren(emptyState("لا توجد منح منشورة بعد", "ننشر المنحة مع رابط مصدرها الرسمي وتاريخ تحديث البيانات. عد قريبًا."));
    }
    renderCompare();
    return;
  }
  cards.replaceChildren(...list.map(renderScholarship));
  renderCompare();
}

function renderScholarship(s) {
  const cycle = firstCycle(s);
  const article = el("article", "scholarship catalog-card");
  article.dataset.scholarshipId = String(s.id);
  const deadlineDays = cycle && deadlineOf(cycle) ? (deadlineOf(cycle).getTime() - Date.now()) / 864e5 : null;
  if (cycle?.status === "confirmed") article.classList.add("is-verified");
  if (deadlineDays !== null && deadlineDays >= 0 && deadlineDays <= 30) article.classList.add("is-near-deadline");
  if (cycle && pipelineByCycle.has(Number(cycle.id))) article.classList.add("is-saved");
  if (compareIds.has(Number(s.id))) article.classList.add("is-compare-selected");
  const stateBadges = el("div", "catalog-state-badges");
  stateBadges.append(el("span", `state-badge ${cycle?.status === "confirmed" ? "is-confirmed" : "is-unknown"}`,
    cycle?.status === "confirmed" ? "✓ موعد مؤكد" : cycle ? "? موعد متوقع / غير مؤكد" : "? لا دورة منشورة"));
  if (deadlineDays !== null && deadlineDays >= 0 && deadlineDays <= 30) stateBadges.append(el("span", "state-badge is-near", "قريب الإغلاق"));
  if (cycle && pipelineByCycle.has(Number(cycle.id))) stateBadges.append(el("span", "state-badge is-saved", "في قائمتي"));
  if (compareIds.has(Number(s.id))) stateBadges.append(el("span", "state-badge is-selected", "مختارة للمقارنة"));
  const structuredFacts = structuredFactsFor(s);
  if (structuredFacts.length) {
    const factAssessment = compatibility(s, cycle).assessment?.facts;
    stateBadges.append(el("span", `state-badge ${factAssessment?.confirmedConflicts ? "is-conflict" : "is-structured"}`,
      factAssessment?.confirmedConflicts
        ? `تعارض مؤكد في ${factAssessment.confirmedConflicts} حقيقة منظمة`
        : `${structuredFacts.length} حقيقة منظمة · ${factAssessment?.unknownComponents || 0} غير محسوم`));
  } else if (factsLoadState === "failed") {
    stateBadges.append(el("span", "state-badge is-unknown", "الحقائق المنظمة غير محملة الآن"));
  }
  article.append(stateBadges);
  // Status badge + last-verified appear once, in the deadline block below,
  // beside the date they describe (not duplicated above the title).
  article.append(el("h3", "", s.name || "منحة"));
  const detailBtn = el("a", "btn btn-ghost detail-btn", "عرض تفاصيل المنحة ←");
  detailBtn.href = detailHref(s.id);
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
    cta.href = "profile.html";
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
    article.append(deadline, el("p", "verified", `آخر تحديث لبيانات هذه الدفعة: ${dateFmt(cycle.last_verified)} — تحقق من المصدر الرسمي قبل التقديم`));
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
    const add = el("button", "btn btn-gold", addingCycleIds.has(cycleId) ? "جارٍ الحفظ…" : saved ? "✓ في قائمتي · إلغاء المتابعة" : "تابع هذه المنحة");
    add.type = "button"; add.dataset.add = String(cycleId); add.disabled = addingCycleIds.has(cycleId);
    add.setAttribute("aria-pressed", saved ? "true" : "false");
    add.setAttribute("aria-label", `${saved ? "إلغاء متابعة" : "متابعة"} ${s.name || "هذه المنحة"}`);
    add.title = saved ? "إلغاء متابعة هذه المنحة" : (user ? "حفظها في قائمة حسابك" : "حفظها على هذا الجهاز فقط بلا حساب");
    actions.append(add);
  }
  const compareLabel = el("label", "compare-toggle");
  const compare = document.createElement("input"); compare.type = "checkbox"; compare.checked = compareIds.has(Number(s.id)); compare.dataset.compare = String(s.id); compare.setAttribute("aria-label", `قارن ${s.name || "هذه المنحة"}`);
  compareLabel.append(compare, document.createTextNode("قارن")); actions.append(compareLabel);
  const officialUrl = safeUrl(s.official_url);
  if (officialUrl) {
    const link = el("a", "source-link", "تحقق من المصدر الرسمي ↗");
    link.href = officialUrl; link.target = "_blank"; link.rel = "noopener noreferrer"; actions.append(link);
  }
  article.append(actions);
  const compareMsg = el("p", "msg compare-msg hidden");
  article.append(compareMsg);

  const report = el("details", "service-box");
  report.append(el("summary", "", "الإبلاغ عن خطأ في البيانات"));
  const form = el("form", "report-form"); form.dataset.reportScholarship = String(s.id);
  const label = el("label", "", "ما الخطأ؟ اذكر المعلومة والتصحيح إن عرفته");
  const textarea = document.createElement("textarea"); textarea.required = true; textarea.minLength = 3; textarea.maxLength = 1000; textarea.name = "message";
  label.append(textarea);
  const submit = el("button", "btn btn-ghost", user ? "إرسال البلاغ" : "سجّل الدخول للإبلاغ"); submit.type = "submit"; submit.setAttribute("aria-label", `إرسال بلاغ عن بيانات ${s.name || "هذه المنحة"}`);
  const reportMsg = el("p", "msg"); reportMsg.setAttribute("role", "status");
  form.append(label, submit, reportMsg); report.append(form); article.append(report);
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
  addingCycleIds.add(cycleId);
  const wasSaved = pipelineByCycle.has(cycleId);
  if (button) { button.disabled = true; button.textContent = wasSaved ? "جارٍ إلغاء المتابعة…" : "جارٍ الحفظ…"; }
  let message = "";
  try {
    if (!user) {
      const entries = readGuestPipeline();
      const now = new Date().toISOString();
      let next;
      if (wasSaved) {
        next = entries.filter((entry) => entry.cycle_id !== cycleId);
        message = "أُلغيت المتابعة وحُذفت المنحة من قائمة هذا الجهاز.";
      } else {
        if (entries.length >= GUEST_PIPELINE_MAX) throw new Error("guest_pipeline_cap");
        next = [{ cycle_id: cycleId, stage: "interested", next_step: "", saved_at: now, updated_at: now },
          ...entries.filter((entry) => entry.cycle_id !== cycleId)];
        message = "حُفظت في قائمتك على هذا الجهاز فقط. افتح «قائمتي» أو «التقويم» لمتابعة المواعيد والمستندات.";
      }
      if (!writeGuestPipeline(next)) throw new Error("guest_pipeline_write_failed");
      pipelineByCycle = new Map(next.map((entry) => [entry.cycle_id, entry]));
      if (["pipeline", "calendar"].includes(PAGE)) loadPipeline();
    } else if (wasSaved) {
      const { data: removed, error } = await sb.from("pipeline").delete()
        .eq("user_id", user.id).eq("cycle_id", cycleId).select("cycle_id");
      if (error || removed?.length !== 1) throw error || new Error("pipeline delete unconfirmed");
      pipelineByCycle.delete(cycleId);
      message = "أُلغيت المتابعة.";
      await loadPipeline();
    } else {
      const { error } = await sb.rpc("add_pipeline_entry", { p_cycle_id: cycleId, p_stage: "interested" });
      if (error) throw error;
      message = "أُضيفت المنحة إلى قائمة حسابك.";
      await loadPipeline();
    }
  } catch (error) {
    console.error(error);
    message = error?.message === "guest_pipeline_cap"
      ? `وصلت لحد قائمة الزائر على هذا الجهاز (${GUEST_PIPELINE_MAX} منحة). ألغِ متابعة منحة أو نزّل نسخة JSON قبل إضافة أخرى.`
      : error?.message === "guest_pipeline_write_failed"
        ? "تعذر الحفظ على هذا الجهاز. قد يكون التخزين ممتلئًا أو محظورًا في وضع التصفح الخاص."
        : wasSaved ? "تعذر إلغاء المتابعة الآن. تحقق من اتصالك وحاول مرة أخرى."
          : "تعذر الإضافة. قد تكون وصلت لحد النسخة المجانية أو انتهت الدورة أو انقطع الاتصال.";
  } finally {
    addingCycleIds.delete(cycleId);
    if ($("pipelineMsg")) $("pipelineMsg").textContent = message;
    if ($("homeRadarFollowMsg")) $("homeRadarFollowMsg").textContent = message;
    if (message) window.RadarUI?.toast(message, /تعذر|وصلت/.test(message) ? "error" : "success");
    updateSavedButtons();
  }
}

function updateSavedButtons() {
  for (const button of document.querySelectorAll("[data-add]")) {
    const cycleId = Number(button.dataset.add);
    const saved = pipelineByCycle.has(cycleId);
    button.disabled = addingCycleIds.has(cycleId);
    button.textContent = addingCycleIds.has(cycleId) ? "جارٍ الحفظ…"
      : saved ? "✓ في قائمتي · إلغاء المتابعة" : "تابع هذه المنحة";
    button.setAttribute("aria-pressed", saved ? "true" : "false");
  }
}

/* ---------- Pipeline ---------- */
function clearPipeline(message) {
  if (!user) {
    const entries = readGuestPipeline();
    pipelineByCycle = new Map(entries.map((entry) => [entry.cycle_id, entry]));
    if (!scholarshipsLoaded) lastPipeline = null;
    renderCalendar();
    if ($("pipelineMsg")) $("pipelineMsg").textContent = message || (entries.length
      ? `عندك ${entries.length} منحة محفوظة على هذا الجهاز. جارٍ تحميل تفاصيلها ومواعيدها…`
      : "لسه ما تابعتش منحة كزائر. اضغط «تابع هذه المنحة» وستُحفظ على هذا الجهاز فقط بلا حساب.");
    renderGuestNotice(entries.length);
    return;
  }
  pipelineByCycle = new Map();
  lastPipeline = null;
  const today=$("todayStep");if(today){today.classList.add("hidden");today.replaceChildren();}const passport=$("documentPassport");if(passport){passport.classList.add("hidden");$("passportList")?.replaceChildren();}
  renderCalendar();
  $("pipelineCards")?.replaceChildren();
  $("pipelineCards")?.removeAttribute("aria-busy");
  if ($("pipelineMsg")) $("pipelineMsg").textContent = message || "";
  renderGuestNotice(0);
}

function renderGuestNotice(count) {
  const cards = $("pipelineCards");
  let box = $("guestPipelineNotice");
  if (user || !cards) { box?.remove(); return; }
  if (!box) {
    box = el("section", "card guest-notice"); box.id = "guestPipelineNotice";
    box.setAttribute("aria-labelledby", "guest-notice-title");
    ($("todayStep") || cards).before(box);
  }
  const title = el("h2", "", count ? `قائمتك كزائر: ${count} منحة على هذا الجهاز` : "تابع كزائر بلا حساب");
  title.id = "guest-notice-title";
  const text = el("p", "", guestNoticeText());
  const row = el("div", "row pipeline-tools");
  const exportBtn = el("button", "btn btn-ghost", "تنزيل نسخة JSON"); exportBtn.type = "button";
  exportBtn.disabled = !count;
  exportBtn.addEventListener("click", handleGuestExport);
  const icsBtn = el("button", "btn btn-ghost", "تنزيل مواعيدي (.ics)"); icsBtn.type = "button";
  icsBtn.disabled = !count;
  icsBtn.addEventListener("click", downloadPipelineIcs);
  const clearBtn = el("button", "btn danger-btn", "مسح قائمة الزائر من الجهاز"); clearBtn.type = "button";
  clearBtn.disabled = !count;
  clearBtn.addEventListener("click", async () => {
    if (!(await window.RadarUI.confirmDialog({title:"مسح قائمة الزائر؟",body:"سيتم مسح كل منح قائمة الزائر من هذا الجهاز. لا يمكن التراجع؛ نزّل JSON أولًا لو محتاج نسخة.",confirmText:"مسح القائمة",danger:true}))) return;
    if (clearGuestPipeline()) loadPipeline();
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "مُسحت قائمة الزائر من هذا الجهاز.";
  });
  row.append(exportBtn, icsBtn, clearBtn);
  box.replaceChildren(title, text, row);
}

function renderTodayStep(data,byCycle){
  const box=$("todayStep");if(!box)return;
  const rows=(data||[]).map(entry=>({entry,...(byCycle.get(Number(entry.cycle_id))||{})})).filter(x=>x.scholarship);
  if(!rows.length){box.classList.add("hidden");box.replaceChildren();return;}
  const rank=x=>{const d=deadlineOf(x.cycle);return [x.entry.next_step?0:1,d?d.getTime():Infinity];};
  rows.sort((a,b)=>rank(a)[0]-rank(b)[0]||rank(a)[1]-rank(b)[1]);const x=rows[0];const cycle=x.cycle;const confirmed=cycle?.status==="confirmed";
  box.classList.remove("hidden");box.replaceChildren(el("p","eyebrow","خطوة اليوم"),el("h2","",x.entry.next_step||`راجع مرحلة «${STAGE_LABELS[x.entry.stage]||x.entry.stage}» في ${x.scholarship.name}`),el("p","today-meta",`${x.scholarship.name} · ${cycle?`${confirmed?"موعد مؤكد":"موعد متوقع"}: ${dateFmt(cycle.closes_at_effective||cycle.closes_on)}`:"لا توجد دورة منشورة"}${cycle&&!confirmed?" · لا نعتبره تأخيرًا لأن الموعد غير مؤكد":""}`));
  const a=el("a","btn btn-gold","افتح تفاصيل المنحة");a.href=detailHref(x.scholarship.id);box.append(a);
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

function renderPipelineData(data, guestMode) {
  const cards = $("pipelineCards");
  if ($("pipelineMsg")) $("pipelineMsg").textContent = guestMode && data.length
    ? "دي قائمتك المحفوظة على هذا الجهاز فقط. راجع المواعيد والمستندات، ونزّل نسخة JSON لو هتغيّر الجهاز."
    : "";
  if (!data?.length) {
    pipelineByCycle = new Map();
    lastPipeline = { data: [], byCycle: new Map() };
    renderCalendar(); renderTodayStep([],new Map()); renderDocumentPassport([],new Map());
    renderGuestNotice(0);
    cards?.replaceChildren(
      emptyState("لسه ما أضفتش منحة لقائمتك",
        guestMode ? "اضغط «تابع هذه المنحة» على أي منحة وستُحفظ هنا على هذا الجهاز فقط، بلا حساب أو بريد، مع مواعيدها ومستنداتها."
          : "اختر المنح التي تريد متابعتها وستظهر خطوتك التالية هنا.",
        "تصفح المنح", "scholarships.html")
    );
    updateSavedButtons();
    renderGuestMigrationPrompt();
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
  article.dataset.stage = entry.stage || "interested";
  const journey = el("ol", "pipeline-journey");
  journey.setAttribute("aria-label", `رحلة المتابعة: ${STAGE_LABELS[entry.stage] || entry.stage}`);
  const journeySteps = [
    ["interested", "محفوظة"], ["preparing", "أستعد"], ["applied", "تقدمت"],
    ["interview", "مقابلة"], ["result", "نتيجة"],
  ];
  const stageIndex = { interested: 0, preparing: 1, applied: 2, result: 4 }[entry.stage] ?? 0;
  journeySteps.forEach(([key, label], index) => {
    const step = el("li", `pipeline-journey-step${index < stageIndex ? " is-done" : index === stageIndex ? " is-current" : ""}${key === "interview" ? " is-milestone" : ""}`);
    step.append(el("span", "pipeline-journey-dot", index < stageIndex ? "✓" : String(index + 1)), el("span", "", label));
    if (index === stageIndex) step.setAttribute("aria-current", "step");
    if (key === "interview") step.title = "محطة متابعة بصرية؛ ليست مرحلة حفظ منفصلة حاليًا";
    journey.append(step);
  });
  article.append(journey);
  article.append(el("h3", "", found?.scholarship?.name || "منحة محفوظة في قائمتك"));
  if (found?.scholarship) {
    const meta = el("p", "pipeline-meta", [
      countryLabel(found.scholarship.country), levelLabel(found.scholarship.level),
      found.cycle ? (found.cycle.status === "confirmed" ? "موعد مؤكد" : "موعد متوقع") : "لا دورة منشورة",
      entry.next_step ? `التالي: ${entry.next_step}` : "لا خطوة تالية مكتوبة",
    ].filter(Boolean).join(" · "));
    article.append(meta);
    const quick = el("div", "pipeline-quick-actions");
    const compareLink = el("a", "btn btn-ghost", "قارن"); compareLink.href = `compare.html?ids=${encodeURIComponent(found.scholarship.id)}`;
    const calendarLink = el("a", "btn btn-ghost", "التقويم"); calendarLink.href = "calendar.html";
    quick.append(compareLink, calendarLink);
    article.append(quick);
  }
  if (found?.scholarship) {
    const detailBtn = el("a", "btn btn-ghost detail-btn", "عرض تفاصيل المنحة ←");
    detailBtn.href = detailHref(found.scholarship.id);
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
  renderGuestNotice(guestMode ? data.length : 0);
  renderGuestMigrationPrompt();
}

async function loadPipeline() {
  if (!user) {
    const entries = readGuestPipeline();
    pipelineByCycle = new Map(entries.map((entry) => [entry.cycle_id, entry]));
    if (!scholarshipsLoaded && ["pipeline", "calendar"].includes(PAGE)) {
      clearPipeline();
      return;
    }
    renderPipelineData(entries, true);
    return;
  }
  if (!sb) { clearPipeline("تعذر الاتصال بحسابك الآن."); return; }
  if (loadingPipeline) { pipelineRefreshRequested = true; return; }
  loadingPipeline = true;
  const requestedUserId = user.id;
  const cards = $("pipelineCards");
  calendarLoadError = false;
  cards?.setAttribute("aria-busy", "true");
  if (cards && !cards.children.length) cards.replaceChildren(skeletonCards(3, "جارٍ تحميل قائمتك"));
  if ($("calendarBox") && PAGE === "calendar") $("calendarBox").replaceChildren(skeletonCards(2, "جارٍ تحميل التقويم"));
  if ($("pipelineMsg")) $("pipelineMsg").textContent = "جارٍ تحميل قائمتك…";
  try {
    const { data, error } = await sb
      .from("pipeline")
      .select("cycle_id,stage,next_step,updated_at")
      .eq("user_id", requestedUserId)
      .order("updated_at", { ascending: false });
    if (error) throw error;
    if (!user || user.id !== requestedUserId) return;
    renderPipelineData(data || [], false);
  } catch (error) {
    console.error(error);
    if (!user || user.id !== requestedUserId) return;
    calendarLoadError = true;
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "تعذر تحميل قائمتك.";
    cards?.replaceChildren(errorState("حدث خطأ في التحميل", "حاول مرة أخرى.", () => loadPipeline()));
    renderCalendar();
  } finally {
    loadingPipeline = false;
    cards?.removeAttribute("aria-busy");
    if (pipelineRefreshRequested) {
      pipelineRefreshRequested = false;
      loadPipeline();
    }
  }
}

function guestMigrationDismissedKey() { return `radar-guest-migration-dismissed:${user?.id || "guest"}`; }
function renderGuestMigrationPrompt(force = false) {
  document.getElementById("guestMigrationPrompt")?.remove();
  if (!user) return;
  const entries = readGuestPipeline();
  if (!entries.length) return;
  if (!force && readLocal(guestMigrationDismissedKey(), false) === true) {
    if (PAGE === "pipeline") {
      const box = el("section", "card guest-notice"); box.id = "guestMigrationPrompt";
      box.append(el("h2", "", "عندك قائمة زائر على هذا الجهاز"),
        el("p", "", `لقينا ${entries.length} منحة محفوظة كزائر ولم ننقلها لحسابك. تقدر تراجع النقل وقت ما تحب؛ لن يحدث نقل أو مسح صامت.`));
      const open = el("button", "btn btn-ghost", "مراجعة نقل قائمة الزائر"); open.type = "button";
      open.addEventListener("click", () => renderGuestMigrationPrompt(true));
      box.append(open);
      ($("todayStep") || $("pipelineCards"))?.before(box);
    }
    return;
  }
  const box = el("section", "card guest-notice guest-migration"); box.id = "guestMigrationPrompt";
  box.setAttribute("aria-labelledby", "guest-migration-title");
  const title = el("h2", "", `لقينا ${entries.length} منحة تابعتها كزائر على هذا الجهاز`);
  title.id = "guest-migration-title";
  const text = el("p", "", "تحب ننقلها إلى قائمة حسابك؟ لن ننقل أو نمسح أي حاجة من غير اختيارك. المكرر في حسابك لن يتكرر، والمنتهي أو غير المعروف سيبقى على الجهاز لتقرر، ولو وصلت لحد الحساب سيبقى الباقي محفوظًا هنا.");
  const msg = el("p", "msg"); msg.setAttribute("role", "status"); msg.setAttribute("aria-live", "polite");
  const row = el("div", "row pipeline-tools");
  const move = el("button", "btn btn-gold", "نقلها إلى حسابي"); move.type = "button";
  const later = el("button", "btn btn-ghost", "لاحقًا، خلّيها على الجهاز"); later.type = "button";
  const clear = el("button", "btn danger-btn", "مسح نسخة الزائر"); clear.type = "button";
  move.addEventListener("click", async () => {
    move.disabled = later.disabled = clear.disabled = true;
    msg.textContent = "جارٍ فحص قائمة الزائر ونقل المناسب منها…";
    try {
      const result = await migrateGuestPipeline();
      msg.textContent = result.message;
      if (!readGuestPipeline().length) {
        window.setTimeout(() => box.remove(), 4000);
      } else {
        move.disabled = later.disabled = clear.disabled = false;
        title.textContent = `لسه ${readGuestPipeline().length} منحة من قائمة الزائر على هذا الجهاز`;
      }
      if (["pipeline", "calendar", "scholarships"].includes(PAGE)) loadPipeline();
    } catch (error) {
      console.error(error);
      msg.textContent = "تعذر النقل الآن، وقائمة الزائر لم تُمسح. تحقق من اتصالك وحاول مرة أخرى.";
      move.disabled = later.disabled = clear.disabled = false;
    }
  });
  later.addEventListener("click", () => {
    writeLocal(guestMigrationDismissedKey(), true);
    renderGuestMigrationPrompt();
  });
  clear.addEventListener("click", async () => {
    if (!(await window.RadarUI.confirmDialog({title:"مسح نسخة الزائر؟",body:"سيتم مسح نسخة قائمة الزائر من هذا الجهاز نهائيًا. منح حسابك لن تتأثر.",confirmText:"مسح النسخة",danger:true}))) return;
    clearGuestPipeline();
    box.remove();
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "مُسحت نسخة قائمة الزائر من هذا الجهاز؛ قائمة حسابك كما هي.";
  });
  row.append(move, later, clear);
  box.append(title, text, row, msg);
  const anchor = $("todayStep") || $("pipelineCards") || $("returnNotice") || document.querySelector("main .section") || document.querySelector("main");
  if (["todayStep", "pipelineCards", "returnNotice"].includes(anchor?.id)) anchor.before(box);
  else anchor?.prepend(box);
}

async function migrateGuestPipeline() {
  if (!sb || !user) throw new Error("migration_requires_account");
  const entries = readGuestPipeline();
  const uid = user.id;
  const [serverRes, cyclesRes] = await Promise.all([
    sb.from("pipeline").select("cycle_id").eq("user_id", uid),
    sb.from("public_cycles").select("id,status,closes_on,closes_at_effective"),
  ]);
  if (serverRes.error) throw serverRes.error;
  if (cyclesRes.error) throw cyclesRes.error;
  const cycleState = new Map((cyclesRes.data || []).map((cycle) => [Number(cycle.id), {
    deadline: deadlineOf(cycle)?.toISOString() || null, status: cycle.status,
  }]));
  const classified = classifyGuestMigration(entries, (serverRes.data || []).map((row) => row.cycle_id), cycleState);
  const remaining = [...classified.expired, ...classified.unknown];
  let moved = 0, failed = 0;
  for (const entry of classified.ready) {
    if (!user || user.id !== uid) throw new Error("account_changed_during_migration");
    try {
      const { error } = await sb.rpc("add_pipeline_entry", { p_cycle_id: entry.cycle_id, p_stage: entry.stage });
      if (error) throw error;
      if (entry.next_step) {
        const { error: updateError } = await sb.from("pipeline")
          .update({ stage: entry.stage, next_step: entry.next_step })
          .eq("user_id", uid).eq("cycle_id", entry.cycle_id).select("cycle_id");
        if (updateError) throw updateError;
      }
      moved++;
    } catch (error) {
      console.error(error);
      failed++;
      remaining.push(entry);
      // Cap/network failure: keep this and every later ready entry on device.
      const index = classified.ready.indexOf(entry);
      remaining.push(...classified.ready.slice(index + 1));
      break;
    }
  }
  // Duplicates already exist in the account, so their guest copies are safe
  // to retire only after this explicit migration action. Failed/expired/
  // unknown entries stay on the device.
  writeGuestPipeline(remaining);
  const parts = [];
  if (moved) parts.push(`نُقلت ${moved} منحة إلى حسابك`);
  if (classified.duplicates.length) parts.push(`${classified.duplicates.length} كانت موجودة أصلًا في حسابك فلم تتكرر`);
  if (classified.expired.length) parts.push(`${classified.expired.length} دورة منتهية بقيت على الجهاز`);
  if (classified.unknown.length) parts.push(`${classified.unknown.length} دورة غير معروفة بقيت على الجهاز`);
  if (failed) parts.push("توقف النقل عند حد الحساب أو خطأ اتصال، والباقي محفوظ على الجهاز");
  if (!parts.length) parts.push("لا توجد منح جاهزة للنقل");
  return { moved, duplicates: classified.duplicates.length, expired: classified.expired.length,
    unknown: classified.unknown.length, failed, remaining: remaining.length,
    message: parts.join("؛ ") + "." };
}

/* ---------- Profile ---------- */
function fillProfileForm() {
  if (PAGE === "home") renderHomeRadar();
  if (!$("profileLevel")) return;
  $("profileLevel").value = profile.target_level || "";
  $("profileField").value = profile.specialization || "";
  $("profileGrade").value = profile.grade_pct ?? "";
  $("profileEnglish").value = profile.english_level || "";
  $("profileGraduation").value = profile.graduation_year ?? "";
  $("profileAge").value = profile.age ?? "";
  $("profileNationality").value = profile.nationality || "";
  syncProfileFitCta();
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
let loadProfileInFlight = null;
function loadProfile(options = {}) {
  const key = `${localScope}:${options.readOnly ? "read-only" : "full"}`;
  if (loadProfileInFlight?.key === key) return loadProfileInFlight.promise;
  const promise = loadProfileOnce(options).finally(() => {
    if (loadProfileInFlight?.promise === promise) loadProfileInFlight = null;
  });
  loadProfileInFlight = { key, promise };
  return promise;
}
async function loadProfileOnce(options = {}) {
  const requestedUserId = user?.id || null;
  const local = plainObject(readScoped("radar-profile-local", {}, plainObject));
  const localExtended = plainObject(readScoped("radar-profile-extended", {}, plainObject));
  const extendedProfile = window.RADAR_PROFILE_MODEL
    ? window.RADAR_PROFILE_MODEL.sanitizeProfile({ ...local, ...localExtended })
    : { ...local, ...localExtended };
  profile = user
    ? { ...extendedProfile, age: local.age ?? extendedProfile.age, nationality: local.nationality || extendedProfile.nationality }
    : { ...extendedProfile };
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
        profile = { ...profile, ...data, age: serverAge ?? local.age ?? profile.age ?? null,
                    nationality: serverNationality || local.nationality || profile.nationality || "" };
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
        if (!options.readOnly && Object.keys(patch).length) {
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
  }
  resolveCatalogProfile();
  if (PAGE === "scholarships" && !catalogProfilePending) renderCards();
  if (PAGE === "home") { homeRadarProfileLoaded = true; renderHomeRadar(); }
}
async function handleProfileSubmit(event) {
  event.preventDefault();
  const numberOrNull = (id) => $(id).value === "" ? null : Number($(id).value);
  const nextProfile = {
    target_level: $("profileLevel").value || null,
    specialization: $("profileField").value.trim(),
    grade_pct: numberOrNull("profileGrade"),
    english_level: $("profileEnglish").value || null,
    graduation_year: numberOrNull("profileGraduation"),
    age: numberOrNull("profileAge"),
    nationality: $("profileNationality").value.trim(),
  };
  const msg = $("profileMsg");
  const numericChecks = [
    ["profileGrade", nextProfile.grade_pct, (v) => Number.isFinite(v) && v >= 0 && v <= 100,
      "أدخل معدلًا أو نسبة بين 0 و100، أو اتركه فارغًا."],
    ["profileGraduation", nextProfile.graduation_year, (v) => Number.isInteger(v) && v >= 2024 && v <= 2035,
      "أدخل سنة تخرج صحيحة بين 2024 و2035، أو اتركها فارغة."],
    ["profileAge", nextProfile.age, (v) => Number.isInteger(v) && v >= 18 && v <= 100,
      "حسابات Alpha للبالغين: أدخل عمرًا صحيحًا من 18 إلى 100، أو اتركه فارغًا."],
  ];
  for (const [id, value, valid, message] of numericChecks) {
    const input = $(id);
    const bad = value !== null && !valid(value);
    if (input) { if (bad) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid"); }
    if (bad) { msg.textContent = message; input?.focus(); return; }
  }
  profile = nextProfile;
  profile.nationality = profile.nationality.slice(0, 80);
  writeLocal(scopedKey("radar-profile-local"), { age: profile.age, nationality: profile.nationality });
  const submitButton = event.submitter || $("profileForm")?.querySelector("button[type=submit]");
  let profileSaveOk = false;
  if (submitButton) submitButton.disabled = true;
  try {
  if (!user || !sb) {
    writeLocal(scopedKey("radar-profile-local"), profile);
    profileSaveOk = true;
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
      profileSaveOk = true;
      msg.textContent = "حُفظ ملفك في حسابك، بما فيه العمر والجنسية.";
    } else {
      // Server-column fallback: save the older profile fields
      // and label age/nationality as device-only instead of claiming sync.
      const fallback = await sb.from("profiles").upsert(baseProfile, { onConflict: "user_id" }).select("user_id");
      profileAgeNationalityStorage = "device";
      profileSaveOk = !(fallback.error || fallback.data?.length !== 1);
      msg.textContent = fallback.error || fallback.data?.length !== 1
        ? "حُفظ العمر والجنسية على الجهاز، لكن تعذر حفظ ملف الحساب الآن."
        : "حُفظت بيانات الملف الأساسية. تعذر تأكيد حفظ العمر والجنسية في الحساب الآن، فبقيا على هذا الجهاز مؤقتًا.";
      console.debug("age/nationality server sync unavailable", error?.message || "no row returned");
    }
  }
  } catch (error) {
    console.error(error);
    msg.textContent = "تعذر حفظ ملف الحساب الآن. حُفظ العمر والجنسية على هذا الجهاز، وحاول مرة أخرى.";
  } finally {
    if (submitButton?.isConnected) submitButton.disabled = false;
  }
  lastProfileRenderKey = JSON.stringify(profile);
  syncProfileFitCta(profileSaveOk && profileReadiness().sufficient);
  if (PAGE === "scholarships") renderCards();
  if (PAGE === "home") { homeRadarCompletedScanKey = ""; renderHomeRadar(); }
}

/* ---------- Auth UI ---------- */
function renderAuth() {
  // Shell owns the compact account menu (full email/copy/logout inside);
  // app auth state only feeds it, never paints a raw clipped email chip.
  if (typeof window.renderRadarAccountMenu === "function") window.renderRadarAccountMenu(user);
  $("waitlistAuthNote")?.classList.toggle("hidden", Boolean(user));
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
    heroCta.textContent = "خصص ملفك الدراسي";
    heroCta.href = "profile.html";
  }
  if (user) { hideCheckEmail(); renderGuestMigrationPrompt(); }
  else if (PAGE === "pipeline" || PAGE === "calendar") {
    loadPipeline();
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
    resolveCatalogProfile();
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
  if (mode === "signup" && !$("consentAccept")?.checked) {
    setAuthMessage("علّم على خانة الموافقة على الشروط وسياسة الخصوصية أولًا لإنشاء الحساب.");
    $("consentAccept")?.focus();
    return;
  }
  setAuthBusy(true);
  setAuthMessage(mode === "signup" ? "جارٍ إنشاء الحساب…" : "جارٍ تسجيل الدخول…");
  try {
    if (mode === "signup") {
      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: redirectUrl(), data: {
          invite_code: ($('inviteCode')?.value || '').trim().toUpperCase(),
          consent_policy_version: CONSENT_POLICY_VERSION,
          consent_terms_privacy: true,
          consent_cross_border_transfer: true,
        } },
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
      setAuthMessage(mode === "signup" ? "تعذر إنشاء الحساب. تأكد من كود الدعوة ومن تعليم خانة الموافقة على الشروط وسياسة الخصوصية، فالنسخة التجريبية بالدعوات فقط وكل كود يستخدم مرة واحدة." : "تعذر تسجيل الدخول الآن. حاول مرة أخرى بعد قليل.");
    } else if (message.includes("consent")) {
      setAuthMessage("تعذر إنشاء الحساب دون موافقة مسجلة على الشروط وسياسة الخصوصية الحالية. علّم على خانة الموافقة وحاول مرة أخرى.");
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
  } catch (error) {
    console.error(error);
    accountToolsMessage("تعذر تغيير كلمة السر الآن. تحقق من اتصالك وحاول مرة أخرى.");
  } finally { if (button?.isConnected) button.disabled = false; }
}
async function handleLogoutAll() {
  if (!sb || !user) return;
  const button = $("logoutAll"); if (button) button.disabled = true;
  try {
    const { error } = await sb.auth.signOut({ scope: "global" });
    accountToolsMessage(error ? "تعذر تسجيل الخروج من كل الجلسات الآن." : "تم تسجيل الخروج من كل الجلسات.");
    if (error) console.error(error);
  } catch (error) {
    console.error(error);
    accountToolsMessage("تعذر تسجيل الخروج من كل الجلسات الآن. تحقق من اتصالك وحاول مرة أخرى.");
  } finally { if (button?.isConnected) button.disabled = false; }
}
async function settleExportQuery(query) {
  try { return await query; }
  catch (error) { return { data: null, error }; }
}
async function handleExportData() {
  if (!sb || !user) return;
  const button = $("exportData");
  if (button?.disabled) return;
  if (button) button.disabled = true;
  accountToolsMessage("جارٍ تجهيز نسخة بياناتك…");
  try {
    /* Explicit column lists only: profiles/scholarship_notes/compare_selection
       have column-level SELECT grants, so select("*") on profiles also asks
       for ungranted legacy columns (date_of_birth, graduation_month) and
       PostgREST returns 42501 permission denied for the whole core query. */
    const [profileRes, pipelineRes, reportsRes, checklistRes, notesRes, compareRes, consentRes] = await Promise.all([
      settleExportQuery(sb.from("profiles").select("user_id,grade_pct,english_level,graduation_year,specialization,target_level,updated_at,age_years,age_recorded_on,nationality,last_active_at").eq("user_id", user.id)),
      settleExportQuery(sb.from("pipeline").select("user_id,cycle_id,stage,next_step,next_due,outcome,decision_due,outcome_note,updated_at").eq("user_id", user.id)),
      settleExportQuery(sb.from("reports").select("id,user_id,scholarship_id,message,status,created_at,source_url,closed_at,updated_at").eq("user_id", user.id)),
      settleExportQuery(sb.from("checklist").select("*").eq("user_id", user.id)),
      settleExportQuery(sb.from("scholarship_notes").select("user_id,scholarship_id,note,updated_at").eq("user_id", user.id)),
      settleExportQuery(sb.from("compare_selection").select("user_id,scholarship_id,position,updated_at").eq("user_id", user.id)),
      settleExportQuery(sb.from("consent_events").select("id,purpose,policy_version,action,created_at").eq("user_id", user.id).order("created_at", { ascending: true })),
    ]);
    const failedEntry = [["profiles", profileRes], ["pipeline", pipelineRes], ["reports", reportsRes]]
      .find(([, r]) => r.error);
    if (failedEntry) {
      const [section, failed] = failedEntry;
      console.error("export core query failed", section, failed.error?.code || "", failed.error?.message || "");
      throw Object.assign(new Error(`export:${section}`), { exportSection: section, cause: failed.error });
    }
    const serverProfile = Array.isArray(profileRes.data) ? (profileRes.data[0] || {}) : {};
    const localProfile = plainObject(readScoped("radar-profile-local", {}, plainObject));
    const ageNationality = {
      age_years: serverProfile.age_years ?? localProfile.age ?? null,
      age_recorded_on: serverProfile.age_recorded_on ?? null,
      nationality: serverProfile.nationality ?? localProfile.nationality ?? "",
      storage: ("age_years" in serverProfile || "nationality" in serverProfile)
        ? "server_profile" : "device_only_fallback",
    };
    const unavailable = [
      ...(checklistRes.error ? ["checklist"] : []),
      ...(notesRes.error ? ["scholarship_notes"] : []),
      ...(compareRes.error ? ["compare_selection"] : []),
      ...(consentRes.error ? ["consent_events"] : []),
    ];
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
        consent_events: consentRes.error ? [] : (consentRes.data || []),
        unavailable,
      },
      device_only: {
        profile_local: readScoped("radar-profile-local", {}, plainObject),
        profile_extended: readScoped("radar-profile-extended", {}, plainObject),
        compare_ids: [...compareIds],
        document_checks: documentChecks,
        notes: readScoped("radar-notes", {}, plainObject),
        document_passport: documentPassport,
        onboarding_dismissed: readScoped("radar-onboarding-dismissed", false, v=>v===true),
        guest_pipeline: readGuestPipeline(),
        guest_pipeline_warning: guestNoticeText(),
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "scholarship-radar-my-data.json";
    document.body.append(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    accountToolsMessage(unavailable.length
      ? "نزّلت نسخة بياناتك JSON، وبعض الأقسام الاختيارية غير متاحة الآن ومذكورة داخل الملف."
      : "نزّلت نسخة بياناتك JSON.");
  } catch (error) {
    console.error(error);
    accountToolsMessage(error?.exportSection
      ? `تعذر تصدير البيانات الآن (قسم ${error.exportSection}).`
      : "تعذر تصدير البيانات الآن.");
  } finally {
    if (button?.isConnected) button.disabled = false;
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
  let error;
  try { ({ error } = await sb.rpc("delete_my_account")); }
  catch (e) { error = e; }
  if (error) {
    if (deleteButton?.isConnected) deleteButton.disabled = false;
    console.error(error);
    accountToolsMessage("تعذر تنفيذ حذف الحساب الآن، ولم يُحذف حسابك. حاول مرة أخرى أو تواصل مع إدارة النسخة التجريبية.");
    return;
  }
  try {
    for (const base of ["radar-profile-local", "radar-profile-extended", "radar-compare", "radar-document-checks", "radar-notes", "radar-document-passport", "radar-onboarding-dismissed", "radar-activity-touch"]) {
      localStorage.removeItem(scopedKey(base));
    }
    localStorage.removeItem(GUEST_PIPELINE_KEY);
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
  if (catalogViewExplicit) params.set("view", catalogViewExplicit);
  for(const [k,v] of Object.entries(advancedFilters)) if(v) params.set(k,v);
  const sort = $("sortSelect")?.value;
  if (catalogSortExplicit && sort && sort !== "deadline") params.set("sort", sort);
  const query = params.toString();
  history.replaceState(null, "", window.location.pathname + (query ? `?${query}` : ""));
}
function applyCatalogUrl() {
  if (PAGE !== "scholarships") return;
  const params = new URLSearchParams(window.location.search);
  const q = params.get("q") || "";
  if ($("searchInput")) $("searchInput").value = q.slice(0, 120);
  const allowedFilters = new Set(["", "__bachelor", "__master", "__phd", "__closing", "__confirmed", "__full"]);
  const requestedView = params.get("view");
  catalogViewExplicit = ["fit", "all"].includes(requestedView) ? requestedView : null;
  const allowedAdvanced={degree:new Set(["","master","phd","bachelor"]),funding:new Set(["","full","tuition_plus","partial"]),status:new Set(["","confirmed","expected","closing","open"]),fit:new Set(["","50","70"])};
  for(const k of Object.keys(advancedFilters)){const v=(params.get(k)||"").slice(0,80);advancedFilters[k]=allowedAdvanced[k]&&!allowedAdvanced[k].has(v)?"":v;}
  const legacyFilter = allowedFilters.has(params.get("filter") || "") ? (params.get("filter") || "") : "";
  if (legacyFilter && !advancedFilters.degree && !advancedFilters.funding && !advancedFilters.status) {
    applyChipFilter(legacyFilter);
  } else {
    syncFilterInputs();
    syncChipState();
  }
  const sort = params.get("sort");
  catalogSortExplicit = ["deadline", "compatibility", "name"].includes(sort);
  if ($("sortSelect") && catalogSortExplicit) $("sortSelect").value = sort;
  syncCatalogViewControls();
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

  for (const button of document.querySelectorAll("[data-catalog-view]")) {
    button.addEventListener("click", () => {
      catalogViewExplicit = button.dataset.catalogView === "fit" ? "fit" : "all";
      syncCatalogViewControls();
      syncCatalogUrl();
      renderCards();
    });
  }
  for (const chip of document.querySelectorAll(".chip[data-filter]")) {
    chip.addEventListener("click", () => {
      applyChipFilter(chip.dataset.filter || "");
      if (PAGE === "home") {
        const params = new URLSearchParams();
        const q = $("searchInput")?.value.trim();
        if (q) params.set("q", q);
        for (const [key, value] of Object.entries(advancedFilters)) if (value) params.set(key, value);
        window.location.href = "scholarships.html" + (params.toString() ? `?${params}` : "");
        return;
      }
      syncCatalogUrl();
      renderCards();
    });
  }

  $("sortSelect")?.addEventListener("change", () => { catalogSortExplicit = true; syncCatalogUrl(); renderCards(); });
  $("openFilters")?.addEventListener("click",()=>{const d=$("advancedFilters");if(d?.showModal)d.showModal();else d?.setAttribute("open","");});
  const filterMap={filterCountry:"country",filterDegree:"degree",filterField:"field",filterFunding:"funding",filterLanguage:"language",filterStatus:"status",filterFit:"fit"};
  let filterDebounce = null;
  for(const [id,key] of Object.entries(filterMap)) $(id)?.addEventListener("input",event=>{advancedFilters[key]=event.target.value;syncChipState();if(event.target.type==="search"){window.clearTimeout(filterDebounce);filterDebounce=window.setTimeout(()=>{syncCatalogUrl();renderCards();},180);}else{syncCatalogUrl();renderCards();}});
  $("advancedFilters")?.addEventListener("keydown",event=>{if(event.key==="Enter"&&event.target.matches("input"))event.preventDefault();});
  $("advancedFilters")?.addEventListener("close",()=>{syncCatalogUrl();renderCards();$("openFilters")?.focus();});
  $("clearFilters")?.addEventListener("click",clearAllFilters);
  $("skipOnboarding")?.addEventListener("click",()=>{writeLocal(scopedKey("radar-onboarding-dismissed"),true);$("onboarding")?.classList.add("hidden");});
  $("profileForm")?.addEventListener("submit", handleProfileSubmit);
  $("clearProfile")?.addEventListener("click", () => {
    try {
      for (const base of ["radar-profile-local", "radar-profile-extended", "radar-compare", "radar-document-checks", "radar-notes", "radar-document-passport", "radar-onboarding-dismissed", "radar-activity-touch"]) {
        localStorage.removeItem(scopedKey(base));
        localStorage.removeItem(base); // legacy unscoped, shared-device safety
      }
      localStorage.removeItem(GUEST_PIPELINE_KEY);
      compareIds = new Set();
      documentChecks = {};
      documentPassport = {};
      if (!user) { pipelineByCycle = new Map(); lastPipeline = { data: [], byCycle: new Map() }; }
    } catch {
      if ($("profileMsg")) $("profileMsg").textContent = "تعذر مسح بيانات الجهاز من هذا المتصفح.";
      return;
    }
    profile = {};
    fillProfileForm(); syncProfileFitCta(false); if (PAGE === "scholarships") renderCards(); if (PAGE === "home") renderHomeRadar();
    if (["pipeline", "calendar"].includes(PAGE)) loadPipeline();
    updateSavedButtons();
    if ($("profileMsg")) $("profileMsg").textContent = "مُسحت بيانات الجهاز، بما فيها الملف الموسع وقائمة الزائر. بيانات الحساب المحفوظة على الخادم لم تُحذف.";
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
        const note = event.target.closest(".scholarship")?.querySelector(".compare-msg");
        if (note) {
          note.classList.remove("hidden");
          requestAnimationFrame(() => { note.textContent = "يمكن مقارنة 3 منح كحد أقصى. شيل منحة من المقارنة الأول لو عايز تضيف دي."; });
        }
        return;
      }
      for (const note of document.querySelectorAll(".compare-msg")) { note.textContent = ""; note.classList.add("hidden"); }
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
    try {
      const { error } = await sb.from("reports").insert({
        user_id: user.id,
        scholarship_id: scholarshipId,
        message,
        status: "new",
      });
      if (error) throw error;
      form.reset(); msg.textContent = "وصل بلاغك، شكرًا. سنراجعه مقابل المصدر الرسمي.";
    } catch (error) {
      console.error(error);
      msg.textContent = "تعذر إرسال البلاغ الآن. تحقق من اتصالك وحاول مرة أخرى.";
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  });
  $("pipelineCards")?.addEventListener("change", (event) => {
    if (event.target.matches("[data-document-check]")) {
      setDocDone(event.target.dataset.documentCheck, event.target.checked);
    }
  });
  $("pipelineCards")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-pipeline-cycle]");
    if (!form) return;
    event.preventDefault();
    const msg = form.querySelector(".msg");
    const cycleId = form.dataset.pipelineCycle;
    if (!user) {
      const entries = readGuestPipeline();
      const index = entries.findIndex((entry) => entry.cycle_id === Number(cycleId));
      if (index < 0) { if (msg) msg.textContent = "لم نجد هذه المنحة في قائمة الجهاز."; return; }
      entries[index] = { ...entries[index],
        stage: PIPELINE_STAGES.has(form.elements.stage.value) ? form.elements.stage.value : "interested",
        next_step: form.elements.next_step.value.trim().slice(0, 300),
        updated_at: new Date().toISOString() };
      if (!writeGuestPipeline(entries)) { if (msg) msg.textContent = "تعذر الحفظ على هذا الجهاز."; return; }
      loadPipeline();
      const newMsg = document.querySelector(`[data-pipeline-cycle="${cycleId}"] .msg`) || $("pipelineMsg");
      if (newMsg) newMsg.textContent = "حُفظت المرحلة والخطوة التالية على هذا الجهاز.";
      return;
    }
    if (!sb) return;
    const buttons = [...form.querySelectorAll("button")];
    buttons.forEach((b) => { b.disabled = true; });
    try {
      const { data: savedStage, error } = await sb.from("pipeline").update({
        stage: form.elements.stage.value,
        next_step: form.elements.next_step.value.trim(),
      }).eq("user_id", user.id).eq("cycle_id", Number(cycleId)).select("cycle_id");
      if (error || savedStage?.length !== 1) throw error || new Error("pipeline update unconfirmed");
      await loadPipeline();
      const newMsg = document.querySelector(`[data-pipeline-cycle="${cycleId}"] .msg`) || $("pipelineMsg");
      if (newMsg) newMsg.textContent = "حُفظت المرحلة والخطوة التالية.";
    } catch (error) {
      console.error(error);
      if (msg?.isConnected) msg.textContent = "تعذر حفظ المرحلة. تحقق من اتصالك وحاول مرة أخرى.";
      buttons.forEach((b) => { if (b.isConnected) b.disabled = false; });
    }
  });
  $("pipelineCards")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-remove-pipeline]");
    if (!button) return;
    if (!user) {
      const cycleId = Number(button.dataset.removePipeline);
      const next = readGuestPipeline().filter((entry) => entry.cycle_id !== cycleId);
      if (!writeGuestPipeline(next)) {
        if ($("pipelineMsg")) $("pipelineMsg").textContent = "تعذر إلغاء المتابعة من هذا الجهاز.";
        return;
      }
      loadPipeline();
      if ($("pipelineMsg")) $("pipelineMsg").textContent = "أُلغيت المتابعة وحُذفت المنحة من قائمة هذا الجهاز.";
      return;
    }
    if (!sb) return;
    const buttons = [...(button.closest("form")?.querySelectorAll("button") || [button])];
    buttons.forEach((b) => { b.disabled = true; });
    try {
      const { data: removed, error } = await sb.from("pipeline").delete().eq("user_id", user.id).eq("cycle_id", Number(button.dataset.removePipeline)).select("cycle_id");
      if (error || removed?.length !== 1) throw error || new Error("pipeline delete unconfirmed");
      await loadPipeline();
      if ($("pipelineMsg")) $("pipelineMsg").textContent = "أُلغيت المتابعة.";
    } catch (error) {
      console.error(error);
      buttons.forEach((b) => { if (b.isConnected) b.disabled = false; });
      if ($("pipelineMsg")) $("pipelineMsg").textContent = "تعذر إلغاء المتابعة الآن. تحقق من اتصالك وحاول مرة أخرى.";
    }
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

}

function showReturnNotice() {
  if (PAGE !== "account") return;
  const params = new URLSearchParams(window.location.search);
  const reason = params.get("reason");
  const notice = $("returnNotice");
  if (!notice || !reason) return;
  const dest = safeReturnPath(params.get("return"));
  const destLabels = { "index.html": "الرئيسية", "scholarships.html": "المنح", "pipeline.html": "قائمتي", "overview.html": "رؤية عامة", "calendar.html": "التقويم", "compare.html": "المقارنة", "account.html": "حسابي", "profile.html": "ملفي", "about.html": "من نحن" };
  const destLabel = destLabels[dest.split(/[?#]/)[0]] || "المنح";
  const messages = {
    follow: `سجّل الدخول أولًا لتتابع المنحة، ثم ارجع إلى ${destLabel} وأكمل من حيث وقفت.`,
    report: `سجّل الدخول أولًا لإرسال البلاغ، ثم ارجع إلى ${destLabel} وأكمل من حيث وقفت.`,
  };
  if (!messages[reason]) return;
  notice.replaceChildren(document.createTextNode(messages[reason] + " "));
  const back = el("a", "", `العودة إلى ${destLabel}`);
  back.href = dest;
  notice.append(back);
  notice.classList.remove("hidden");
}
function init() {
  loadLocalState();
  catalogProfilePending = PAGE === "scholarships";
  applyCatalogUrl();
  wireEvents();
  showReturnNotice();
  fillProfileForm();
  renderAuth();
  if (PAGE === "home") renderHomeRadar();
  if (PAGE === "scholarships") renderCompare();
  const needsCatalog = ["home","scholarships", "pipeline", "calendar"].includes(PAGE);
  if (needsCatalog) loadScholarships();
  if (!sb) {
    setAuthMessage("الإعدادات غير مكتملة بعد.");
    if (PAGE === "pipeline" || PAGE === "calendar") loadPipeline();
    return;
  }
  window.setTimeout(resolveCatalogProfile, 3500);
  window.setTimeout(() => {
    if (PAGE === "home" && !homeRadarAuthResolved) {
      homeRadarAuthResolved = true;
      homeRadarProfileLoaded = !user;
      renderHomeRadar();
    }
  }, 3500);
  // Single source of truth for auth state (fires INITIAL_SESSION on load).
  sb.auth.onAuthStateChange((event, session) => {
    const previousUserId = user?.id || null;
    user = session?.user || null;
    const nextScope = user?.id || "guest";
    const scopeChanged = nextScope !== localScope;
    if (scopeChanged) {
      localScope = nextScope;
      if (PAGE === "scholarships") catalogProfilePending = true;
      homeRadarProfileLoaded = !user;
      homeRadarCompletedScanKey = "";
      homeRadarSelectedCountry = "";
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
    homeRadarAuthResolved = true;
    if (!user) homeRadarProfileLoaded = true;
    if (PAGE === "home") renderHomeRadar();
    window.setTimeout(() => {
      if (["account", "profile", "scholarships"].includes(PAGE)) loadProfile();
      if (PAGE === "home") { loadProfile({ readOnly: true }); loadHomePipelineState(); }
      if (user && ["scholarships", "pipeline", "calendar", "account", "profile"].includes(PAGE)) { syncProtectedUserState(); touchMyActivity(); }
      if (["scholarships", "pipeline", "calendar"].includes(PAGE)) {
        // Pipeline rendering needs the catalog; loadScholarships triggers it
        // once data arrives, so auth does not fetch it twice on first open.
        if (scholarshipsLoaded) loadPipeline();
        else if (!user) clearPipeline();
      }
      if (user) renderGuestMigrationPrompt();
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
  const consentWrap=document.getElementById("consentWrap"), consentBox=document.getElementById("consentAccept");
  if(!tabLogin||!tabSignup||!submit) return;
  function setMode(mode){
    const signup=mode==="signup";
    const changed=submit.dataset.mode!==mode;
    tabLogin.classList.toggle("is-active",!signup);
    tabSignup.classList.toggle("is-active",signup);
    tabLogin.setAttribute("aria-pressed", String(!signup));
    tabSignup.setAttribute("aria-pressed", String(signup));
    submit.dataset.mode=mode;
    submit.textContent=signup?"إنشاء الحساب":"تسجيل الدخول";
    if(invite) invite.classList.toggle("hidden",!signup);
    if(consentWrap) consentWrap.classList.toggle("hidden",!signup);
    if(consentBox) consentBox.required=signup;
    const pw=document.getElementById("password");
    if(pw) pw.autocomplete=signup?"new-password":"current-password";
    if(changed) setAuthMessage("");
  }
  tabLogin.addEventListener("click",()=>setMode("login"));
  tabSignup.addEventListener("click",()=>setMode("signup"));
})();

/* Pipeline stage tabs */
document.querySelectorAll("[data-stage-filter]").forEach((tab) => {
  tab.addEventListener("click", () => {
    const stage = tab.dataset.stageFilter;
    document.querySelectorAll("[data-stage-filter]").forEach((item) => {
      const active = item === tab;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-pressed", active ? "true" : "false");
    });
    document.querySelectorAll("#pipelineCards .pipeline-card").forEach((card) => {
      card.hidden = stage !== "all" && card.dataset.stage !== stage;
    });
  });
});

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
    events.push({ at: deadline, kind: "close", s, cycleId: Number(entry.cycle_id), label: `إغلاق التقديم: ${s.name}` });
    for (const tag of [...new Set(documentsByScholarship.get(s.id) || [])]) {
      const req = requirementsByTag.get(tag) || { name: tag, lead_days: 0 };
      const guide = (window.REQUIREMENT_GUIDES || {})[tag];
      const start = new Date(deadline.getTime() - Number(req.lead_days || 0) * 864e5);
      events.push({ at: start, kind: "start", s, cycleId: Number(entry.cycle_id), tag, label: `ابدأ تجهيز ${guide?.name || req.name} — ${s.name}` });
    }
  }
  return events;
}

let calendarView = null; // "month" | "upcoming"; mobile defaults to upcoming
function renderCalendar() {
  const box = $("calendarBox");
  if (!box) return;
  if (calendarLoadError) {
    box.replaceChildren(errorState("تعذر تحميل التقويم", "مواعيدك لم تُمسح؛ تحقق من اتصالك وحاول مرة أخرى.", () => loadPipeline()));
    return;
  }
  if (!lastPipeline?.data?.length) {
    const guestCount = user ? 0 : readGuestPipeline().length;
    box.replaceChildren(emptyState(
      guestCount ? "جارٍ تحميل مواعيد قائمتك" : "لا توجد مواعيد مسجلة بعد",
      guestCount ? `عندك ${guestCount} منحة محفوظة على هذا الجهاز. لو لم تظهر المواعيد، حدّث الصفحة أو راجع اتصالك؛ قائمتك نفسها لم تُمسح.`
        : user ? "ستظهر هنا مواعيد المنح التي تتابعها وبدء تجهيز مستنداتها."
          : "تابع منحة كزائر وستظهر هنا مواعيد إغلاقها وبدء تجهيز مستنداتها، محفوظة على هذا الجهاز فقط بلا حساب.",
      "تصفح المنح", "scholarships.html"));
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
  const monthTitle = el("h3", "calendar-month-title", calendarView === "month" ? `${MONTH_NAMES[month]} ${year}` : "مواعيدك القادمة");
  const toolbarNav = el("div", "calendar-toolbar-nav");
  const prevTop = el("button", "btn btn-ghost calendar-nav-btn", "→ السابق"); prevTop.type = "button"; prevTop.setAttribute("aria-label", "الشهر السابق");
  const todayTop = el("button", "btn btn-ghost calendar-nav-btn", "اليوم"); todayTop.type = "button";
  const nextTop = el("button", "btn btn-ghost calendar-nav-btn", "التالي ←"); nextTop.type = "button"; nextTop.setAttribute("aria-label", "الشهر التالي");
  prevTop.addEventListener("click", () => { calendarView = "month"; calendarCursor = new Date(year, month - 1, 1); calendarSelectedDay = null; renderCalendar(); });
  todayTop.addEventListener("click", () => { const tp = cairoTodayParts(); calendarView = "month"; calendarCursor = new Date(tp.year, tp.month - 1, 1); calendarSelectedDay = tp.day; renderCalendar(); });
  nextTop.addEventListener("click", () => { calendarView = "month"; calendarCursor = new Date(year, month + 1, 1); calendarSelectedDay = null; renderCalendar(); });
  toolbarNav.append(prevTop, todayTop, nextTop);
  head.append(monthTitle, toolbarNav, toggle);
  wrap.append(head);
  const legend = el("div", "calendar-legend");
  legend.append(el("span", "legend-close", "إغلاق التقديم"), el("span", "legend-start", "بدء تجهيز مستند"), el("span", "muted", "اضغط أي موعد لفتح صفحة المنحة."));
  wrap.append(legend);
  if (!user) wrap.append(el("p", "guest-calendar-note", guestNoticeText()));
  const icsRow = el("div", "row pipeline-tools");
  const icsBtn = el("button", "btn btn-gold", "تنزيل كل مواعيدي (.ics)"); icsBtn.type = "button";
  const icsMsg = el("p", "msg"); icsMsg.setAttribute("role", "status"); icsMsg.setAttribute("aria-live", "polite");
  icsBtn.addEventListener("click", () => {
    icsMsg.textContent = downloadPipelineIcs() ? "تم تجهيز ملف المواعيد (.ics) وتنزيله؛ افتحه لإضافته إلى تقويمك." : "لا توجد مواعيد معلنة لتصديرها الآن.";
  });
  icsRow.append(icsBtn, icsMsg);
  wrap.append(icsRow);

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
        a.href = detailHref(ev.s.id);
        const daysAway = Math.ceil((ev.at - Date.now()) / 864e5);
        a.classList.toggle("is-near", daysAway >= 0 && daysAway <= 14);
        a.append(el("span", "upcoming-date", dateFmt(ev.at)),
          el("span", "upcoming-label", ev.label),
          el("span", "upcoming-kind", `${ev.kind === "close" ? "إغلاق" : "بدء تجهيز"}${daysAway >= 0 && daysAway <= 14 ? " · قريب" : ""}`));
        list.append(a);
      }
      wrap.append(list);
    }
    box.replaceChildren(wrap);
    return;
  }

  const nav = el("div", "calendar-nav");
  const prev = el("button", "btn btn-ghost", "→ الشهر السابق"); prev.type = "button"; prev.setAttribute("aria-label", "الشهر السابق");
  const todayBtn = el("button", "btn btn-ghost", "اليوم"); todayBtn.type = "button";
  const next = el("button", "btn btn-ghost", "الشهر التالي ←"); next.type = "button"; next.setAttribute("aria-label", "الشهر التالي");
  prev.addEventListener("click", () => { calendarCursor = new Date(year, month - 1, 1); calendarSelectedDay = null; renderCalendar(); });
  todayBtn.addEventListener("click", () => { const tp = cairoTodayParts(); calendarCursor = new Date(tp.year, tp.month - 1, 1); calendarSelectedDay = tp.day; renderCalendar(); });
  next.addEventListener("click", () => { calendarCursor = new Date(year, month + 1, 1); calendarSelectedDay = null; renderCalendar(); });
  nav.append(prev, todayBtn, next);

  const cairoPartsOf = (date) => Object.fromEntries(CAIRO_DAY_FMT.formatToParts(date).map((part) => [part.type, Number(part.value)]));
  const eventsByDay = new Map();
  for (const ev of events) {
    const p = cairoPartsOf(ev.at);
    if (p.year !== year || p.month !== month + 1) continue;
    const list = eventsByDay.get(p.day) || [];
    list.push(ev);
    eventsByDay.set(p.day, list);
  }
  const monthEvents = [...eventsByDay.values()].flat();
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
  for (let i = 0; i < firstOffset; i++) { const offset = el("div", "calendar-cell calendar-offset"); offset.setAttribute("aria-hidden", "true"); grid.append(offset); }
  for (let day = 1; day <= daysInMonth; day++) {
    const dayEvents = eventsByDay.get(day) || [];
    const isToday = todayParts.year === year && todayParts.month === month + 1 && todayParts.day === day;
    const dayDate = cairoWallToDate(year, month + 1, day, 23, 59, 59);
    const daysAway = Math.ceil((dayDate - Date.now()) / 864e5);
    const cell = el("div", "calendar-cell" +
      (isToday ? " today" : "") +
      (calendarSelectedDay === day ? " is-selected" : "") +
      (dayEvents.length && daysAway < 0 ? " is-ended" : "") +
      (dayEvents.length && daysAway >= 0 && daysAway <= 14 ? " is-near" : "") +
      (!dayEvents.length ? " is-empty-day" : " has-events"));
    cell.tabIndex = 0;
    cell.setAttribute("role", "button");
    cell.setAttribute("aria-pressed", calendarSelectedDay === day ? "true" : "false");
    cell.setAttribute("aria-label", `${day} ${MONTH_NAMES[month]} ${year}${isToday ? "، اليوم" : ""}${dayEvents.length ? `، ${dayEvents.length} موعد` : "، لا مواعيد"}`);
    const selectDay = () => { calendarSelectedDay = day; renderCalendar(); };
    cell.addEventListener("click", (event) => { if (!event.target.closest("a")) selectDay(); });
    cell.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectDay(); } });
    cell.append(el("span", "calendar-num", String(day)));
    if (isToday) cell.append(el("span", "calendar-state-label", "اليوم"));
    else if (dayEvents.length && daysAway < 0) cell.append(el("span", "calendar-state-label", "انتهى"));
    else if (dayEvents.length && daysAway <= 14) cell.append(el("span", "calendar-state-label", "قريب"));
    for (const ev of dayEvents) {
      const a = el("a", "calendar-event " + ev.kind, `${ev.kind === "close" ? "إغلاق: " : "تجهيز: "}${ev.label}`);
      a.href = detailHref(ev.s.id);
      a.title = ev.label;
      cell.append(a);
    }
    if (!dayEvents.length) cell.append(el("span", "calendar-empty-label", "لا مواعيد"));
    grid.append(cell);
  }
  wrap.append(grid);
  if (calendarSelectedDay) {
    const selectedEvents = eventsByDay.get(calendarSelectedDay) || [];
    const panel = el("section", "calendar-selected-day");
    panel.setAttribute("aria-live", "polite");
    panel.append(el("h4", "", `${calendarSelectedDay} ${MONTH_NAMES[month]} ${year}`));
    if (!selectedEvents.length) panel.append(el("p", "", "يوم هادئ: لا مواعيد إغلاق أو بدء تجهيز في هذا اليوم."));
    for (const ev of selectedEvents) {
      const link = el("a", "calendar-selected-event", `${ev.kind === "close" ? "إغلاق التقديم" : "بدء تجهيز"} — ${ev.label}`);
      link.href = detailHref(ev.s.id);
      panel.append(link);
    }
    wrap.append(panel);
  }
  box.replaceChildren(wrap);
}
