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
let allScholarships = [];
let activeFilter = "";
let scholarshipsLoaded = false;
let loadingScholarships = false;
let loadingPipeline = false;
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
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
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
  return window.location.origin + window.location.pathname;
}

function setAuthMessage(text) {
  $("authMsg").textContent = text || "";
}

function emptyState(title, body) {
  const box = el("div", "empty");
  const mark = el("span", "empty-mark", "◎");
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
    msg.textContent = "ضع مفتاح Supabase العام (anon/publishable) في config.js لتشغيل البيانات.";
    cards.replaceChildren(emptyState("البيانات غير مفعّلة بعد", "إعداد الاتصال لم يكتمل في هذه النسخة."));
    return;
  }
  if (loadingScholarships) return;
  loadingScholarships = true;
  msg.textContent = "جارٍ تحميل المنح…";
  cards.setAttribute("aria-busy", "true");
  if (!scholarshipsLoaded) {
    cards.replaceChildren(emptyState("جارٍ التحميل…", "نقرأ المنح الموثقة من قاعدة البيانات."));
  }
  try {
    const [s, c] = await Promise.all([
      sb.from("public_scholarships").select("*").order("name"),
      sb.from("public_cycles").select("*").order("closes_on"),
    ]);
    if (s.error || c.error) throw s.error || c.error;
    cyclesByScholarship = new Map();
    for (const cycle of c.data || []) {
      const list = cyclesByScholarship.get(cycle.scholarship_id) || [];
      list.push(cycle);
      cyclesByScholarship.set(cycle.scholarship_id, list);
    }
    allScholarships = s.data || [];
    scholarshipsLoaded = true;
    msg.textContent = "";
    renderCards();
    if (user) loadPipeline(); // refresh names now that catalog is known
  } catch (error) {
    console.error(error);
    msg.textContent = "تعذر تحميل المنح الآن.";
    cards.replaceChildren(
      errorState("حدث خطأ في التحميل", "تحقق من اتصالك ثم حاول مرة أخرى.", () => loadScholarships())
    );
  } finally {
    loadingScholarships = false;
    cards.removeAttribute("aria-busy");
  }
}

function firstCycle(scholarship) {
  return (cyclesByScholarship.get(scholarship.id) || [])[0] || null;
}

function renderCards() {
  const cards = $("cards");
  if (!scholarshipsLoaded) return;
  const q = ($("searchInput")?.value || "").trim().toLowerCase();
  const list = allScholarships.filter((s) => {
    const cycle = firstCycle(s);
    if (activeFilter === "__confirmed" && cycle?.status !== "confirmed") return false;
    if (activeFilter === "__closing") {
      const deadline = cycle?.closes_at_effective || cycle?.closes_on;
      if (!deadline) return false;
      const days = (new Date(deadline).getTime() - Date.now()) / 864e5;
      if (!Number.isFinite(days) || days < 0 || days > 90) return false;
    }
    const hay = [s.name, s.provider, s.country, s.level, s.funding_type, s.funding_coverage]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (activeFilter && !activeFilter.startsWith("__") && !hay.includes(activeFilter.toLowerCase())) return false;
    return !q || hay.includes(q);
  });
  if (activeFilter === "__closing") {
    list.sort((a, b) => {
      const da = firstCycle(a);
      const db = firstCycle(b);
      return (
        new Date(da?.closes_at_effective || da?.closes_on || "2999-01-01").getTime() -
        new Date(db?.closes_at_effective || db?.closes_on || "2999-01-01").getTime()
      );
    });
  }
  if (!list.length) {
    cards.replaceChildren(
      allScholarships.length
        ? emptyState("لا نتائج مطابقة", "جرّب كلمة أخرى أو ألغِ الفلتر.")
        : emptyState("لا توجد منح منشورة وموثقة بعد", "ننشر المنحة فقط بعد التحقق من مصدرها الرسمي. عد قريبًا.")
    );
    return;
  }
  cards.replaceChildren(...list.map(renderScholarship));
}

