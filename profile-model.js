"use strict";
/* Extended profile + transparent compatibility model.
   Pure and dependency-free: browser global + Node module for tests.
   Unknown scholarship requirements are never silently scored as zero. */
(function (global) {
  const TARGET_LEVELS = ["bachelor", "master", "phd", "other"];
  const CURRENT_STATUSES = ["secondary", "undergraduate", "bachelor_holder", "master_student", "master_holder", "phd_student", "phd_holder", "working", "other"];
  const FUNDING_PREFERENCES = ["full_only", "prefer_full", "partial_ok", "self_ok", "any"];
  const GRADE_SCALES = ["percent", "gpa4", "gpa5", "other"];
  const ENGLISH_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];
  const LANGUAGE_CERTIFICATES = ["none", "planned", "ielts", "toefl", "duolingo", "cefr", "other"];
  const DOCUMENT_TAGS = ["passport", "transcript", "degree", "cv", "recommendation", "language", "motivation", "research_plan", "translation", "photo", "medical", "birth_certificate"];
  const DOCUMENT_STATES = ["ready", "preparing", "not_ready", "unknown"];
  const NATIONALITY_ALIASES = {
    egypt: "مصر", "مصري": "مصر", "مصرية": "مصر",
    "saudi arabia": "السعودية", qatar: "قطر", uae: "الإمارات",
    kuwait: "الكويت", jordan: "الأردن", morocco: "المغرب",
    algeria: "الجزائر", tunisia: "تونس", libya: "ليبيا",
    sudan: "السودان", yemen: "اليمن", iraq: "العراق",
    syria: "سوريا", lebanon: "لبنان", palestine: "فلسطين",
  };

  function text(value, max) {
    return typeof value === "string" ? value.trim().slice(0, max || 240) : "";
  }
  function enumValue(value, allowed) {
    return allowed.includes(value) ? value : "";
  }
  function numberOrNull(value, min, max, integer) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    if (integer && !Number.isInteger(n)) return null;
    return n;
  }
  function list(value, maxItems, maxLength) {
    const raw = Array.isArray(value) ? value : String(value || "").split(/[,،;\n]/);
    const out = [];
    for (const item of raw) {
      const clean = text(String(item || ""), maxLength || 60);
      if (clean && !out.some((x) => normalize(x) === normalize(clean))) out.push(clean);
      if (out.length >= (maxItems || 12)) break;
    }
    return out;
  }
  function normalize(value) {
    return String(value || "").toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[إأآٱ]/g, "ا").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
      .replace(/ى/g, "ي").replace(/ة/g, "ه")
      .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function canonicalNationality(value) {
    const clean = text(value, 80);
    return NATIONALITY_ALIASES[clean.toLowerCase()] || NATIONALITY_ALIASES[normalize(clean)] || clean;
  }
  function gradePercent(profile) {
    const p = profile || {};
    const value = numberOrNull(p.grade_value, 0, 100, false);
    if (value === null) return numberOrNull(p.grade_pct, 0, 100, false);
    if (p.grade_scale === "percent" || !p.grade_scale) return value <= 100 ? value : null;
    if (p.grade_scale === "gpa4" && value <= 4) return Math.round((value / 4) * 10000) / 100;
    if (p.grade_scale === "gpa5" && value <= 5) return Math.round((value / 5) * 10000) / 100;
    return null;
  }

  function sanitizeProfile(input) {
    const p = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const gradeScale = enumValue(p.grade_scale, GRADE_SCALES) || (p.grade_pct != null ? "percent" : "");
    const gradeValue = p.grade_value != null && p.grade_value !== ""
      ? numberOrNull(p.grade_value, 0, gradeScale === "gpa4" ? 4 : gradeScale === "gpa5" ? 5 : 100, false)
      : numberOrNull(p.grade_pct, 0, 100, false);
    const documents = {};
    const rawDocs = p.documents && typeof p.documents === "object" ? p.documents : {};
    for (const tag of DOCUMENT_TAGS) {
      documents[tag] = enumValue(rawDocs[tag], DOCUMENT_STATES) || "unknown";
    }
    const clean = {
      schema_version: 2,
      target_level: enumValue(p.target_level, TARGET_LEVELS) || null,
      current_status: enumValue(p.current_status, CURRENT_STATUSES),
      specialization: text(p.specialization, 120),
      subfields: list(p.subfields, 12, 60),
      interests: list(p.interests, 12, 60),
      nationality: canonicalNationality(p.nationality),
      residence_country: text(p.residence_country, 80),
      age: numberOrNull(p.age, 18, 100, true),
      graduation_year: numberOrNull(p.graduation_year, 2024, 2035, true),
      preferred_countries: list(p.preferred_countries, 12, 60),
      excluded_countries: list(p.excluded_countries, 12, 60),
      funding_preference: enumValue(p.funding_preference, FUNDING_PREFERENCES),
      preferred_start_year: numberOrNull(p.preferred_start_year, 2026, 2035, true),
      preferred_start_term: enumValue(p.preferred_start_term, ["spring", "summer", "autumn", "winter", "any"]),
      study_language_preference: enumValue(p.study_language_preference, ["english", "arabic", "local", "any"]),
      application_budget: numberOrNull(p.application_budget, 0, 1000000, false),
      budget_currency: enumValue(p.budget_currency, ["EGP", "USD", "EUR", "GBP"]),
      practical_constraints: text(p.practical_constraints, 240),
      grade_value: gradeValue,
      grade_scale: gradeScale,
      grade_pct: null,
      english_level: enumValue(p.english_level, ENGLISH_LEVELS) || null,
      language_certificate: enumValue(p.language_certificate, LANGUAGE_CERTIFICATES),
      language_score: text(p.language_score, 30),
      language_expiry: /^\d{4}-\d{2}-\d{2}$/.test(String(p.language_expiry || "")) ? String(p.language_expiry) : "",
      other_languages: list(p.other_languages, 8, 60),
      work_years: numberOrNull(p.work_years, 0, 60, false),
      research_years: numberOrNull(p.research_years, 0, 60, false),
      publications_count: numberOrNull(p.publications_count, 0, 1000, true),
      projects_summary: text(p.projects_summary, 500),
      documents,
      updated_at: text(p.updated_at, 40),
    };
    clean.grade_pct = gradePercent(clean);
    return clean;
  }

  function validateProfile(input) {
    const p = input && typeof input === "object" ? input : {};
    const errors = {};
    const checkNumber = (key, min, max, integer, message) => {
      const value = p[key];
      if (value === null || value === undefined || value === "") return;
      const n = Number(value);
      if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) errors[key] = message;
    };
    checkNumber("age", 18, 100, true, "العمر اختياري، ولو كتبته يكون من 18 إلى 100.");
    checkNumber("graduation_year", 2024, 2035, true, "سنة التخرج بين 2024 و2035 أو اتركها فارغة.");
    checkNumber("preferred_start_year", 2026, 2035, true, "سنة البداية المفضلة بين 2026 و2035 أو اتركها فارغة.");
    checkNumber("work_years", 0, 60, false, "سنوات الخبرة العملية بين 0 و60.");
    checkNumber("research_years", 0, 60, false, "سنوات الخبرة البحثية بين 0 و60.");
    checkNumber("publications_count", 0, 1000, true, "عدد المنشورات عدد صحيح من 0 إلى 1000.");
    checkNumber("application_budget", 0, 1000000, false, "الميزانية اختيارية ولا تكون سالبة.");
    if (p.grade_value !== null && p.grade_value !== undefined && p.grade_value !== "") {
      const max = p.grade_scale === "gpa4" ? 4 : p.grade_scale === "gpa5" ? 5 : 100;
      checkNumber("grade_value", 0, max, false, `المعدل على السلّم المختار من 0 إلى ${max}.`);
      if (!p.grade_scale) errors.grade_scale = "اختر سلّم المعدل حتى لا نفسّر الرقم غلط.";
    }
    if (p.language_expiry && !/^\d{4}-\d{2}-\d{2}$/.test(String(p.language_expiry))) {
      errors.language_expiry = "اكتب تاريخ انتهاء شهادة اللغة بصيغة صحيحة أو اتركه فارغًا.";
    }
    const preferred = list(p.preferred_countries).map(normalize);
    const excluded = list(p.excluded_countries).map(normalize);
    if (preferred.some((country) => excluded.includes(country))) {
      errors.excluded_countries = "فيه دولة موجودة في المفضلة والمستبعدة معًا؛ شيلها من واحدة.";
    }
    return errors;
  }

  function completeness(input) {
    const p = sanitizeProfile(input);
    const filled = (value) => Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && String(value).trim() !== "";
    const sections = {
      basics: ["target_level", "current_status", "specialization", "subfields", "nationality", "age", "graduation_year"],
      preferences: ["preferred_countries", "excluded_countries", "funding_preference", "preferred_start_year", "study_language_preference"],
      qualifications: ["grade_value", "english_level", "language_certificate", "work_years", "research_years", "publications_count", "projects_summary"],
      readiness: DOCUMENT_TAGS.map((tag) => `documents.${tag}`),
    };
    const result = {};
    let done = 0; let total = 0;
    for (const [name, keys] of Object.entries(sections)) {
      const count = keys.filter((key) => {
        if (key.startsWith("documents.")) return p.documents[key.slice(10)] !== "unknown";
        return filled(p[key]);
      }).length;
      result[name] = { completed: count, total: keys.length, percent: Math.round((count / keys.length) * 100) };
      done += count; total += keys.length;
    }
    const coreCompleted = ["target_level", "specialization", "grade_pct", "english_level", "graduation_year", "age", "nationality"]
      .filter((key) => filled(p[key])).length;
    return {
      sections: result,
      completed: done,
      total,
      percent: Math.round((done / total) * 100),
      coreCompleted,
      coreTotal: 7,
      sufficientForInitialFit: Boolean(p.target_level && p.specialization && coreCompleted >= 4),
    };
  }

  function levelMatches(level, target, options) {
    if (options && typeof options.matchesLevel === "function") return options.matchesLevel(level, target);
    const value = ` ${normalize(level)} `;
    if (target === "master") return /\b(master|masters|msc|ms|ma)\b/.test(value) || value.includes(" ماجستير ");
    if (target === "phd") return /\b(phd|doctorate|doctoral)\b/.test(value) || value.includes(" دكتوراه ");
    if (target === "bachelor") return /\b(bachelor|undergraduate|bsc|ba)\b/.test(value) || value.includes(" بكالوريوس ");
    return false;
  }

  const CONCEPT_GROUPS = [
    ["زراعه", "زراعي", "agriculture", "agricultural", "agronomy"],
    ["غذاء", "اغذيه", "علوم الاغذيه", "food", "food science", "food technology"],
    ["هندسه", "engineering", "engineer"],
    ["صحه", "طب", "health", "public health", "medicine", "medical"],
    ["بيئه", "مناخ", "environment", "environmental", "climate"],
    ["حاسوب", "كمبيوتر", "computer", "computing", "software"],
    ["بيانات", "علم البيانات", "data", "data science"],
    ["اداره اعمال", "اداره", "business", "management", "mba"],
    ["قانون", "law", "legal"],
    ["تربيه", "تعليم", "education"],
    ["المانيا", "germany", "german"], ["ايطاليا", "italy", "italian"],
    ["فرنسا", "france", "french"], ["هولندا", "netherlands", "dutch"],
    ["المملكه المتحده", "بريطانيا", "united kingdom", "uk", "british"],
    ["الولايات المتحده", "امريكا", "united states", "usa", "american"],
    ["اليابان", "japan", "japanese"], ["الصين", "china", "chinese"],
    ["كوريا الجنوبيه", "south korea", "korea", "korean"],
    ["تركيا", "turkey", "turkiye", "turkish"], ["المجر", "hungary", "hungarian"],
    ["رومانيا", "romania", "romanian"], ["السعوديه", "saudi arabia", "saudi"],
    ["مصر", "egypt", "egyptian"], ["كندا", "canada", "canadian"],
    ["استراليا", "australia", "australian"], ["اسبانيا", "spain", "spanish"],
    ["البرتغال", "portugal", "portuguese"], ["السويد", "sweden", "swedish"],
    ["ايرلندا", "ireland", "irish"], ["نيوزيلندا", "new zealand"],
  ].map((group) => group.map(normalize));
  function conceptMatch(haystack, needle) {
    const h = ` ${normalize(haystack)} `;
    const n = ` ${normalize(needle)} `;
    return CONCEPT_GROUPS.some((group) =>
      group.some((term) => n.includes(` ${term} `)) &&
      group.some((term) => h.includes(` ${term} `)));
  }
  function textMatches(haystack, needle, options) {
    if (!needle) return false;
    if (options && typeof options.matchesText === "function") {
      try { return Boolean(options.matchesText(haystack, needle)); } catch { /* fallback below */ }
    }
    const h = ` ${normalize(haystack)} `;
    const n = normalize(needle);
    return Boolean(n) && (h.includes(` ${n} `) || conceptMatch(haystack, needle));
  }
  function countryMatches(scholarshipCountry, wanted, options) {
    return list(wanted).some((country) => textMatches(scholarshipCountry, country, options) ||
      normalize(scholarshipCountry).split(" ").includes(normalize(country)));
  }
  function component(key, label, status, reason, extra) {
    return { key, label, status, reason, ...(extra || {}) };
  }
  function ruleThreshold(rule) {
    if (!rule || typeof rule !== "object") return null;
    const keys = ["value", "threshold", "min_value", "max_value", "allowed_values", "allowed_nationalities", "required_level"];
    return keys.some((key) => rule[key] !== undefined && rule[key] !== null && rule[key] !== "") ? rule : null;
  }

  function assessScholarship(inputProfile, scholarship, cycle, documents, rules, options) {
    const p = sanitizeProfile(inputProfile);
    const s = scholarship || {};
    const opts = options || {};
    const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
    const eligibility = [];
    const preference = [];
    const readiness = [];
    const unknowns = [];

    if (!p.target_level || p.target_level === "other") {
      eligibility.push(component("level", "المستوى", "unknown",
        p.target_level === "other" ? "اخترت «أخرى»، فالمستوى غير مقاس هنا." : "لم تحدد المستوى المستهدف بعد."));
      unknowns.push("مطابقة المستوى");
    } else if (levelMatches(s.level, p.target_level, opts)) {
      eligibility.push(component("level", "المستوى", "match", "المستوى المنظم للمنحة يطابق هدفك."));
    } else {
      eligibility.push(component("level", "المستوى", "conflict", "المستوى المنظم المعلن لا يطابق هدفك."));
    }

    const fieldTerms = [p.specialization, ...p.subfields, ...p.interests].filter(Boolean);
    const fields = String(s.fields || "");
    const anyField = /\b(any|all)\s+(field|fields|discipline|disciplines|subject|subjects)\b/i.test(fields) ||
      /كل التخصصات|جميع التخصصات/.test(fields);
    if (!fieldTerms.length) {
      eligibility.push(component("field", "المجال", "unknown", "لم تضف تخصصك أو اهتماماتك بعد."));
      unknowns.push("ملاءمة المجال من ملفك");
    } else if (anyField) {
      eligibility.push(component("field", "المجال", "match", "المجالات المنظمة تقول إن المنحة مفتوحة لكل التخصصات، مع مراجعة شروط البرنامج."));
    } else if (fieldTerms.some((term) => textMatches(fields, term, opts))) {
      eligibility.push(component("field", "المجال", "match", "تخصصك أو أحد اهتماماتك يظهر صراحة في مجالات المنحة."));
    } else {
      eligibility.push(component("field", "المجال", "unknown", "لم يظهر تخصصك صراحة في نص المجالات؛ ده مش رفض، لأن النص وصفي وقد لا يحصر كل البرامج."));
      unknowns.push("هل برنامجك داخل المجالات المقبولة؟");
    }

    const ruleLabels = {
      nationality: "الجنسية", english: "اللغة", age_max: "الحد الأقصى للعمر",
      grade_min: "الحد الأدنى للمعدل", graduation: "سنة التخرج",
      specialization: "شرط التخصص", advisory: "شرط إرشادي",
    };
    for (const rule of Array.isArray(rules) ? rules : []) {
      const kind = String(rule?.kind || "");
      if (!ruleLabels[kind]) continue;
      const structured = ruleThreshold(rule);
      if (!structured) {
        eligibility.push(component(`rule_${kind}`, ruleLabels[kind], "unknown",
          `يوجد شرط ${ruleLabels[kind]} في البيانات، لكن قيمته أو حدّه غير منشور منظمًا هنا؛ راجع المصدر الرسمي.`));
        unknowns.push(`حدّ شرط ${ruleLabels[kind]}`);
        continue;
      }
      // Future structured thresholds can be evaluated without changing UI.
      let status = "unknown"; let reason = "الشرط منظم جزئيًا ويحتاج مراجعة المصدر الرسمي.";
      if (kind === "grade_min" && p.grade_pct !== null && Number.isFinite(Number(structured.min_value ?? structured.value))) {
        const min = Number(structured.min_value ?? structured.value);
        status = p.grade_pct >= min ? "match" : "conflict";
        reason = status === "match" ? `معدلك المحسوب ${p.grade_pct}% لا يقل عن الحد المنظم ${min}%.` : `معدلك المحسوب ${p.grade_pct}% أقل من الحد المنظم ${min}%.`;
      } else if (kind === "age_max" && p.age !== null && Number.isFinite(Number(structured.max_value ?? structured.value))) {
        const max = Number(structured.max_value ?? structured.value);
        status = p.age <= max ? "match" : "conflict";
        reason = status === "match" ? `عمرك لا يتجاوز الحد المنظم ${max}.` : `عمرك يتجاوز الحد المنظم ${max}.`;
      } else if (kind === "nationality" && p.nationality && Array.isArray(structured.allowed_nationalities)) {
        const allowed = structured.allowed_nationalities.map((x) => normalize(canonicalNationality(x)));
        status = allowed.includes(normalize(p.nationality)) ? "match" : "conflict";
        reason = status === "match" ? "جنسيتك ضمن القائمة المنظمة." : "جنسيتك ليست ضمن القائمة المنظمة المنشورة.";
      }
      eligibility.push(component(`rule_${kind}`, ruleLabels[kind], status, reason));
      if (status === "unknown") unknowns.push(`تقييم شرط ${ruleLabels[kind]}`);
    }

    const deadlineRaw = cycle?.closes_at_effective || cycle?.closes_on || "";
    const deadline = deadlineRaw ? new Date(deadlineRaw).getTime() : NaN;
    if (!Number.isFinite(deadline)) {
      eligibility.push(component("deadline", "الموعد", "unknown", "لا يوجد موعد إغلاق منظم للدورة الحالية."));
      unknowns.push("موعد الإغلاق");
    } else if (deadline < now) {
      eligibility.push(component("deadline", "الموعد", "conflict", "موعد الدورة المنظم انتهى."));
    } else {
      eligibility.push(component("deadline", "الموعد", "match",
        cycle?.status === "expected" ? "الموعد القادم متوقع ولم يُعلن رسميًا بعد." : "الدورة لم تغلق بعد بحسب الموعد المنظم."));
      if (cycle?.status === "expected") unknowns.push("تأكيد الموعد رسميًا");
    }

    const addPreference = (key, label, weight, status, points, reason) => {
      preference.push(component(key, label, status, reason, { weight, points: status === "unknown" ? null : points }));
      if (status === "unknown") unknowns.push(label);
    };
    if (p.excluded_countries.length && countryMatches(s.country, p.excluded_countries, opts)) {
      addPreference("country", "الدولة", 25, "conflict", 0, "دولة المنحة ضمن الدول التي استبعدتها.");
    } else if (p.preferred_countries.length && countryMatches(s.country, p.preferred_countries, opts)) {
      addPreference("country", "الدولة", 25, "match", 25, "دولة المنحة ضمن دولك المفضلة.");
    } else if (p.preferred_countries.length) {
      addPreference("country", "الدولة", 25, "partial", 8, "دولة المنحة ليست ضمن مفضلاتك، لكنها غير مستبعدة.");
    } else {
      addPreference("country", "الدولة", 25, "unknown", null, "لم تحدد دولًا مفضلة أو مستبعدة.");
    }

    const funding = String(s.funding_type || "");
    if (!p.funding_preference || p.funding_preference === "any") {
      addPreference("funding", "التمويل", 25, "unknown", null, "لم تحدد تفضيل التمويل.");
    } else if (p.funding_preference === "full_only") {
      addPreference("funding", "التمويل", 25, funding === "full" ? "match" : "conflict",
        funding === "full" ? 25 : 0,
        funding === "full" ? "التمويل مصنف كاملًا كما طلبت." : "طلبت تمويلًا كاملًا فقط، وهذه المنحة ليست مصنفة كاملة.");
    } else if (p.funding_preference === "prefer_full") {
      const points = funding === "full" ? 25 : funding === "tuition_plus" ? 18 : funding === "partial" ? 10 : 0;
      addPreference("funding", "التمويل", 25, points ? "partial" : "unknown", points || null,
        points ? "قرب التمويل من تفضيلك محسوب من التصنيف المنظم فقط." : "تصنيف التمويل غير واضح.");
    } else {
      const points = funding === "full" ? 25 : funding === "tuition_plus" ? 20 : funding === "partial" ? 16 : 0;
      addPreference("funding", "التمويل", 25, points ? "match" : "unknown", points || null,
        points ? "التمويل ضمن ما قلت إنه مقبول، مع مراجعة البنود غير المغطاة." : "تصنيف التمويل غير واضح.");
    }

    if (!fieldTerms.length) addPreference("interest", "الاهتمام العلمي", 25, "unknown", null, "أضف تخصصًا فرعيًا أو اهتمامًا لقياس القرب العلمي.");
    else if (anyField) addPreference("interest", "الاهتمام العلمي", 25, "partial", 18, "مفتوحة لمجالات واسعة؛ القرب الدقيق يعتمد على البرنامج الذي تختاره.");
    else if (fieldTerms.some((term) => textMatches(fields, term, opts))) addPreference("interest", "الاهتمام العلمي", 25, "match", 25, "اهتمامك يظهر صراحة في مجالات المنحة.");
    else addPreference("interest", "الاهتمام العلمي", 25, "partial", 5, "لا يظهر اهتمامك صراحة في النص الوصفي؛ لا نعتبره استبعادًا.");

    if (!p.target_level || p.target_level === "other") addPreference("level_preference", "المستوى المستهدف", 15, "unknown", null, "المستوى غير محدد أو «أخرى».");
    else if (levelMatches(s.level, p.target_level, opts)) addPreference("level_preference", "المستوى المستهدف", 15, "match", 15, "المستوى يطابق هدفك.");
    else addPreference("level_preference", "المستوى المستهدف", 15, "conflict", 0, "المستوى لا يطابق هدفك.");

    addPreference("start", "موعد البداية واللغة", 10, "unknown", null,
      "لا توجد حقول منظمة لموعد بداية الدراسة أو لغة البرنامج في البيانات العامة الحالية.");
    unknowns.push("موعد بداية الدراسة ولغة البرنامج");

    const knownPreference = preference.filter((item) => item.points !== null);
    const knownWeight = knownPreference.reduce((sum, item) => sum + item.weight, 0);
    const preferenceScore = knownWeight
      ? Math.round((knownPreference.reduce((sum, item) => sum + item.points, 0) / knownWeight) * 100)
      : null;
    const preferenceCoverage = Math.round((knownWeight / 100) * 100);

    const requiredDocs = [...new Set((Array.isArray(documents) ? documents : [])
      .map((doc) => typeof doc === "string" ? doc : doc?.requirement_tag)
      .filter((tag) => DOCUMENT_TAGS.includes(tag)))];
    const docLabels = {
      passport: "جواز السفر", transcript: "كشف الدرجات", degree: "شهادة الدرجة/التخرج",
      cv: "السيرة الذاتية", recommendation: "خطابات التوصية", language: "شهادة اللغة",
      motivation: "خطاب الدافع", research_plan: "خطة البحث/الدراسة", translation: "الترجمة المعتمدة",
      photo: "الصورة", medical: "الشهادة الطبية", birth_certificate: "شهادة الميلاد",
    };
    let readyPoints = 0; let knownDocs = 0;
    for (const tag of requiredDocs) {
      const state = p.documents[tag] || "unknown";
      if (state !== "unknown") knownDocs += 1;
      if (state === "ready") readyPoints += 1;
      if (state === "preparing") readyPoints += 0.5;
      readiness.push(component(`doc_${tag}`, docLabels[tag],
        state === "ready" ? "match" : state === "preparing" ? "partial" : state === "not_ready" ? "conflict" : "unknown",
        state === "ready" ? "قلت إنه جاهز." : state === "preparing" ? "قلت إنك تجهّزه." :
          state === "not_ready" ? "قلت إنه غير جاهز بعد." : "لم تحدد جاهزيته في ملفك."));
      if (state === "unknown") unknowns.push(`جاهزية ${docLabels[tag]}`);
    }
    if (!requiredDocs.length) {
      readiness.push(component("documents", "المستندات", "unknown", "لا توجد قائمة مستندات منظمة لهذه المنحة."));
      unknowns.push("قائمة المستندات");
    }
    const readinessScore = knownDocs ? Math.round((readyPoints / knownDocs) * 100) : null;
    const readinessCoverage = requiredDocs.length ? Math.round((knownDocs / requiredDocs.length) * 100) : 0;
    const days = Number.isFinite(deadline) ? Math.ceil((deadline - now) / 864e5) : null;
    const timeStatus = days === null ? "unknown" : days < 0 ? "conflict" : days >= 60 ? "match" : days >= 30 ? "partial" : "conflict";
    readiness.push(component("time", "وقت التحضير", timeStatus,
      days === null ? "الموعد غير منظم." : days < 0 ? "الدورة انتهت." :
        days >= 60 ? `باقي ${days} يومًا بحسب الموعد المنظم.` :
          days >= 30 ? `باقي ${days} يومًا؛ ابدأ المستندات البطيئة الآن.` :
            `باقي ${days} يومًا فقط؛ الوقت ضاغط.`));

    const hasConflict = eligibility.some((item) => item.status === "conflict");
    const eligibilityUnknown = eligibility.filter((item) => item.status === "unknown").length;
    const eligibilityStatus = hasConflict ? "conflict" : eligibilityUnknown ? "unknown" : "match";
    const uniqueUnknowns = [...new Set(unknowns)];
    return {
      eligibility: { status: eligibilityStatus, components: eligibility, unknownCount: eligibilityUnknown },
      preference: { score: preferenceScore, coverage: preferenceCoverage, components: preference },
      readiness: {
        score: readinessScore, coverage: readinessCoverage, components: readiness,
        requiredDocuments: requiredDocs, knownDocuments: knownDocs, daysToDeadline: days,
      },
      unknowns: uniqueUnknowns,
      summary: [
        eligibilityStatus === "conflict" ? "الأهلية الصريحة: يوجد تعارض منظم يحتاج مراجعة قبل الاعتماد على المنحة." :
          eligibilityStatus === "unknown" ? `الأهلية الصريحة: لا تعارض مؤكد، لكن ${eligibilityUnknown} بندًا غير محسوم من البيانات المنظمة.` :
            "الأهلية الصريحة: البنود المنظمة المتاحة مطابقة، وده مش ضمان قبول.",
        preferenceScore === null ? "ملاءمة التفضيلات: لا توجد تفضيلات كافية للحساب." :
          `ملاءمة التفضيلات: ${preferenceScore}% من البنود المعروفة فقط، وتغطية الحساب ${preferenceCoverage}%.`,
        readinessScore === null ? "جاهزية المستندات: لم تحدد حالة المستندات المطلوبة بعد." :
          `جاهزية المستندات: ${readinessScore}% من ${knownDocs} مستندًا حددت حالته، وتغطية القائمة ${readinessCoverage}%.`,
        uniqueUnknowns.length ? `غير المحسوم: ${uniqueUnknowns.slice(0, 6).join("، ")}${uniqueUnknowns.length > 6 ? "…" : ""}.` :
          "لا بنود مجهولة في هذا التقييم المنظم، مع بقاء المصدر الرسمي هو الحكم.",
      ],
    };
  }

  const api = {
    TARGET_LEVELS, CURRENT_STATUSES, FUNDING_PREFERENCES, GRADE_SCALES,
    ENGLISH_LEVELS, LANGUAGE_CERTIFICATES, DOCUMENT_TAGS, DOCUMENT_STATES,
    normalize, canonicalNationality, gradePercent, sanitizeProfile,
    validateProfile, completeness, assessScholarship,
  };
  global.RADAR_PROFILE_MODEL = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
