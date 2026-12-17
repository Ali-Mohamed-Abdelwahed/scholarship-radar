"use strict";

/* Scholarship Radar frontend.
   Security notes (Claude P0 pass):
   - All DB/user data is rendered via textContent / DOM nodes, never innerHTML.
   - External URLs are allow-listed to http/https and opened with rel="noopener noreferrer".
   - Auth UI state is driven solely by sb.auth.onAuthStateChange. */

const cfg = window.RADAR_CONFIG || {};
const configured = Boolean(
  cfg.supabaseUrl &&
  cfg.supabaseAnonKey &&
  !String(cfg.supabaseAnonKey).startsWith("REPLACE_") &&
  window.supabase &&
  typeof window.supabase.createClient === "function"
);
const sb = configured ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;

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
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "غير معلن";
  return new Intl.DateTimeFormat("ar-EG", { dateStyle: "medium" }).format(date);
}

function redirectUrl() {
  return new URL("index.html", window.location.href).href;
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
  let raw = null;
  try { raw = localStorage.getItem(scopedKey(base)); } catch { /* private mode */ }
  if (raw === null && localScope !== "guest") {
    try {
      const legacy = localStorage.getItem(base);
      if (legacy !== null) {
        raw = legacy;
        localStorage.setItem(scopedKey(base), legacy);
        localStorage.removeItem(base);
      }
    } catch { /* private mode */ }
  }
  if (raw === null && localScope === "guest") {
    try { raw = localStorage.getItem(base); } catch { /* private mode */ }
  }
  let value = fallback;
  if (raw !== null) { try { value = JSON.parse(raw) ?? fallback; } catch { value = fallback; } }
  return validate ? validate(value) : value;
}
function loadLocalState() {
  profile = plainObject(readScoped("radar-profile-local", {}, plainObject));
  compareIds = new Set(sanitizeCompareIds(readScoped("radar-compare", [], sanitizeCompareIds)));
  documentChecks = plainObject(readScoped("radar-document-checks", {}, plainObject));
  migrateDocumentChecks();
  writeLocal(scopedKey("radar-compare"), [...compareIds]);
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
  for (const box of document.querySelectorAll("[data-document-check]")) {
    if (box.dataset.documentCheck === tag) box.checked = done;
  }
}
function normalized(value) {
  return String(value || "").toLowerCase().replace(/[إأآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").trim();
}
function deadlineOf(cycle) {
  const value = cycle?.closes_at_effective || cycle?.closes_on;
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}
function countdownText(cycle) {
  const deadline = deadlineOf(cycle);
  if (!deadline) return "الموعد غير معلن";
  const ms = deadline.getTime() - Date.now();
  if (ms < 0) return "انتهى موعد هذه الدورة";
  const days = Math.floor(ms / 864e5);
  const hours = Math.floor((ms % 864e5) / 36e5);
  if (days > 0) return `متبقٍ ${days} يوم و${hours} ساعة`;
  return `متبقٍ ${hours} ساعة فقط`;
}
function compatibility(s, cycle) {
  const reasons = [];
  let score = 0;
  const level = normalized(s.level);
  const target = profile.target_level;
  if (!target) reasons.push("حدد المستوى المستهدف في ملفك لحساب أدق.");
  else if ((target === "master" && /master|ماجستير/.test(level)) || (target === "phd" && /phd|doctor|دكتوراه/.test(level))) {
    score += 30; reasons.push("المستوى يطابق هدفك (+30).");
  } else reasons.push("المستوى المعلن لا يطابق هدفك بوضوح (+0).");

  const field = normalized(profile.specialization);
  const fields = normalized(`${s.fields || ""} ${s.name || ""}`);
  if (!field) reasons.push("أضف تخصصك لقياس ملاءمة المجال.");
  else if (fields.includes(field) || field.split(/\s+/).some((word) => word.length > 3 && fields.includes(word))) {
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

  const completed = ["target_level", "specialization", "grade_pct", "english_level", "graduation_year", "age", "nationality"]
    .filter((key) => profile[key] !== undefined && profile[key] !== null && profile[key] !== "").length;
  reasons.push(`اكتمال ملفك ${completed}/7؛ لا يضيف نقاطًا للتوافق، لكنه يجعل التقدير أدق.`);
  reasons.push("شروط مثل المعدل واللغة والعمر لا تُحسب رقميًا هنا لعدم نشر حدودها المنظمة؛ راجع شروط الأهلية والمصدر الرسمي.");
  return { score: Math.min(100, Math.round(score / 90 * 100)), reasons, provisional: completed < 7 };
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

function emptyState(title, body) {
  const box = el("div", "empty");
  const mark = el("span", "empty-mark radar-pulse", "◎");
  mark.setAttribute("aria-hidden", "true");
  box.append(mark, el("strong", "", title), document.createTextNode(body));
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
    cards?.replaceChildren(emptyState("البيانات غير مفعّلة بعد", "إعداد الاتصال لم يكتمل في هذه النسخة."));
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
      sb.from("public_scholarships").select("id,slug,name,provider,country,level,fields,funding_type,funding_coverage,covers_tuition,covers_stipend,covers_housing,covers_insurance,covers_travel,official_url").order("name"),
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
    renderCards();
    if (user) loadPipeline(); // refresh names now that catalog is known
  } catch (error) {
    console.error(error);
    if (msg) msg.textContent = "تعذر تحميل المنح الآن.";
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
  const q = normalized($("searchInput")?.value || "");
  const list = allScholarships.filter((s) => {
    const cycle = firstCycle(s);
    if (activeFilter === "__confirmed" && cycle?.status !== "confirmed") return false;
    if (activeFilter === "__closing") {
      const deadline = cycle?.closes_at_effective || cycle?.closes_on;
      if (!deadline) return false;
      const days = (new Date(deadline).getTime() - Date.now()) / 864e5;
      if (!Number.isFinite(days) || days < 0 || days > 90) return false;
    }
    const hay = normalized([s.name, s.provider, s.country, s.level, s.fields, s.funding_type, s.funding_coverage]
      .filter(Boolean).join(" "));
    const level = normalized(s.level);
    if (activeFilter === "__master" && !/master|ماجستير/.test(level)) return false;
    if (activeFilter === "__phd" && !/phd|doctor|دكتوراه/.test(level)) return false;
    if (activeFilter && !activeFilter.startsWith("__") && !hay.includes(normalized(activeFilter))) return false;
    return !q || hay.includes(q);
  });
  const sortMode = $("sortSelect")?.value || "deadline";
  list.sort((a, b) => {
    if (sortMode === "compatibility") return compatibility(b, firstCycle(b)).score - compatibility(a, firstCycle(a)).score;
    if (sortMode === "name") return String(a.name || "").localeCompare(String(b.name || ""), "ar");
    return (deadlineOf(firstCycle(a))?.getTime() || Infinity) - (deadlineOf(firstCycle(b))?.getTime() || Infinity);
  });
  if (!list.length) {
    cards.replaceChildren(
      allScholarships.length
        ? emptyState("لا نتائج مطابقة", "جرّب كلمة أخرى أو ألغِ الفلتر.")
        : emptyState("لا توجد منح منشورة وموثقة بعد", "ننشر المنحة فقط بعد التحقق من مصدرها الرسمي. عد قريبًا.")
    );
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
  const meta = [s.provider, s.country, s.level, s.fields].filter(Boolean).join(" · ");
  if (meta) article.append(el("p", "meta", meta));
  if (s.funding_coverage || s.funding_type) article.append(el("p", "", s.funding_coverage || s.funding_type));

  const coverageLabels = [["الرسوم",s.covers_tuition],["المعيشة",s.covers_stipend],["السكن",s.covers_housing],["التأمين",s.covers_insurance],["السفر",s.covers_travel]]
    .filter(([,v]) => v === "yes" || v === "partial" || v === true)
    .map(([label,v]) => v === "partial" ? `${label} جزئيًا` : label);
  if (coverageLabels.length) {
    const tags = el("div", "tags"); tags.setAttribute("aria-label", "ما تغطيه المنحة");
    for (const label of coverageLabels) tags.append(el("span", "tag", label));
    article.append(tags);
  }

  const match = compatibility(s, cycle);
  const box = el("div", "compatibility");
  const head = el("div", "compatibility-head");
  head.append(el("strong", "", match.provisional ? "توافق مبدئي مع ملفك" : "توافقك مع المنحة"), el("span", "compatibility-score", `${match.score}%`));
  const meter = el("div", "meter"); meter.setAttribute("role", "progressbar"); meter.setAttribute("aria-label", "درجة التوافق المبدئي"); meter.setAttribute("aria-valuemin", "0"); meter.setAttribute("aria-valuemax", "100"); meter.setAttribute("aria-valuenow", String(match.score)); const fill = el("i"); fill.style.width = `${match.score}%`; meter.append(fill);
  const reasons = el("ul", "reason-list");
  for (const reason of match.reasons) reasons.append(el("li", "", reason));
  const reasonBox = el("details", "compat-reasons");
  reasonBox.append(el("summary", "", "لماذا هذه الدرجة؟"), reasons);
  box.append(head, meter, el("small", "", "توافق الشروط لا يمثل احتمالية القبول."), reasonBox);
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
      text.append(el("small", "", `ابدأ قبل الموعد بـ${req.lead_days || 0} يوم${due ? ` · تاريخ مقترح: ${dateFmt(due)}` : ""} · إذا جهزته مرة يُحسب جاهزًا في كل المنح`));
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
    box.replaceChildren(emptyState("لم تختر منحًا للمقارنة بعد", "فعّل «قارن» في بطاقتين أو ثلاث، ثم افتح صفحة المقارنة الكاملة."));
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
    setAuthMessage("سجّل الدخول أولًا لتتابع المنحة.");
    openAccountModal();
    return;
  }
  addingCycleIds.add(cycleId);
  if (button) {
    button.disabled = true;
    button.textContent = "جارٍ الإضافة…";
  }
  try {
    const { error } = await sb.rpc("add_pipeline_entry", { p_cycle_id: cycleId, p_stage: "interested" });
    if (error) throw error;
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "أُضيفت المنحة إلى قائمتك.";
    await loadPipeline();
  } catch (error) {
    console.error(error);
    if ($("pipelineMsg")) $("pipelineMsg").textContent = "تعذر الإضافة. قد تكون وصلت لحد النسخة المجانية أو انتهت الدورة.";
  } finally {
    addingCycleIds.delete(cycleId);
    if (button && button.isConnected) {
      button.disabled = false;
      button.textContent = "تابع هذه المنحة";
    }
  }
}

/* ---------- Pipeline ---------- */
function clearPipeline(message) {
  pipelineByCycle = new Map();
  lastPipeline = null;
  renderCalendar();
  $("pipelineCards")?.replaceChildren();
  $("pipelineCards")?.removeAttribute("aria-busy");
  if ($("pipelineMsg")) $("pipelineMsg").textContent = message || "";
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
      renderCalendar();
      cards?.replaceChildren(
        emptyState("قائمتك فارغة بعد", "اختر منحة من صفحة المنح واضغط «تابع هذه المنحة» لتبدأ مسارك.")
      );
      return;
    }
    pipelineByCycle = new Map(data.map((entry) => [Number(entry.cycle_id), entry]));
    const byCycle = new Map();
    for (const s of allScholarships) for (const cycle of cyclesByScholarship.get(s.id) || []) byCycle.set(Number(cycle.id), { scholarship: s, cycle });
    lastPipeline = { data, byCycle };
    renderCalendar();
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
              el("small", "", `ابدأ قبل الموعد بـ${req.lead_days || 0} يوم${due ? ` · تاريخ مقترح: ${dateFmt(due)}` : ""} · إذا جهزته مرة يُحسب جاهزًا في كل المنح`));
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
    renderCards();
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
async function loadProfile() {
  const requestedUserId = user?.id || null;
  const local = plainObject(readScoped("radar-profile-local", {}, plainObject));
  profile = user ? { age: local.age, nationality: local.nationality } : { ...local };
  if (sb && user) {
    const { data, error } = await sb.from("profiles")
      .select("grade_pct,english_level,graduation_year,specialization,target_level")
      .eq("user_id", requestedUserId).maybeSingle();
    if ((user?.id || null) !== requestedUserId) return;
    if (!error && data) profile = { ...profile, ...data };
    else if (error) console.error(error);
  }
  fillProfileForm();
  renderCards();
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
  writeLocal(scopedKey("radar-profile-local"), { age: profile.age, nationality: profile.nationality });
  const msg = $("profileMsg");
  if (!user || !sb) {
    writeLocal(scopedKey("radar-profile-local"), profile);
    msg.textContent = "حُفظ ملفك على هذا الجهاز. سجّل الدخول لحفظ الحقول المدعومة في حسابك.";
  } else {
    const { data: savedProfile, error } = await sb.from("profiles").upsert({
      user_id: user.id,
      target_level: profile.target_level,
      specialization: profile.specialization,
      grade_pct: profile.grade_pct,
      english_level: profile.english_level,
      graduation_year: profile.graduation_year,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" }).select("user_id");
    msg.textContent = error || savedProfile?.length !== 1 ? "حُفظ العمر والجنسية على الجهاز، لكن تعذر حفظ ملف الحساب الآن." : "حُفظ ملفك في حسابك، والعمر والجنسية على هذا الجهاز فقط.";
    if (error) console.error(error);
  }
  renderCards();
}

/* ---------- Auth UI ---------- */
function renderAuth() {
  if ($("authBox")) $("authBox").textContent = user?.email || "";
  $("authForm")?.classList.toggle("hidden", Boolean(user));
  $("authTabs")?.classList.toggle("hidden", Boolean(user));
  const authCardTitle = $("authCardTitle");
  if (authCardTitle) authCardTitle.textContent = user ? "أنت مسجل الدخول" : "حسابك في رادار المنح";
  $("logout")?.classList.toggle("hidden", !user);
  const heroCta = $("heroAuthCta");
  if (heroCta) {
    heroCta.textContent = user ? "✓ تم تسجيل دخولك — اذهب إلى قائمتي" : "أنشئ حسابك مجانًا";
    heroCta.href = user ? "pipeline.html" : "#account";
  }
  if (user) {
    hideCheckEmail();
    $("resetForm")?.classList.add("hidden");
  } else {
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
  const mode = event.submitter?.dataset.mode || "login";
  const email = $("email").value.trim();
  const password = $("password").value;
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
        setAuthMessage("تحقق من بريدك لإكمال إنشاء الحساب.");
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
      setAuthMessage("كلمة السر لا تستوفي الشروط. استخدم 8 أحرف على الأقل.");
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
    setAuthMessage("أعدنا إرسال رسالة التأكيد. تحقق من بريدك، بما في ذلك الرسائل غير المرغوبة.");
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
    setAuthMessage("إذا كان هذا البريد مسجلًا، فستصلك رسالة لاستعادة كلمة السر. افتح الرابط فيها لتعيين كلمة سر جديدة.");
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
  if (password.length < 8) {
    setAuthMessage("كلمة السر الجديدة يجب أن تكون 8 أحرف على الأقل.");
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
    $("resetForm").classList.add("hidden");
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


/* ---------- Account modal (homepage) ---------- */
let accountReturnFocus = null;
function openAccountModal() {
  const modal = $("accountModal");
  if (!modal) { window.location.href = "index.html#account"; return; }
  if (!modal.classList.contains("hidden")) return;
  accountReturnFocus = document.activeElement;
  modal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  if (window.location.hash !== "#account") history.pushState(null, "", "#account");
  const dialog = $("account");
  const first = dialog?.querySelector("#accountClose") || dialog;
  (first || dialog)?.focus();
}
function closeAccountModal() {
  const modal = $("accountModal");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  document.body.classList.remove("modal-open");
  if (window.location.hash === "#account") history.pushState(null, "", window.location.pathname + window.location.search);
  accountReturnFocus?.focus?.();
}
function wireAccountModal() {
  const modal = $("accountModal");
  if (!modal) return;
  for (const link of document.querySelectorAll('a[href="#account"]')) {
    link.addEventListener("click", (event) => {
      if (link.id === "heroAuthCta" && user) return; // signed-in CTA goes to pipeline.html
      event.preventDefault();
      openAccountModal();
    });
  }
  $("accountClose")?.addEventListener("click", closeAccountModal);
  modal.querySelector("[data-account-close]")?.addEventListener("click", closeAccountModal);
  document.addEventListener("keydown", (event) => {
    if (modal.classList.contains("hidden")) return;
    if (event.key === "Escape") { event.preventDefault(); closeAccountModal(); return; }
    if (event.key !== "Tab") return;
    const focusable = [...modal.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
      .filter((node) => node.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  window.addEventListener("hashchange", () => {
    if (window.location.hash === "#account") openAccountModal();
    else closeAccountModal();
  });
  if (window.location.hash === "#account") openAccountModal();
}

/* ---------- Wiring ---------- */
function wireEvents() {
  $("heroSearch")?.addEventListener("submit", (event) => {
    event.preventDefault();
    renderCards();
    $("scholarships")?.scrollIntoView({ behavior: "smooth" });
  });
  $("searchInput")?.addEventListener("input", renderCards);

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
      renderCards();
      $("scholarships")?.scrollIntoView({ behavior: "smooth" });
    });
  }

  $("sortSelect")?.addEventListener("change", renderCards);
  $("profileForm")?.addEventListener("submit", handleProfileSubmit);
  $("clearProfile")?.addEventListener("click", () => {
    try {
      localStorage.removeItem(scopedKey("radar-profile-local"));
      if (localScope === "guest") localStorage.removeItem("radar-profile-local");
    } catch {
      $("profileMsg").textContent = "تعذر مسح بيانات الجهاز من هذا المتصفح.";
      return;
    }
    profile = {};
    fillProfileForm(); renderCards();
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
      renderCompare();
    }
  });
  $("cards")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-report-scholarship]");
    if (!form) return;
    event.preventDefault();
    const msg = form.querySelector(".msg");
    if (!user || !sb) { setAuthMessage("سجّل الدخول أولًا لإرسال بلاغ."); openAccountModal(); return; }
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
    const { data: savedStage, error } = await sb.from("pipeline").update({
      stage: form.elements.stage.value,
      next_step: form.elements.next_step.value.trim(),
    }).eq("user_id", user.id).eq("cycle_id", Number(form.dataset.pipelineCycle)).select("cycle_id");
    if (error || savedStage?.length !== 1) { console.error(error); msg.textContent = "تعذر حفظ المرحلة. حدّث الصفحة وحاول مرة أخرى."; return; }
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

  // Correct password-manager hint for the action the user is about to take.
  for (const button of $("authForm")?.querySelectorAll("[data-mode]") || []) {
    const hint = () => {
      $("password").autocomplete = button.dataset.mode === "signup" ? "new-password" : "current-password";
    };
    button.addEventListener("pointerdown", hint);
    button.addEventListener("focus", hint);
  }
}

function init() {
  loadLocalState();
  wireEvents();
  wireAccountModal();
  fillProfileForm();
  renderAuth();
  renderCompare();
  loadScholarships();
  if (!sb) {
    setAuthMessage("الإعدادات غير مكتملة بعد.");
    clearPipeline("سجّل الدخول لعرض المنح التي تتابعها.");
    return;
  }
  // Single source of truth for auth state (fires INITIAL_SESSION on load).
  sb.auth.onAuthStateChange((event, session) => {
    user = session?.user || null;
    const nextScope = user?.id || "guest";
    if (nextScope !== localScope) {
      localScope = nextScope;
      loadLocalState();
      fillProfileForm();
      renderCompare();
      renderCards();
    }
    if (event === "PASSWORD_RECOVERY") {
      $("resetForm")?.classList.remove("hidden");
      setAuthMessage("عيّن كلمة سر جديدة لحسابك.");
      openAccountModal();
    } else if (event === "SIGNED_OUT") {
      pendingConfirmationEmail = "";
      hideCheckEmail();
    }
    renderAuth();
    if (event === "PASSWORD_RECOVERY") $("resetForm")?.classList.remove("hidden");
    // Defer data calls out of the auth callback to avoid client deadlocks.
    window.setTimeout(() => { loadProfile(); loadPipeline(); }, 0);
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
    box.replaceChildren(emptyState("سجّل الدخول لترى تقويمك", "بعد تسجيل الدخول ومتابعة منحة، تظهر هنا مواعيد إغلاقها وبدء تجهيز مستنداتها."));
    return;
  }
  if (!lastPipeline?.data?.length) {
    box.replaceChildren(emptyState("تقويمك فارغ بعد", "تابع منحة من صفحة المنح، وستظهر مواعيدها هنا شهرًا بشهر."));
    return;
  }
  if (!calendarView) calendarView = window.matchMedia("(max-width: 700px)").matches ? "upcoming" : "month";
  const events = pipelineEvents().sort((a, b) => a.at - b.at);
  if (!calendarCursor) {
    const now = new Date();
    calendarCursor = new Date(now.getFullYear(), now.getMonth(), 1);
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
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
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

  const monthEvents = events.filter((ev) => ev.at.getFullYear() === year && ev.at.getMonth() === month);
  if (!monthEvents.length) {
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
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
  const today = new Date();
  for (let i = 0; i < firstOffset; i++) grid.append(el("div", "calendar-cell empty"));
  for (let day = 1; day <= daysInMonth; day++) {
    const cell = el("div", "calendar-cell" +
      (today.getFullYear() === year && today.getMonth() === month && today.getDate() === day ? " today" : ""));
    cell.append(el("span", "calendar-num", String(day)));
    for (const ev of monthEvents) {
      if (ev.at.getDate() === day) {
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