function renderScholarship(s) {
  const cycle = firstCycle(s);
  const article = el("article", "scholarship");
  article.append(el("h3", "", s.name || "منحة"));

  const meta = [s.provider, s.country, s.level].filter(Boolean).join(" · ");
  if (meta) article.append(el("p", "meta", meta));

  const funding = s.funding_coverage || s.funding_type;
  if (funding) article.append(el("p", "", funding));

  const coverageLabels = [
    ["الرسوم", s.covers_tuition],
    ["المعيشة", s.covers_stipend],
    ["السكن", s.covers_housing],
    ["التأمين", s.covers_insurance],
    ["السفر", s.covers_travel],
  ]
    .filter(([, covered]) => covered === true)
    .map(([label]) => label);
  if (coverageLabels.length) {
    const tags = el("div", "tags");
    tags.setAttribute("aria-label", "ما تغطيه المنحة");
    for (const label of coverageLabels) tags.append(el("span", "tag", label));
    article.append(tags);
  }

  const deadline = el("div", "deadline");
  if (cycle) {
    const confirmed = cycle.status === "confirmed";
    deadline.append(
      el("span", "", "آخر موعد للتقديم"),
      el("strong", "", dateFmt(cycle.closes_at_effective || cycle.closes_on)),
      el("span", `status ${confirmed ? "confirmed" : "expected"}`, confirmed ? "موعد مؤكد" : "موعد متوقع")
    );
    article.append(deadline, el("p", "verified", `آخر تحقق من المصدر: ${dateFmt(cycle.last_verified)}`));
  } else {
    deadline.append(el("span", "", "لا توجد دورة تقديم منشورة حاليًا"));
    article.append(deadline);
  }

  const actions = el("div", "card-actions");
  const cycleId = Number(cycle?.id);
  if (cycle && Number.isInteger(cycleId) && cycleId > 0) {
    const add = el("button", "btn btn-gold", addingCycleIds.has(cycleId) ? "جارٍ الإضافة…" : "تابع هذه المنحة");
    add.type = "button";
    add.dataset.add = String(cycleId);
    add.disabled = addingCycleIds.has(cycleId);
    actions.append(add);
  }
  const officialUrl = safeUrl(s.official_url);
  if (officialUrl) {
    const link = el("a", "source-link", "تحقق من المصدر الرسمي ↗");
    link.href = officialUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    actions.append(link);
  }
  if (actions.childNodes.length) article.append(actions);
  return article;
}

