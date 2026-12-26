"use strict";
/* Owner dashboard: RPC-only. The browser never queries owner tables directly
   and never receives invite-code values, passwords, or private user notes. */
(function () {
  const $ = (id) => document.getElementById(id);
  const sb = typeof window.getRadarSupabaseClient === "function" ? window.getRadarSupabaseClient() : null;
  const configured = Boolean(sb);

  const gate = $("ownerGate");
  const gateTitle = $("ownerGateTitle");
  const gateText = $("ownerGateText");
  const gateActions = $("ownerGateActions");
  const gateMsg = $("ownerGateMsg");
  const dashboard = $("ownerDashboard");
  const ownerMsg = $("ownerMsg");
  let pendingFactorId = null;
  let loading = false;
  let initSeq = 0;
  let currentOwnerId = null;
  let feedbackRows = [];

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function fmtDate(value) {
    if (!value) return "غير معلن";
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
      year: "numeric", month: "short", day: "numeric",
      hour: String(value).includes("T") ? "2-digit" : undefined,
      minute: String(value).includes("T") ? "2-digit" : undefined,
      hourCycle: "h23",
      timeZone: "Africa/Cairo"
    }).format(d);
  }
  function safeHttps(value) {
    try {
      const url = new URL(String(value || ""));
      return url.protocol === "https:" ? url.href : null;
    } catch { return null; }
  }
  function sourceLink(url, label) {
    const href = safeHttps(url);
    if (!href) return el("span", "owner-muted", label || "لا رابط مصدر");
    const a = el("a", "owner-source", label || "المصدر الرسمي");
    a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer";
    return a;
  }
  function setGate(title, text, actions) {
    gate.classList.remove("hidden");
    dashboard.classList.add("hidden");
    gateTitle.textContent = title;
    gateText.textContent = text;
    gateActions.replaceChildren(...(actions || []));
  }
  function actionLink(href, label) {
    const a = el("a", "btn btn-gold", label);
    a.href = href;
    return a;
  }
  function showError(target, error, fallback) {
    target.textContent = error?.message || fallback || "حدث خطأ غير متوقع.";
  }

  async function accessStatus() {
    const { data, error } = await sb.rpc("owner_access_status");
    if (error) throw error;
    return data || {};
  }

  async function prepareMfa(status) {
    $("mfaEnrollForm").classList.add("hidden");
    $("mfaChallengeForm").classList.add("hidden");
    gateMsg.textContent = "";
    if (!sb.auth.mfa) {
      setGate("التحقق بخطوتين غير متاح في هذه النسخة",
        "حدّث مكتبة Supabase أو فعّل MFA من إعدادات الحساب قبل فتح لوحة المالك.");
      return;
    }
    const { data, error } = await sb.auth.mfa.listFactors();
    if (error) throw error;
    const verified = (data?.totp || []).find((f) => f.status === "verified");
    if (verified) {
      pendingFactorId = verified.id;
      if($("ownerAalStatus"))$("ownerAalStatus").textContent="AAL1 — لوحة المالك مغلقة حتى إكمال التحقق.";setGate("خطوة أخيرة: التحقق بخطوتين",
        "أنت المالك، لكن بيانات الإدارة لا تُفتح إلا بجلسة AAL2 بعد رمز تطبيق المصادقة.");
      $("mfaChallengeForm").classList.remove("hidden");
      $("mfaChallengeCode").focus();
      return;
    }
    for (const factor of (data?.totp || [])) {
      if (factor.status !== "verified") {
        await sb.auth.mfa.unenroll({ factorId: factor.id }).catch(() => null);
      }
    }
    if($("ownerAalStatus"))$("ownerAalStatus").textContent="AAL1 — لا عامل موثق بعد، ولوحة المالك مغلقة.";setGate("فعّل التحقق بخطوتين أولًا",
      "دور المالك موجود، لكن لا يوجد عامل TOTP موثق بعد. التفعيل يحمي البلاغات وإجراءات البيانات.");
    const enroll = await sb.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "Scholarship Radar Owner"
    });
    if (enroll.error) throw enroll.error;
    pendingFactorId = enroll.data.id;
    const qr = $("mfaQr");
    if (enroll.data.totp?.qr_code) {
      qr.src = enroll.data.totp.qr_code;
      qr.classList.remove("hidden");
    }
    $("mfaSecret").value = enroll.data.totp?.secret || "";
    $("mfaEnrollForm").classList.remove("hidden");
    $("mfaEnrollCode").focus();
  }

  async function verifyMfa(code) {
    if (!pendingFactorId) throw new Error("عامل التحقق غير جاهز؛ حدّث الصفحة.");
    const challenge = await sb.auth.mfa.challenge({ factorId: pendingFactorId });
    if (challenge.error) throw challenge.error;
    const verify = await sb.auth.mfa.verify({
      factorId: pendingFactorId,
      challengeId: challenge.data.id,
      code: String(code || "").trim()
    });
    if (verify.error) throw verify.error;
  }

  function summaryCard(title, value, note) {
    const card = el("article", "card owner-stat");
    card.append(el("span", "owner-stat-label", title),
      el("strong", "owner-stat-value", value ?? "—"),
      el("span", "owner-muted", note || ""));
    return card;
  }
  function renderSummary(s) {
    $("ownerGeneratedAt").textContent = `آخر تحديث: ${fmtDate(s.generated_at)} بتوقيت القاهرة`;
    const cards = [
      ["المستخدمون", `${s.users?.total ?? 0} / ${s.users?.cap ?? 50}`, `المقاعد المتبقية: ${s.users?.seats_left ?? "—"}`],
      ["دعوات غير مستخدمة", s.invites?.unused, `المستخدمة: ${s.invites?.used ?? 0} من ${s.invites?.total ?? 0} — بلا عرض الأكواد`],
      ["بلاغات جديدة", s.reports?.new, `قيد الفحص: ${s.reports?.checking ?? 0}`],
      ["مراجعات مستحقة", s.reviews?.due, `عاجلة: ${s.reviews?.urgent_due ?? 0} · متأخرة: ${s.reviews?.overdue ?? 0}`],
      ["يغلق خلال 7 أيام", s.catalog?.closing_7d, `خلال 30 يومًا: ${s.catalog?.closing_30d ?? 0} · 45 يومًا: ${s.catalog?.closing_45d ?? 0}`],
      ["دورات متوقعة", s.catalog?.cycles_expected, `مؤكدة: ${s.catalog?.cycles_confirmed ?? 0} · مغلقة: ${s.catalog?.cycles_closed ?? 0}`],
      ["تحديث دفعة قديم +30 يوم", s.catalog?.stale_verified_30d, `تغييرات آخر 30 يومًا: ${s.catalog?.changes_30d ?? 0}`],
      ["قوائم المتابعة", s.users?.pipeline_entries, `مستخدمون لديهم قائمة: ${s.users?.pipeline_users ?? 0} · ملفات: ${s.users?.profiles ?? 0}`]
    ];
    $("ownerSummary").replaceChildren(...cards.map((c) => summaryCard(...c)));
    renderOps(s.ops || {}, s.last_retention_run);
  }

  function field(labelText, control) {
    const label = el("label", "", labelText);
    label.append(control);
    return label;
  }
  function input(name, type, value, attrs) {
    const node = document.createElement("input");
    node.name = name; node.type = type || "text";
    if (value !== undefined && value !== null) node.value = value;
    Object.assign(node, attrs || {});
    return node;
  }
  function select(name, options, value) {
    const node = document.createElement("select");
    node.name = name;
    for (const [v, label] of options) {
      const opt = el("option", "", label); opt.value = v;
      if (v === value) opt.selected = true;
      node.append(opt);
    }
    return node;
  }

  function renderReports(rows) {
    const box = $("ownerReports");
    if (!rows?.length) {
      box.replaceChildren(el("p", "owner-empty", "لا بلاغات في هذه الحالة."));
      return;
    }
    box.replaceChildren(...rows.map((r) => {
      const card = el("article", "owner-item");
      const head = el("div", "owner-item-head");
      head.append(el("h3", "", r.scholarship_name || "بلاغ عام"),
        el("span", "owner-pill", statusLabel(r.status)));
      const meta = el("p", "owner-muted",
        `#${r.id} · ${fmtDate(r.created_at)} · ${r.has_reporter ? "بلاغ من حساب" : "بلاغ مجهّل بعد حذف الحساب"}`);
      const message = el("p", "owner-message", r.message);
      const form = el("form", "owner-form owner-inline-form");
      form.dataset.reportId = r.id;
      form.append(
        field("الحالة", select("status", [
          ["new","جديد"],["checking","قيد الفحص"],
          ["fixed","تم الإصلاح"],["not_an_error","ليس خطأ"]
        ], r.status === "reviewed" ? "checking" : r.status)),
        field("رابط المصدر الرسمي", input("source_url", "url", r.source_url || "", { dir: "ltr", placeholder: "https://" })),
        field("ملاحظة الفرز", input("note", "text", r.triage_note || "", { maxLength: 2000 }))
      );
      const btn = el("button", "btn btn-gold", "حفظ الفرز"); btn.type = "submit";
      form.append(btn);
      card.append(head, meta, message);
      if (r.source_url) card.append(sourceLink(r.source_url, "فتح مصدر الإصلاح"));
      card.append(form);
      return card;
    }));
  }

  function statusLabel(status) {
    return {
      new: "جديد", checking: "قيد الفحص", fixed: "تم الإصلاح",
      not_an_error: "ليس خطأ", reviewed: "تمت مراجعته قديمًا",
      pending: "بانتظار المراجعة", done: "اكتملت", blocked: "محظورة",
      urgent: "عاجلة", normal: "عادية", low: "منخفضة",
      confirmed: "مؤكدة", expected: "متوقعة", closed: "مغلقة"
    }[status] || status || "غير معلن";
  }

  function renderReviews(rows) {
    const box = $("ownerReviews");
    if (!rows?.length) {
      box.replaceChildren(el("p", "owner-empty", "لا مراجعات في هذا العرض."));
      return;
    }
    box.replaceChildren(...rows.map((r) => {
      const card = el("article", "owner-item");
      const head = el("div", "owner-item-head");
      head.append(el("h3", "", r.scholarship_name),
        el("span", `owner-pill priority-${r.priority}`, statusLabel(r.priority)));
      const meta = el("p", "owner-muted",
        `${r.provider || ""} · ${r.country || ""} · منحة #${r.scholarship_id} · دورة ${r.cycle_label || "غير معلنة"} (${statusLabel(r.cycle_status)})`);
      const dates = el("p", "owner-dates",
        `الإغلاق: ${fmtDate(r.closes_on)} · آخر تحديث للدفعة: ${fmtDate(r.last_verified)} · المراجعة: ${fmtDate(r.next_review_at)} · الحالة: ${statusLabel(r.review_status)}`);
      const note = el("p", "owner-message", r.note || "لا ملاحظة مراجعة.");
      const links = el("div", "owner-links");
      links.append(sourceLink(r.official_url, "المصدر الرسمي للمنحة"));
      if (r.source_url && r.source_url !== r.official_url) {
        links.append(sourceLink(r.source_url, "مصدر المراجعة"));
      }
      const detail = el("a", "owner-source", "فتح بطاقة المنحة");
      detail.href = `scholarship.html?id=${encodeURIComponent(r.scholarship_id)}&return=owner.html`;
      links.append(detail);

      const form = el("form", "owner-form owner-inline-form");
      form.dataset.reviewId = r.review_id;
      const next = input("next_review_at", "date", "", { required: true });
      const source = input("source_url", "url", r.source_url || r.official_url || "",
        { required: true, dir: "ltr", placeholder: "https://" });
      const noteInput = input("note", "text", r.note || "", { maxLength: 2000 });
      form.append(field("المراجعة التالية", next),
        field("رابط المصدر الذي راجعته", source),
        field("ملاحظة الإكمال", noteInput));
      const btn = el("button", "btn btn-gold", "إكمال المراجعة"); btn.type = "submit";
      form.append(btn);
      card.append(head, meta, dates, note, links, form);
      return card;
    }));
  }

  function renderChanges(rows) {
    const box = $("ownerChanges");
    if (!rows?.length) {
      box.replaceChildren(el("p", "owner-empty", "لا تغييرات مسجلة بعد."));
      return;
    }
    box.replaceChildren(...rows.map((r) => {
      const card = el("article", "owner-item owner-compact");
      const head = el("div", "owner-item-head");
      head.append(el("h3", "", `${r.scholarship_name} — ${r.field}`),
        el("span", "owner-pill", r.is_public ? "عام" : "داخلي"));
      card.append(head,
        el("p", "owner-message", `${r.old_value || "غير معلن"} ← ${r.new_value}`),
        el("p", "owner-muted", `${fmtDate(r.created_at)}${r.public_note ? ` · ${r.public_note}` : ""}`),
        sourceLink(r.source_url, "مصدر التغيير"));
      return card;
    }));
  }

  function renderOps(ops, retention) {
    const labels = { last_backup: "آخر نسخة احتياطية", email_delivery: "تسليم الإيميل" };
    const cards = Object.entries(labels).map(([key, label]) => {
      const item = ops[key] || {};
      const card = el("article", "owner-item owner-compact");
      card.append(el("h3", "", label),
        el("p", "owner-message", item.status || "غير مسجلة"),
        el("p", "owner-muted", `${item.note || ""}${item.updated_at ? ` · ${fmtDate(item.updated_at)}` : ""}`));
      return card;
    });
    if (retention) {
      const card = el("article", "owner-item owner-compact");
      card.append(el("h3", "", "آخر تشغيل احتفاظ بالحسابات"),
        el("p", "owner-message", retention.dry_run ? "Dry-run فقط" : "تشغيل حذف حقيقي"),
        el("p", "owner-muted",
          `${fmtDate(retention.ran_at)} · مرشحون: ${retention.candidate_count} · محذوفون: ${retention.deleted_count}`));
      cards.push(card);
    }
    $("ownerOps").replaceChildren(...cards);
  }

  function renderActions(rows) {
    const box = $("ownerActions");
    if (!rows?.length) {
      box.replaceChildren(el("p", "owner-empty", "لا إجراءات مالك مسجلة بعد."));
      return;
    }
    box.replaceChildren(...rows.map((r) => {
      const card = el("article", "owner-item owner-compact");
      card.append(el("h3", "", `${r.action} · ${r.entity_type}${r.entity_id ? ` #${r.entity_id}` : ""}`),
        el("p", "owner-muted", fmtDate(r.created_at)));
      return card;
    }));
  }


  const FEEDBACK_CATEGORY_AR = { general: "رأي عام", bug: "مشكلة أو خطأ", confusing: "حاجة ملخبطة", data: "بيانات منحة", feature: "اقتراح تحسين", praise: "حاجة عجبتني", other: "أخرى" };
  const FEEDBACK_STATUS_AR = { new: "جديد", read: "تمت قراءته", actioned: "تم التصرف", archived: "مؤرشف" };
  function renderFeedback(rows) {
    feedbackRows = Array.isArray(rows) ? rows : [];
    const box = $("ownerFeedback");
    if (!box) return;
    if (!feedbackRows.length) {
      box.replaceChildren(el("p", "owner-empty", "لا آراء في هذه الحالة."));
      return;
    }
    box.replaceChildren(...feedbackRows.map((row) => {
      const card = el("article", "owner-feedback-item");
      const head = el("header");
      head.append(
        el("strong", "", `${FEEDBACK_CATEGORY_AR[row.category] || row.category || "رأي"}${row.rating ? ` · ${row.rating}/5` : ""}`),
        el("span", "", `${FEEDBACK_STATUS_AR[row.status] || row.status || ""} · ${fmtDate(row.created_at)}`),
      );
      const meta = [row.page_path, row.scholarship_slug, row.contact_email].filter(Boolean).join(" · ");
      const form = el("form", "owner-feedback-actions");
      form.dataset.feedbackId = row.id;
      const statusLabel = el("label", "", "الحالة");
      const select = document.createElement("select");
      select.name = "status";
      for (const [value, label] of Object.entries(FEEDBACK_STATUS_AR)) {
        const option = document.createElement("option");
        option.value = value; option.textContent = label; option.selected = row.status === value;
        select.append(option);
      }
      statusLabel.append(select);
      const noteLabel = el("label", "", "ملاحظة مالك داخلية");
      const note = document.createElement("input");
      note.name = "owner_note"; note.maxLength = 1000; note.value = row.owner_note || "";
      noteLabel.append(note);
      const save = el("button", "btn btn-gold", "حفظ");
      save.type = "submit";
      const del = el("button", "btn btn-ghost", "حذف الرسالة");
      del.type = "button"; del.dataset.feedbackDelete = row.id;
      form.append(statusLabel, noteLabel, save, del);
      card.append(head, el("p", "", row.message || ""));
      if (meta) card.append(el("p", "owner-muted", meta));
      card.append(el("p", "owner-muted", `تنتهي مدة الاحتفاظ: ${fmtDate(row.expires_at)}`), form);
      return card;
    }));
  }
  async function loadFeedback() {
    const box = $("ownerFeedback");
    const message = $("ownerFeedbackMsg");
    if (!box || !currentOwnerId) return;
    message.textContent = "جارٍ تحميل آراء التجربة…";
    try {
      const rows = await rpc("owner_feedback_queue", {
        p_status: $("feedbackStatusFilter").value || null,
        p_limit: 100,
      });
      renderFeedback(rows || []);
      message.textContent = `ظهر ${feedbackRows.length} رأيًا.`;
    } catch {
      feedbackRows = [];
      box.replaceChildren(el("p", "owner-empty", "تعذر تحميل صندوق الآراء الآن، وباقي لوحة المالك شغالة."));
      message.textContent = "لم تُحمّل أي رسائل في هذه المحاولة.";
    }
  }
  function exportFeedbackCsv() {
    const message = $("ownerFeedbackMsg");
    if (!feedbackRows.length) { message.textContent = "لا آراء معروضة لتصديرها."; return; }
    const csv = window.RADAR_FEEDBACK_MODEL?.feedbackCsv(feedbackRows);
    if (!csv) { message.textContent = "تعذر تجهيز CSV."; return; }
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = "scholarship-radar-feedback.csv"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message.textContent = "نزّلت CSV الآراء المعروضة؛ يفتح في Excel.";
  }

  async function rpc(name, args) {
    const { data, error } = await sb.rpc(name, args || {});
    if (error) throw error;
    return data;
  }

  async function loadDashboard() {
    if (loading) return;
    const ownerId = currentOwnerId;
    const seq = initSeq;
    if (!ownerId) { await init(); return; }
    loading = true;
    ownerMsg.textContent = "جارٍ تحميل بيانات المالك…";
    try {
      const reportStatus = $("reportStatusFilter").value || null;
      const reviewFilter = $("reviewFilter").value || "due";
      const [summary, reports, reviews, changes, actions] = await Promise.all([
        rpc("owner_dashboard_summary"),
        rpc("owner_reports_queue", { p_status: reportStatus, p_limit: 50 }),
        rpc("owner_review_queue", { p_filter: reviewFilter, p_limit: 50 }),
        rpc("owner_change_log", { p_limit: 30 }),
        rpc("owner_recent_actions", { p_limit: 30 })
      ]);
      if (seq !== initSeq || ownerId !== currentOwnerId) return;
      gate.classList.add("hidden");
      dashboard.classList.remove("hidden");
      renderSummary(summary || {});
      renderReports(reports || []);
      renderReviews(reviews || []);
      renderChanges(changes || []);
      renderActions(actions || []);
      ownerMsg.textContent = "تم تحديث لوحة المالك.";
      loadFeedback();
    } catch (error) {
      if (seq !== initSeq || ownerId !== currentOwnerId) return;
      ownerMsg.textContent = "";
      showError(gateMsg, error, "تعذر تحميل لوحة المالك.");
      setGate("تعذر فتح بيانات المالك",
        "قد تكون SQL 07 غير مطبقة بعد، أو انتهت جلسة AAL2. لن تظهر أي بيانات إدارة.");
    } finally {
      loading = false;
    }
  }

  async function init() {
    const seq = ++initSeq;
    if (!configured) {
      setGate("إعداد Supabase غير مكتمل", "لا يمكن التحقق من صلاحية المالك الآن.");
      return;
    }
    try {
      const { data, error } = await sb.auth.getSession();
      if (seq !== initSeq) return;
      if (error) throw error;
      currentOwnerId = data?.session?.user?.id || null;
      if (!data?.session?.user) {
        setGate("سجّل الدخول أولًا",
          "لوحة المالك متاحة فقط لحساب المالك بعد التحقق بخطوتين.",
          [actionLink("account.html", "الذهاب إلى حسابي")]);
        return;
      }
      const status = await accessStatus();
      if (seq !== initSeq) return;
      if (!status.is_owner_role) { currentOwnerId = null;
        setGate("هذه الصفحة للمالك فقط",
          "حسابك الحالي لا يحمل دور المالك، ولم تُطلب أي بيانات إدارة.",
          [actionLink("index.html", "العودة إلى الرئيسية")]);
        return;
      }
      if (!status.is_owner_aal2) {
        await prepareMfa(status);
        return;
      }
      if (seq !== initSeq) return;
      if($("ownerAalStatus"))$("ownerAalStatus").textContent="AAL2 — التحقق مكتمل ولوحة المالك مفتوحة.";await loadDashboard();
    } catch (error) {
      if (seq !== initSeq) return;
      currentOwnerId = null;
      setGate("تعذر التحقق من صلاحية المالك",
        "قد تكون SQL 07 غير مطبقة بعد. لم تظهر أي بيانات إدارة.");
      showError(gateMsg, error);
    }
  }

  $("mfaEnrollForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    gateMsg.textContent = "جارٍ تفعيل التحقق بخطوتين…";
    try {
      await verifyMfa($("mfaEnrollCode").value);$("mfaEnrollCode").value="";$("mfaSecret").value="";$("mfaQr").removeAttribute("src");$("mfaQr").classList.add("hidden");
      gateMsg.textContent = "تم التفعيل. جارٍ فتح اللوحة…";
      await init();
    } catch (error) { showError(gateMsg, error, "رمز التحقق غير صحيح."); }
  });
  $("mfaChallengeForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    gateMsg.textContent = "جارٍ تأكيد الجلسة…";
    try {
      await verifyMfa($("mfaChallengeCode").value);$("mfaChallengeCode").value="";
      gateMsg.textContent = "تم التأكيد. جارٍ فتح اللوحة…";
      await init();
    } catch (error) { showError(gateMsg, error, "رمز التحقق غير صحيح."); }
  });
  $("ownerRefresh").addEventListener("click", loadDashboard);
  $("reportStatusFilter").addEventListener("change", loadDashboard);
  $("reviewFilter").addEventListener("change", loadDashboard);
  $("feedbackStatusFilter")?.addEventListener("change", loadFeedback);
  $("ownerFeedbackRefresh")?.addEventListener("click", loadFeedback);
  $("ownerFeedbackExport")?.addEventListener("click", exportFeedbackCsv);
  async function setFeedbackEnabled(enabled) {
    if (!enabled && !window.confirm("توقف استقبال آراء جديدة في قاعدة البيانات؟ الرسائل الحالية هتفضل موجودة.")) return;
    const state = $("ownerFeedbackToggleState");
    try {
      const result = await rpc("owner_feedback_set_enabled", { p_enabled: enabled });
      if (state) state.textContent = result === true
        ? "مفتاح قاعدة البيانات: الاستقبال شغال. مفتاح Edge منفصل ولازم يكون شغال كمان."
        : "مفتاح قاعدة البيانات: الاستقبال موقوف. الرسائل الحالية لم تُحذف.";
      $("ownerFeedbackMsg").textContent = result === true ? "شغّلنا استقبال الآراء في قاعدة البيانات." : "أوقفنا استقبال الآراء في قاعدة البيانات.";
    } catch {
      $("ownerFeedbackMsg").textContent = "تعذر تغيير مفتاح استقبال الآراء؛ الحالة السابقة لم تتأكد من هذه المحاولة.";
    }
  }
  $("ownerFeedbackEnable")?.addEventListener("click", () => setFeedbackEnabled(true));
  $("ownerFeedbackDisable")?.addEventListener("click", () => setFeedbackEnabled(false));
  $("ownerFeedbackPurge")?.addEventListener("click", async () => {
    if (!window.confirm("تحذف رسائل الآراء المنتهية مدة احتفاظها الآن؟")) return;
    try {
      const deleted = await rpc("owner_feedback_purge_expired");
      $("ownerFeedbackMsg").textContent = `حذفنا ${Number(deleted) || 0} رسالة منتهية.`;
      await loadFeedback();
    } catch { $("ownerFeedbackMsg").textContent = "تعذر حذف المنتهي الآن."; }
  });
  document.addEventListener("click", async (event) => {
    const button = event.target.closest?.("[data-feedback-delete]");
    if (!button) return;
    if (!window.confirm("تحذف رسالة الرأي دي نهائيًا؟")) return;
    button.disabled = true;
    try {
      await rpc("owner_feedback_delete", { p_id: button.dataset.feedbackDelete });
      await loadFeedback();
    } catch {
      $("ownerFeedbackMsg").textContent = "تعذر حذف الرسالة.";
      button.disabled = false;
    }
  });

  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (form.dataset?.feedbackId) {
      event.preventDefault();
      const fd = new FormData(form);
      try {
        await rpc("owner_feedback_set_status", {
          p_id: form.dataset.feedbackId,
          p_status: fd.get("status"),
          p_owner_note: String(fd.get("owner_note") || "").slice(0, 1000),
        });
        $("ownerFeedbackMsg").textContent = "حفظنا حالة الرأي وملاحظة المالك.";
        await loadFeedback();
      } catch { $("ownerFeedbackMsg").textContent = "تعذر حفظ حالة الرأي."; }
      return;
    }
    if (form.id === "changeForm") {
      event.preventDefault();
      const fd = new FormData(form);
      const scholarshipId = Number(fd.get("scholarship_id"));
      if (!Number.isInteger(scholarshipId) || scholarshipId <= 0) {
        ownerMsg.textContent = "أدخل رقم منحة صحيحًا أكبر من صفر.";
        form.elements.scholarship_id?.focus();
        return;
      }
      ownerMsg.textContent = "جارٍ تسجيل التغيير…";
      try {
        await rpc("owner_record_change", {
          p_scholarship_id: scholarshipId,
          p_field: fd.get("field"),
          p_old_value: fd.get("old_value") || "",
          p_new_value: fd.get("new_value"),
          p_source_url: fd.get("source_url"),
          p_public_note: fd.get("public_note") || "",
          p_is_public: fd.get("is_public") === "on"
        });
        form.reset();
        await loadDashboard();
        ownerMsg.textContent = "تم تسجيل التغيير في سجل التدقيق.";
      } catch (error) { showError(ownerMsg, error, "تعذر تسجيل التغيير."); }
      return;
    }
    if (form.id === "opsForm") {
      event.preventDefault();
      const fd = new FormData(form);
      ownerMsg.textContent = "جارٍ حفظ حالة التشغيل…";
      try {
        await rpc("owner_set_ops_status", {
          p_key: fd.get("key"), p_status: fd.get("status"),
          p_note: fd.get("note") || ""
        });
        form.reset();
        await loadDashboard();
        ownerMsg.textContent = "تم حفظ حالة التشغيل.";
      } catch (error) { showError(ownerMsg, error, "تعذر حفظ حالة التشغيل."); }
      return;
    }
    if (form.dataset.reportId) {
      event.preventDefault();
      const fd = new FormData(form);
      const reportId = Number(form.dataset.reportId);
      if (!Number.isInteger(reportId) || reportId <= 0) { ownerMsg.textContent = "رقم البلاغ غير صالح؛ حدّث الصفحة وحاول مرة أخرى."; return; }
      ownerMsg.textContent = "جارٍ حفظ فرز البلاغ…";
      try {
        await rpc("owner_triage_report", {
          p_report_id: reportId,
          p_status: fd.get("status"),
          p_note: fd.get("note") || "",
          p_source_url: fd.get("source_url") || null
        });
        await loadDashboard();
        ownerMsg.textContent = "تم حفظ فرز البلاغ.";
      } catch (error) { showError(ownerMsg, error, "تعذر حفظ فرز البلاغ."); }
      return;
    }
    if (form.dataset.reviewId) {
      event.preventDefault();
      const fd = new FormData(form);
      const reviewId = Number(form.dataset.reviewId);
      if (!Number.isInteger(reviewId) || reviewId <= 0) { ownerMsg.textContent = "رقم المراجعة غير صالح؛ حدّث الصفحة وحاول مرة أخرى."; return; }
      ownerMsg.textContent = "جارٍ إكمال المراجعة…";
      try {
        await rpc("owner_complete_review", {
          p_review_id: reviewId,
          p_next_review_at: fd.get("next_review_at"),
          p_source_url: fd.get("source_url"),
          p_note: fd.get("note") || ""
        });
        await loadDashboard();
        ownerMsg.textContent = "اكتملت المراجعة وتحدّث تاريخ تحديث البيانات.";
      } catch (error) { showError(ownerMsg, error, "تعذر إكمال المراجعة."); }
    }
  });

  if (configured) {
    sb.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        window.location.replace("account.html" + window.location.search + window.location.hash);
        return;
      }
      const nextId = session?.user?.id || null;
      if (event === "SIGNED_OUT" || (currentOwnerId && nextId !== currentOwnerId)) {
        initSeq += 1;
        currentOwnerId = null;
        dashboard.classList.add("hidden");
        setGate("سجّل الدخول أولًا",
          "لوحة المالك متاحة فقط لحساب المالك بعد التحقق بخطوتين.",
          [actionLink("account.html", "الذهاب إلى حسابي")]);
      }
    });
  }

  init();
})();
