"use strict";
/* Feedback validation + owner CSV. Pure: browser global + Node tests.
   The browser never inserts directly into feedback_messages; submission is
   reserved for the approved Edge Function in backend/edge/submit-feedback. */
(function (global) {
  const CATEGORIES = ["general", "bug", "confusing", "data", "feature", "praise", "other"];
  const CONSENT_VERSION = "feedback-2026-12-25-v1";
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

  function cleanText(value, max) {
    return typeof value === "string" ? value.replace(/\u0000/g, "").trim().slice(0, max) : "";
  }
  function normalizeEmail(value) {
    const email = cleanText(value, 254).toLowerCase();
    if (!email) return "";
    if (!EMAIL_RE.test(email)) return null;
    const local = email.split("@")[0];
    if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
    return email;
  }
  function safePagePath(value) {
    const path = cleanText(value, 200);
    if (!path) return "";
    // Store a site-relative path only: no scheme, host, query secrets, or hash.
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return null;
    const withoutQuery = path.split(/[?#]/)[0];
    if (!/^\/?[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(withoutQuery)) return null;
    return withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`;
  }
  function sanitizeFeedback(input) {
    const p = input && typeof input === "object" ? input : {};
    const rating = p.rating === null || p.rating === undefined || p.rating === "" ? null : Number(p.rating);
    return {
      category: CATEGORIES.includes(p.category) ? p.category : "",
      rating: Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null,
      message: cleanText(p.message, 2000),
      page_path: safePagePath(p.page_path),
      scholarship_slug: cleanText(p.scholarship_slug, 120).toLowerCase().replace(/[^a-z0-9-]/g, ""),
      contact_email: normalizeEmail(p.contact_email),
      consent: p.consent === true,
      consent_version: cleanText(p.consent_version, 80),
      website: cleanText(p.website, 200), // honeypot; humans leave empty
      form_elapsed_ms: Number.isFinite(Number(p.form_elapsed_ms)) ? Math.max(0, Math.min(86400000, Number(p.form_elapsed_ms))) : 0,
      source: ["feedback_page", "about", "contact", "scholarship"].includes(p.source) ? p.source : "feedback_page",
    };
  }
  function validateFeedback(input) {
    const value = sanitizeFeedback(input);
    const errors = {};
    if (!value.category) errors.category = "اختر نوع الملاحظة.";
    if (input && input.rating !== null && input.rating !== undefined && input.rating !== "" && value.rating === null) {
      errors.rating = "التقييم اختياري، ولو اخترته يكون من 1 إلى 5.";
    }
    if (value.message.length < 10) errors.message = "اكتب ملاحظة من 10 أحرف على الأقل حتى نقدر نفهمها.";
    if (value.page_path === null) errors.page_path = "اكتب اسم صفحة داخل الرادار فقط، من غير رابط خارجي.";
    if (value.contact_email === null) errors.contact_email = "البريد اختياري، لكن لو كتبته لازم يكون صحيحًا.";
    if (!value.consent) errors.consent = "لازم توافق على حفظ الملاحظة لغرض تحسين الرادار.";
    if (value.consent_version !== CONSENT_VERSION) errors.consent = "نسخة الموافقة غير محدثة؛ حدّث الصفحة وحاول تاني.";
    return { value, errors, ok: Object.keys(errors).length === 0 };
  }
  function csvCell(value) {
    let text = value === null || value === undefined ? "" : String(value);
    // Spreadsheet formula-injection guard for owner exports opened in Excel.
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }
  function feedbackCsv(rows) {
    const header = ["id", "created_at", "expires_at", "status", "category", "rating", "message", "page_path", "scholarship_slug", "contact_email", "source", "consent_version", "owner_note"];
    const lines = [header.join(",")];
    for (const row of Array.isArray(rows) ? rows : []) {
      lines.push(header.map((key) => csvCell(row?.[key])).join(","));
    }
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }
  const api = { CATEGORIES, CONSENT_VERSION, normalizeEmail, safePagePath, sanitizeFeedback, validateFeedback, feedbackCsv };
  global.RADAR_FEEDBACK_MODEL = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