async function addPipeline(cycleId, button) {
  if (!Number.isInteger(cycleId) || cycleId <= 0 || addingCycleIds.has(cycleId)) return;
  if (!user) {
    setAuthMessage("سجّل الدخول أولًا لتتابع المنحة.");
    window.location.hash = "authSection";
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
    $("pipelineMsg").textContent = "أُضيفت المنحة إلى قائمتك.";
    await loadPipeline();
  } catch (error) {
    console.error(error);
    $("pipelineMsg").textContent = "تعذر الإضافة. قد تكون وصلت لحد النسخة المجانية أو انتهت الدورة.";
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
  $("pipelineCards").replaceChildren();
  $("pipelineCards").removeAttribute("aria-busy");
  $("pipelineMsg").textContent = message || "";
}

async function loadPipeline() {
  if (!sb || !user) {
    clearPipeline("سجّل الدخول لعرض المنح التي تتابعها.");
    return;
  }
  if (loadingPipeline) return;
  loadingPipeline = true;
  const cards = $("pipelineCards");
  cards.setAttribute("aria-busy", "true");
  $("pipelineMsg").textContent = "جارٍ تحميل قائمتك…";
  try {
    const { data, error } = await sb
      .from("pipeline")
      .select("cycle_id,stage,next_step,next_due,updated_at")
      .order("updated_at", { ascending: false });
    if (error) throw error;
    if (!user) return; // signed out while loading
    $("pipelineMsg").textContent = "";
    if (!data?.length) {
      cards.replaceChildren(
        emptyState("قائمتك فارغة بعد", "اختر منحة من الأعلى واضغط «تابع هذه المنحة» لتبدأ مسارك.")
      );
      return;
    }
    const names = new Map();
    for (const s of allScholarships) {
      for (const cycle of cyclesByScholarship.get(s.id) || []) {
        names.set(Number(cycle.id), s.name || "منحة");
      }
    }
    cards.replaceChildren(
      ...data.map((entry) => {
        const article = el("article", "scholarship");
        article.append(
          el("h3", "", names.get(Number(entry.cycle_id)) || `دورة رقم ${entry.cycle_id}`),
          el("p", "stage", `المرحلة: ${STAGE_LABELS[entry.stage] || entry.stage || "غير محددة"}`)
        );
        if (entry.next_step) {
          const next = el("div", "next-step");
          next.append(el("strong", "", "الخطوة التالية: "), document.createTextNode(String(entry.next_step)));
          if (entry.next_due) {
            next.append(document.createElement("br"), el("span", "verified", `موعدها: ${dateFmt(entry.next_due)}`));
          }
          article.append(next);
        } else if (entry.next_due) {
          article.append(el("p", "verified", `موعد الخطوة التالية: ${dateFmt(entry.next_due)}`));
        }
        return article;
      })
    );
  } catch (error) {
    console.error(error);
    if (!user) return;
    $("pipelineMsg").textContent = "تعذر تحميل قائمتك.";
    cards.replaceChildren(errorState("حدث خطأ في التحميل", "حاول مرة أخرى.", () => loadPipeline()));
  } finally {
    loadingPipeline = false;
    cards.removeAttribute("aria-busy");
  }
}

/* ---------- Auth UI ---------- */
function renderAuth() {
  $("authBox").textContent = user?.email || "";
  $("authForm").classList.toggle("hidden", Boolean(user));
  $("logout").classList.toggle("hidden", !user);
  $("profile").classList.toggle("hidden", !user);
  const heroCta = $("heroAuthCta");
  if (heroCta) {
    heroCta.textContent = user ? "✓ تم تسجيل دخولك" : "أنشئ حسابك مجانًا";
    heroCta.href = user ? "#pipeline" : "#authSection";
  }
  if (user) {
    hideCheckEmail();
    $("resetForm").classList.add("hidden");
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
  $("checkEmail").classList.add("hidden");
}

function startResendCooldown() {
  resendCooldownUntil = Date.now() + RESEND_COOLDOWN_SECONDS * 1000;
  updateResendButton();
  window.clearInterval(resendTimer);
  resendTimer = window.setInterval(updateResendButton, 1000);
}

function updateResendButton() {
  const button = $("resendConfirmation");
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
  for (const button of $("authForm").querySelectorAll("button")) button.disabled = busy;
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
        options: { emailRedirectTo: redirectUrl() },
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
      setAuthMessage("هذا البريد مسجل بالفعل. سجّل الدخول أو استعد كلمة السر.");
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
      options: { emailRedirectTo: redirectUrl() },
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

/* ---------- Wiring ---------- */
function wireEvents() {
  $("heroSearch")?.addEventListener("submit", (event) => {
    event.preventDefault();
    renderCards();
    $("scholarships")?.scrollIntoView({ behavior: "smooth" });
  });
  $("searchInput")?.addEventListener("input", renderCards);

  for (const chip of document.querySelectorAll(".chip")) {
    chip.addEventListener("click", () => {
      for (const other of document.querySelectorAll(".chip")) other.classList.remove("is-active");
      chip.classList.add("is-active");
      activeFilter = chip.dataset.filter || "";
      renderCards();
      $("scholarships")?.scrollIntoView({ behavior: "smooth" });
    });
  }

  $("cards").addEventListener("click", (event) => {
    const button = event.target.closest("[data-add]");
    if (!button || button.disabled) return;
    addPipeline(Number(button.dataset.add), button);
  });

  $("authForm").addEventListener("submit", handleAuthSubmit);
  $("forgotPassword").addEventListener("click", handleForgotPassword);
  $("resendConfirmation").addEventListener("click", handleResendConfirmation);
  $("resetForm").addEventListener("submit", handleResetSubmit);
  $("logout").addEventListener("click", handleLogout);

  // Correct password-manager hint for the action the user is about to take.
  for (const button of $("authForm").querySelectorAll("[data-mode]")) {
    const hint = () => {
      $("password").autocomplete = button.dataset.mode === "signup" ? "new-password" : "current-password";
    };
    button.addEventListener("pointerdown", hint);
    button.addEventListener("focus", hint);
  }
}

function init() {
  wireEvents();
  renderAuth();
  loadScholarships();
  if (!sb) {
    setAuthMessage("الإعدادات غير مكتملة بعد.");
    clearPipeline("سجّل الدخول لعرض المنح التي تتابعها.");
    return;
  }
  // Single source of truth for auth state (fires INITIAL_SESSION on load).
  sb.auth.onAuthStateChange((event, session) => {
    user = session?.user || null;
    if (event === "PASSWORD_RECOVERY") {
      $("resetForm").classList.remove("hidden");
      setAuthMessage("عيّن كلمة سر جديدة لحسابك.");
      window.location.hash = "authSection";
    } else if (event === "SIGNED_OUT") {
      pendingConfirmationEmail = "";
      hideCheckEmail();
    }
    renderAuth();
    if (event === "PASSWORD_RECOVERY") $("resetForm").classList.remove("hidden");
    // Defer data calls out of the auth callback to avoid client deadlocks.
    window.setTimeout(() => loadPipeline(), 0);
  });
}

init();
