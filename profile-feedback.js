"use strict";
(function () {
  const $ = (id) => document.getElementById(id);
  const page = document.body?.dataset.page || "";
  const sb = typeof window.getRadarSupabaseClient === "function" ? window.getRadarSupabaseClient() : null;
  // Flip only after SQL + Edge + privacy text are approved and deployed.
  const FEEDBACK_ENABLED = false;

  function readJson(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
    } catch { return fallback; }
  }
  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  }
  function removeKey(key) {
    try { localStorage.removeItem(key); return true; } catch { return false; }
  }
  async function copyText(text, messageEl, successText) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement("textarea");
        area.value = text; area.setAttribute("readonly", ""); area.style.position = "fixed"; area.style.opacity = "0";
        document.body.append(area); area.select(); document.execCommand("copy"); area.remove();
      }
      if (messageEl) messageEl.textContent = successText;
      window.RadarUI?.toast(successText, "success");
      return true;
    } catch {
      if (messageEl) messageEl.textContent = "تعذر النسخ التلقائي. حدّد النص وانسخه يدويًا.";
      window.RadarUI?.toast("تعذر النسخ التلقائي", "error");
      return false;
    }
  }

  /* ---------------- Extended profile ---------------- */
  if (page === "profile" && window.RADAR_PROFILE_MODEL) {
    const model = window.RADAR_PROFILE_MODEL;
    const form = $("extendedProfileForm");
    const msg = $("extendedProfileMsg");
    let user = null;
    let scope = "guest";
    let loadSeq = 0;
    let profileDirty = false;
    const setDirty = (dirty) => {
      profileDirty = dirty;
      const node = $("profileDirtyState");
      if (node) {
        node.textContent = dirty ? "عندك تغييرات غير محفوظة." : "لا تغييرات غير محفوظة.";
        node.classList.toggle("is-dirty", dirty);
      }
    };
    for (const label of form.querySelectorAll(".document-grid > label")) {
      label.classList.add("document-card");
      const name = label.childNodes[0]?.textContent?.trim() || "مستند";
      const details = document.createElement("details");
      details.className = "document-reason";
      const summary = document.createElement("summary");
      summary.textContent = "ليه بنسأل عن حالته؟";
      const body = document.createElement("p");
      body.textContent = `حالة ${name} بتساعدنا نحسب جاهزية التجهيز والوقت المقترح، من غير رفع المستند نفسه أو الحكم على أهليتك.`;
      details.append(summary, body);
      label.append(details);
    }

    const coreFrom = (p) => ({
      target_level: p.target_level || null,
      specialization: p.specialization || "",
      grade_pct: p.grade_pct ?? null,
      english_level: p.english_level || null,
      graduation_year: p.graduation_year ?? null,
      age: p.age ?? null,
      nationality: p.nationality || "",
    });
    const extendedKey = () => `radar-profile-extended:${scope}`;
    const coreKey = () => `radar-profile-local:${scope}`;

    function setField(name, value) {
      const input = form.elements.namedItem(name);
      if (!input) return;
      input.value = Array.isArray(value) ? value.join("، ") : (value ?? "");
    }
    function fill(profile) {
      const p = model.sanitizeProfile(profile);
      for (const name of [
        "target_level", "current_status", "specialization", "subfields", "interests",
        "nationality", "residence_country", "age", "graduation_year",
        "preferred_countries", "excluded_countries", "funding_preference",
        "preferred_start_year", "preferred_start_term", "study_language_preference",
        "application_budget", "budget_currency", "practical_constraints",
        "grade_value", "grade_scale", "english_level", "language_certificate",
        "language_score", "language_expiry", "other_languages", "work_years",
        "research_years", "publications_count", "projects_summary",
      ]) setField(name, p[name]);
      for (const tag of model.DOCUMENT_TAGS) setField(`doc-${tag}`, p.documents[tag]);
      updateCompleteness(p);
      renderPreview(p);
      setDirty(false);
    }
    function collectRaw() {
      const get = (name) => form.elements.namedItem(name)?.value ?? "";
      const documents = {};
      for (const tag of model.DOCUMENT_TAGS) documents[tag] = get(`doc-${tag}`);
      return {
        target_level: get("target_level") || null,
        current_status: get("current_status"),
        specialization: get("specialization"),
        subfields: get("subfields"),
        interests: get("interests"),
        nationality: get("nationality"),
        residence_country: get("residence_country"),
        age: get("age"),
        graduation_year: get("graduation_year"),
        preferred_countries: get("preferred_countries"),
        excluded_countries: get("excluded_countries"),
        funding_preference: get("funding_preference"),
        preferred_start_year: get("preferred_start_year"),
        preferred_start_term: get("preferred_start_term"),
        study_language_preference: get("study_language_preference"),
        application_budget: get("application_budget"),
        budget_currency: get("budget_currency"),
        practical_constraints: get("practical_constraints"),
        grade_value: get("grade_value"),
        grade_scale: get("grade_scale"),
        english_level: get("english_level") || null,
        language_certificate: get("language_certificate"),
        language_score: get("language_score"),
        language_expiry: get("language_expiry"),
        other_languages: get("other_languages"),
        work_years: get("work_years"),
        research_years: get("research_years"),
        publications_count: get("publications_count"),
        projects_summary: get("projects_summary"),
        documents,
      };
    }
    function updateCompleteness(profile) {
      const result = model.completeness(profile || collectRaw());
      $("profileCompleteness").textContent = `${result.percent}%`;
      $("profileProgressFill").style.width = `${result.percent}%`;
      $("profileProgressMeter").setAttribute("aria-valuenow", String(result.percent));
      $("profileCoreStatus").textContent =
        `الأساسيات اللي بتتزامن حاليًا: ${result.coreCompleted}/7` +
        (result.sufficientForInitialFit ? " — كافية لتوافق أولي." : " — لسه مش كافية لعرض توافق أولي.");
      if ($("profileCoreCount")) $("profileCoreCount").textContent = `${result.coreCompleted}/7`;
      if ($("profileCoreMeter")) $("profileCoreMeter").setAttribute("aria-valuenow", String(result.coreCompleted));
      if ($("profileCoreFill")) $("profileCoreFill").style.width = `${Math.round(result.coreCompleted / 7 * 100)}%`;
      const docs = Object.values((profile || collectRaw()).documents || {});
      const knownDocs = docs.filter((value) => ["ready", "preparing", "not_ready"].includes(value));
      const readinessScore = knownDocs.length
        ? Math.round(knownDocs.reduce((sum, value) => sum + (value === "ready" ? 1 : value === "preparing" ? .5 : 0), 0) / knownDocs.length * 100)
        : null;
      if ($("profileReadinessCount")) $("profileReadinessCount").textContent = readinessScore === null ? "غير مقاسة" : `${readinessScore}%`;
      if ($("profileReadinessFill")) $("profileReadinessFill").style.width = `${readinessScore || 0}%`;
      if ($("profileReadinessMeter")) $("profileReadinessMeter").setAttribute("aria-valuenow", String(readinessScore || 0));
      if ($("profileReadinessStatus")) $("profileReadinessStatus").textContent = readinessScore === null
        ? "حدد حالة مستند واحد على الأقل لقياس الجاهزية؛ «لا أعرف» ليست صفرًا."
        : `محسوبة من ${knownDocs.length} من 12 مستندًا حددت حالتها فقط؛ الباقي مجهول لا صفر.`;
      for (const [name, section] of Object.entries(result.sections)) {
        const node = document.querySelector(`[data-section-count="${name}"]`);
        if (node) node.textContent = `${section.completed}/${section.total}`;
      }
      return result;
    }
    function renderPreview(profile) {
      const box = $("profileModelPreview");
      if (!box) return;
      const result = model.completeness(profile);
      box.replaceChildren();
      const title = document.createElement("h3");
      title.textContent = "إزاي هنقرأ ملفك؟";
      const list = document.createElement("ul");
      const lines = [
        "الأهلية الصريحة: مستوى ومجال وموعد، وأي حد منظم للجنسية أو اللغة أو العمر أو المعدل لو اتنشرت قيمته.",
        "ملاءمة التفضيلات: دولة وتمويل واهتمام علمي ومستوى، محسوبة من البنود المعروفة بس مع نسبة تغطية.",
        "جاهزية المستندات: من حالات المستندات اللي حددتها ووقت التحضير، منفصلة عن الأهلية.",
        result.sufficientForInitialFit
          ? "ملفك الأساسي كافٍ لتوافق أولي، لكنه مش احتمال قبول."
          : "أكمل المستوى والتخصص ومعلومتين أساسيتين على الأقل قبل عرض توافق أولي.",
      ];
      for (const line of lines) {
        const item = document.createElement("li"); item.textContent = line; list.append(item);
      }
      box.append(title, list);
    }
    function storageNote() {
      const note = $("profileStorageNote");
      if (!note) return;
      note.textContent = user
        ? "أنت مسجل الدخول: الحقول السبعة الأساسية تتزامن مع حسابك عند الحفظ. الحقول الموسعة محفوظة على هذا الجهاز بنطاق حسابك فقط لحد اعتماد SQL الملف الموسع، ومش بتظهر لحساب تاني على نفس الجهاز."
        : "أنت زائر: الملف كله محفوظ على هذا الجهاز فقط، بلا حساب أو بريد. تغيير الجهاز أو مسح المتصفح يضيّعه، وعلى جهاز مشترك ممكن غيرك يشوفه. نزّل نسخة JSON لو محتاج تحتفظ به.";
    }
    async function loadProfile() {
      const seq = ++loadSeq;
      const requestedScope = scope;
      const localCore = readJson(coreKey(), {});
      const localExtended = readJson(extendedKey(), {});
      let merged = { ...localExtended, ...localCore };
      // Extended fields win for extended-only data; core local values seed the
      // seven legacy fields until a signed-in server profile is read.
      merged = { ...localCore, ...localExtended };
      if (user && sb) {
        let result = await sb.from("profiles")
          .select("grade_pct,english_level,graduation_year,specialization,target_level,age_years,nationality")
          .eq("user_id", user.id).maybeSingle();
        if (result.error) {
          result = await sb.from("profiles")
            .select("grade_pct,english_level,graduation_year,specialization,target_level")
            .eq("user_id", user.id).maybeSingle();
        }
        if (seq !== loadSeq || requestedScope !== scope) return;
        if (!result.error && result.data) {
          const server = result.data;
          merged = {
            ...merged,
            target_level: server.target_level ?? merged.target_level ?? null,
            specialization: server.specialization ?? merged.specialization ?? "",
            grade_pct: server.grade_pct ?? merged.grade_pct ?? null,
            english_level: server.english_level ?? merged.english_level ?? null,
            graduation_year: server.graduation_year ?? merged.graduation_year ?? null,
            age: server.age_years ?? merged.age ?? null,
            nationality: server.nationality || merged.nationality || "",
          };
          if (merged.grade_value == null && merged.grade_pct != null) {
            merged.grade_value = merged.grade_pct; merged.grade_scale = "percent";
          }
        } else if (result.error) {
          msg.textContent = "تعذر قراءة ملف الحساب الآن؛ عرضنا نسخة هذا الجهاز من غير ما ندّعي إنها متزامنة.";
        }
      }
      if (seq !== loadSeq || requestedScope !== scope) return;
      storageNote();
      fill(merged);
    }
    async function setUser(nextUser) {
      const nextScope = nextUser?.id || "guest";
      if (nextScope === scope && Boolean(nextUser) === Boolean(user)) return;
      user = nextUser || null;
      scope = nextScope;
      await loadProfile();
    }

    form.addEventListener("input", () => { updateCompleteness(); setDirty(true); });
    form.addEventListener("change", () => { updateCompleteness(); setDirty(true); });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const raw = collectRaw();
      const errors = model.validateProfile(raw);
      for (const input of form.querySelectorAll("input,select,textarea")) input.removeAttribute("aria-invalid");
      const firstError = Object.entries(errors)[0];
      if (firstError) {
        const input = form.elements.namedItem(firstError[0]);
        if (input) { input.setAttribute("aria-invalid", "true"); input.focus(); }
        msg.textContent = firstError[1];
        return;
      }
      const profile = model.sanitizeProfile({ ...raw, updated_at: new Date().toISOString() });
      const button = $("saveExtendedProfile");
      button.disabled = true;
      try {
        const extendedSaved = writeJson(extendedKey(), profile);
        const core = coreFrom(profile);
        const coreSaved = writeJson(coreKey(), user ? { age: core.age, nationality: core.nationality } : core);
        if (!extendedSaved || !coreSaved) {
          msg.textContent = "المتصفح منع الحفظ على الجهاز. نزّل نسخة JSON أو جرّب من غير وضع التصفح الخاص.";
          return;
        }
        if (!user || !sb) {
          msg.textContent = "حُفظ ملفك الموسع على هذا الجهاز فقط. الحقول الأساسية جاهزة للتوافق الأولي لو اكتملت.";
        } else {
          const base = {
            user_id: user.id,
            target_level: core.target_level,
            specialization: core.specialization,
            grade_pct: core.grade_pct,
            english_level: core.english_level,
            graduation_year: core.graduation_year,
            updated_at: new Date().toISOString(),
          };
          let result = await sb.from("profiles").upsert({
            ...base,
            age_years: core.age,
            age_recorded_on: core.age === null ? null : new Date().toISOString().slice(0, 10),
            nationality: core.nationality || null,
          }, { onConflict: "user_id" }).select("user_id");
          if (result.error || result.data?.length !== 1) {
            result = await sb.from("profiles").upsert(base, { onConflict: "user_id" }).select("user_id");
            msg.textContent = result.error || result.data?.length !== 1
              ? "حُفظ الملف الموسع على هذا الجهاز، لكن تعذر حفظ الحقول الأساسية في الحساب الآن."
              : "حُفظت الحقول الأساسية في حسابك، والملف الموسع على هذا الجهاز بنطاق حسابك لحد اعتماد SQL الموسع. العمر والجنسية محفوظان محليًا مؤقتًا.";
          } else {
            msg.textContent = "حُفظت الحقول السبعة الأساسية في حسابك، والملف الموسع على هذا الجهاز بنطاق حسابك لحد اعتماد SQL الموسع.";
          }
        }
        updateCompleteness(profile);
        renderPreview(profile);
        setDirty(false);
        window.RadarUI?.toast("اتحفظ ملفك ✓", "success");
      } catch {
        msg.textContent = "حصلت مشكلة أثناء الحفظ. الملف الموسع محفوظ محليًا لو المتصفح سمح، وحاول تاني للحساب.";
      } finally {
        button.disabled = false;
      }
    });
    $("exportExtendedProfile")?.addEventListener("click", () => {
      const profile = model.sanitizeProfile(collectRaw());
      const payload = {
        exported_at: new Date().toISOString(),
        scope: user ? "account_device_extended_profile" : "guest_device_only",
        warning: "الحقول الموسعة محلية على هذا الجهاز حتى اعتماد SQL الملف الموسع.",
        profile,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = "scholarship-radar-profile.json"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      msg.textContent = "نزّلت نسخة JSON من ملفك. احفظها في مكان آمن لأنها فيها بياناتك الدراسية.";
    });
    $("clearExtendedProfile")?.addEventListener("click", async () => {
      if (!(await window.RadarUI.confirmDialog({title:"مسح ملف هذا الجهاز؟",body:"سيتم مسح ملف هذا الجهاز بنطاقك الحالي. ده مش هيمسح ملف حسابك من الخادم.",confirmText:"مسح ملف الجهاز",danger:true}))) return;
      removeKey(extendedKey()); removeKey(coreKey());
      fill({});
      msg.textContent = user
        ? "مسحنا نسخة الملف من هذا الجهاز. ملف حسابك الأساسي على الخادم لم يتمسح."
        : "مسحنا ملف الزائر من هذا الجهاز.";
    });

    storageNote();
    fill({ ...readJson(coreKey(), {}), ...readJson(extendedKey(), {}) });
    if (sb) {
      sb.auth.getSession().then(({ data }) => setUser(data?.session?.user || null)).catch(() => loadProfile());
      sb.auth.onAuthStateChange((_event, session) => {
        // Defer profile reads out of the auth callback.
        setTimeout(() => setUser(session?.user || null), 0);
      });
    }
  }

  /* ---------------- Feedback ---------------- */
  if (page === "feedback" && window.RADAR_FEEDBACK_MODEL) {
    const model = window.RADAR_FEEDBACK_MODEL;
    const form = $("feedbackForm");
    const msg = $("feedbackMsg");
    const params = new URLSearchParams(window.location.search);
    const pageInput = $("fb-page_path");
    const slugInput = $("fb-scholarship_slug");
    if (pageInput && params.get("page")) pageInput.value = model.safePagePath(params.get("page")) || "";
    if (slugInput && params.get("scholarship")) slugInput.value = params.get("scholarship").slice(0, 120);
    const messageInput = $("fb-message");
    const formStartedAt = Date.now();
    const updateCount = () => { $("feedbackMessageCount").textContent = String(messageInput.value.length); };
    messageInput.addEventListener("input", updateCount); updateCount();

    function collect() {
      return {
        category: $("fb-category").value,
        rating: form.querySelector("input[name='rating']:checked")?.value || null,
        message: messageInput.value,
        page_path: pageInput.value,
        scholarship_slug: slugInput.value,
        contact_email: $("fb-contact_email").value,
        consent: $("fb-consent").checked,
        consent_version: model.CONSENT_VERSION,
        website: $("fb-website").value,
        source: slugInput.value ? "scholarship" : "feedback_page",
        form_elapsed_ms: Date.now() - formStartedAt,
      };
    }
    function messageText(value) {
      const labels = { general: "رأي عام", bug: "مشكلة أو خطأ", confusing: "حاجة ملخبطة", data: "بيانات منحة", feature: "اقتراح تحسين", praise: "حاجة عجبتني", other: "أخرى" };
      return [
        "رأيي في التجربة الأولية لرادار المنح",
        `النوع: ${labels[value.category] || value.category || "غير محدد"}`,
        value.rating ? `التقييم: ${value.rating}/5` : "",
        value.page_path ? `الصفحة: ${value.page_path}` : "",
        value.scholarship_slug ? `المنحة: ${value.scholarship_slug}` : "",
        "",
        value.message,
      ].filter(Boolean).join("\n");
    }
    $("copyFeedbackEmail")?.addEventListener("click", () =>
      copyText("alimohamedga7ed@gmail.com", msg, "نسخنا البريد. الصقه في تطبيق البريد عندك وابعت رأيك."));
    $("copyFeedbackMessage")?.addEventListener("click", () => {
      const { value, errors, ok } = model.validateFeedback(collect());
      if (!ok && !value.message) { msg.textContent = errors.message || "اكتب رسالتك الأول."; messageInput.focus(); return; }
      copyText(messageText(value), msg, "نسخنا رسالتك. الصقها في بريدك وابعتها بنفسك.");
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const { value, errors, ok } = model.validateFeedback(collect());
      for (const input of form.querySelectorAll("input,select,textarea")) input.removeAttribute("aria-invalid");
      if (!ok) {
        const [field, message] = Object.entries(errors)[0];
        const input = field === "consent" ? $("fb-consent") : $(`fb-${field}`);
        if (input) { input.setAttribute("aria-invalid", "true"); input.focus(); }
        msg.textContent = message;
        return;
      }
      if (value.website) { // Honeypot: do not send or store anything.
        msg.textContent = "شكرًا، وصلنا رأيك.";
        form.reset(); updateCount();
        return;
      }
      if (!FEEDBACK_ENABLED) {
        msg.textContent = "لسه ما بعتّش حاجة: إرسال الفورم لقاعدة البيانات مش مفعّل في النسخة دي. دوس «انسخ رسالتي» وابعتها بالبريد، أو انسخ البريد نفسه.";
        $("copyFeedbackMessage")?.focus();
        return;
      }
      const button = $("feedbackSubmit");
      button.disabled = true;
      try {
        const cfg = window.RADAR_CONFIG || {};
        const response = await fetch(`${cfg.supabaseUrl}/functions/v1/submit-feedback`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: cfg.supabaseAnonKey,
            Authorization: `Bearer ${cfg.supabaseAnonKey}`,
          },
          body: JSON.stringify(value),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok !== true) throw new Error(data.error || "feedback_failed");
        msg.textContent = data.message || "شكرًا، وصلنا رأيك. كل ملاحظة هتساعدنا نحسن الرادار.";
        form.reset(); updateCount();
      } catch {
        msg.textContent = "تعذر إرسال الرأي الآن، ومفيش حاجة اتحفظت. انسخ رسالتك وابعتها بالبريد.";
      } finally {
        button.disabled = !FEEDBACK_ENABLED;
      }
    });
  }
})();
