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


  const FACT_LABELS = {
    deadline:"الموعد المنظم", age:"العمر", age_min:"الحد الأدنى للعمر", age_max:"الحد الأقصى للعمر",
    age_min_at:"العمر عند تاريخ محدد", age_max_exclusive:"الحد الأقصى للعمر", age_max_exclusive_2026:"الحد الأقصى للعمر (مرجع 2026)",
    ects_min:"وحدات ECTS المطلوبة", natural_science_ects_min:"وحدات العلوم الطبيعية",
    experience_months:"الخبرة المطلوبة", experience_months_min:"الحد الأدنى للخبرة", experience_hours_min:"ساعات الخبرة المطلوبة",
    experience_before:"توقيت احتساب الخبرة", gpa:"المعدل المطلوب", gpa_percent_min:"الحد الأدنى للمعدل بالنسبة المئوية",
    gpa_alternatives:"بدائل حد المعدل", grade_label_min:"التقدير اللفظي المطلوب",
    graduation:"شرط التخرج", graduation_window:"نافذة سنة التخرج", graduation_years_max_usual:"حداثة التخرج المعتادة",
    language:"شهادة اللغة ودرجتها", language_expiry:"صلاحية شهادة اللغة", nationality:"الجنسية",
    residence:"الإقامة", funding:"بنود التمويل المنظمة", funding_2026:"بنود التمويل (مرجع 2026)",
    participation_fee_eur_year:"رسوم المشاركة السنوية", participation_fee_non_eu_eur_year:"رسوم المشاركة لغير الأوروبيين",
    participation_fee_eea_eur_year:"رسوم المشاركة EEA", participation_fee_non_eea_eur_year:"رسوم المشاركة لغير EEA",
    participation_fee_scholarship_holders_eur:"رسوم المشاركة لحامل المنحة", application_fee_sek:"رسم التقديم",
    estimated_total_cost_status:"حالة تقدير التكلفة الكلية", start_date:"تاريخ بداية الدراسة",
    study_language:"لغة الدراسة", reference_cycle:"دورة المرجع",
  };
  const FACT_PREFERENCE_KINDS = new Set([
    "funding","funding_2026","participation_fee_eur_year","participation_fee_non_eu_eur_year",
    "participation_fee_eea_eur_year","participation_fee_non_eea_eur_year",
    "participation_fee_scholarship_holders_eur","application_fee_sek","estimated_total_cost_status",
    "start_date","study_language","reference_cycle",
  ]);
  function factCategory(kind) { return FACT_PREFERENCE_KINDS.has(kind) ? "preference" : "eligibility"; }
  function factNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  function factDateMs(value) {
    if (!value || typeof value !== "string") return NaN;
    const clean = /^\d{4}-\d{2}$/.test(value) ? `${value}-01T00:00:00Z` :
      /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59Z` : value;
    return new Date(clean).getTime();
  }
  function factValueText(value) {
    if (value === null || value === undefined || value === "unknown") return "غير منشور منظمًا";
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    const words = {
      insurance:"التأمين", covered:"مغطى", full:"كامل", monthly_eur:"شهريًا باليورو", months:"أشهر",
      months_max:"الحد الأقصى للأشهر", participation:"رسوم المشاركة", travel_housing_separate:"السفر والسكن منفصلان",
      insurance_types:"أنواع التأمين", medical:"طبي", assistance:"مساعدة", accident:"حوادث", baggage:"أمتعة",
      personal_liability:"مسؤولية شخصية", fee_amounts_status:"حالة مبالغ الرسوم",
      direct_official_confirmed:"مؤكدة مباشرة من المصدر الرسمي",
      insurance_limits_provider_exclusions:"حدود التأمين وشركته واستثناءاته",
      housing:"السكن", basic_covered:"الأساسي مغطى", relocation:"بدل الانتقال",
      first_and_graduation_return:"عند الوصول والعودة بعد التخرج", stipend_usd_year:"راتب سنوي بالدولار",
      tuition_bench_usd_year_max:"حد الرسوم السنوي بالدولار", dorm_or_40000_huf_month:"سكن جامعي أو 40000 فورنت شهريًا",
      medical_huf_year_max:"حد طبي سنوي بالفورنت", monthly_huf:"شهريًا بالفورنت", travel:"السفر",
      not_fully_covered:"غير مغطى بالكامل", tuition:"الرسوم الدراسية", exempt:"معفاة",
      flights:"الطيران", start_and_graduation:"عند البداية وبعد التخرج", monthly_try:"شهريًا بالليرة",
      turkish_year:"سنة اللغة التركية", application_fee:"رسم التقديم", not_covered:"غير مغطى",
      monthly_sek:"شهريًا بالكرونة السويدية", travel_sek_egypt:"بدل سفر مصر بالكرونة",
      allowance_degree_year_krw:"بدل سنوات الدرجة سنويًا بالوون", allowance_korean_year_krw:"بدل سنة الكورية سنويًا بالوون",
      korean_training_krw:"تدريب الكورية بالوون", settlement_research_insurance_housing:"الاستقرار والبحث والتأمين والسكن",
      tuition_krw_semester_max:"حد الرسوم للفصل بالوون", rent_family:"بدل سكن/عائلة", conditional:"مشروط",
      allowance:"بدل", health:"التأمين الصحي", housing_separate:"السكن منفصل",
      stipend:"راتب", covered_amount_unknown:"مغطى والمبلغ غير منشور", date:"التاريخ", status:"الحالة",
      programme_date:"موعد البرامج", documents_fee_date:"موعد المستندات والرسم", si_date:"موعد منحة SI",
      portal_date:"موعد البوابة", egypt_partner_date:"موعد الشريك المصري",
    };
    if (typeof value === "string") return words[value] || value.replace(/_/g, " ");
    if (Array.isArray(value)) return value.map(factValueText).join("؛ ");
    if (typeof value === "object") {
      return Object.entries(value).map(([k,v]) => `${words[k] || k.replace(/_/g," ")}: ${factValueText(v)}`).join("؛ ");
    }
    return String(value);
  }
  function isEgypt(value) { return normalize(canonicalNationality(value)) === normalize("مصر"); }
  function languageScore(profile) {
    const match = String(profile.language_score || "").replace(",", ".").match(/\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : null;
  }
  function evaluateLanguageFact(p, fact, now) {
    const alternatives = Array.isArray(fact.value_jsonb) ? fact.value_jsonb : [];
    const valueText = factValueText(fact.value_jsonb);
    if (typeof fact.value_jsonb === "string") {
      if (/optional/i.test(fact.value_jsonb)) return ["partial", `اللغة ليست شرطًا عامًا صارمًا بحسب الحقيقة المنظمة: ${valueText}.`];
      return ["unknown", `شرط اللغة يحتاج برنامجًا محددًا أو غير محسوم: ${valueText}.`];
    }
    if (!alternatives.length) return ["unknown", `حد اللغة غير قابل للتقييم من الحقيقة المنظمة: ${valueText}.`];
    const cert = String(p.language_certificate || "");
    if (!cert || cert === "none" || cert === "planned") {
      return ["unknown", `الحد المنظم: ${valueText}. ملفك لا يثبت شهادة لغة حالية بدرجة، فلا نحسم المطابقة.`];
    }
    const score = languageScore(p);
    if (score === null) return ["unknown", `الحد المنظم: ${valueText}. أضف درجة الشهادة كما هي لحسم المقارنة.`];
    const certPatterns = {
      ielts:/ielts/i, toefl:/toefl/i, duolingo:/duolingo/i, cefr:/cefr/i,
    };
    const relevant = alternatives.filter((alt) => certPatterns[cert]?.test(String(alt?.test || "")));
    if (!relevant.length) return ["unknown", `شهادتك الحالية لا تطابق بدائل الاختبار المنظمة (${valueText})؛ قد توجد بدائل أخرى في المصدر.`];
    let best = "unknown"; let detail = "";
    for (const alt of relevant) {
      let required = factNumber(alt.overall ?? alt.score);
      if (required === null && typeof alt.overall === "string") {
        const nums = alt.overall.match(/\d+(?:\.\d+)?/g)?.map(Number) || [];
        required = nums.length ? (score > 6 ? Math.max(...nums) : Math.min(...nums)) : null;
      }
      if (required === null) continue;
      if (score < required) {
        if (best === "unknown") { best = "conflict"; detail = `درجتك ${score} أقل من الحد المنظم ${required} لاختبار ${alt.test}.`; }
        continue;
      }
      const sectionLimit = alt.section_min ?? alt.sections;
      if (sectionLimit) {
        best = "partial";
        detail = `درجتك الكلية ${score} تبلغ الحد ${required}، لكن ملفك لا يحمل درجات الأقسام للتحقق من حد كل قسم.`;
      } else {
        best = "match";
        detail = `درجتك ${score} تبلغ الحد المنظم ${required} لاختبار ${alt.test}.`;
      }
      const expiryYears = factNumber(alt.expiry_years ?? alt.within_years_before_enrolment);
      if (expiryYears !== null || alt.expiry === "unknown") {
        if (!p.language_expiry) {
          if (best === "match") best = "partial";
          detail += " صلاحية الشهادة غير مؤكدة في ملفك.";
        } else if (factDateMs(p.language_expiry) < now) {
          best = "conflict";
          detail += ` تاريخ انتهاء شهادتك ${p.language_expiry} قبل اليوم.`;
        } else {
          detail += ` صلاحيتك المسجلة حتى ${p.language_expiry}، وتقارن نهائيًا بتاريخ التقديم/التسجيل في المصدر.`;
        }
      }
      if (best === "match") break;
    }
    return [best, detail || `تعذر مقارنة درجتك بالحد المنظم: ${valueText}.`];
  }
  function evaluateGradeFact(p, fact) {
    const kind = fact.fact_kind; const value = fact.value_jsonb;
    if (kind === "grade_label_min") {
      return ["unknown", `التقدير المطلوب لفظي (${factValueText(value)})؛ لا نحوّله إلى رقم أو نسبة من عندنا.`];
    }
    if (typeof value === "string") {
      if (/no_hard_minimum/i.test(value)) return ["partial", "لا يوجد حد أدنى صارم منشور للمعدل، مع تفضيل تنافسي موضح في المصدر؛ ده مش ضمان قبول."];
      if (/upper_third/i.test(value)) return ["unknown", "الشرط هو الثلث الأعلى دون سلّم رقمي رسمي هنا؛ لا نحوّله إلى نسبة."];
      return ["unknown", `حد المعدل غير محسوم أو خاص بالبرنامج: ${factValueText(value)}.`];
    }
    if (kind === "gpa_percent_min") {
      const min = factNumber(value);
      if (p.grade_scale === "percent" && p.grade_value !== null && min !== null) {
        return [p.grade_value >= min ? "match" : "conflict", `معدلك ${p.grade_value}% ${p.grade_value >= min ? "يبلغ" : "أقل من"} الحد المنظم ${min}%.`];
      }
      return ["unknown", `الحد ${min}%، لكن معدلك ليس على سلّم النسبة المئوية مباشرة؛ لا نستخدم تحويلًا تقريبيًا للحسم.`];
    }
    if (kind === "gpa_alternatives") {
      const alternatives = Array.isArray(value) ? value.map(String) : [];
      const direct = alternatives.find((alt) => {
        if (p.grade_scale === "percent") return alt.endsWith("_percent");
        if (p.grade_scale === "gpa4") return alt.endsWith("/4.0");
        if (p.grade_scale === "gpa5") return alt.endsWith("/5.0");
        return false;
      });
      const min = direct ? factNumber(direct.match(/\d+(?:\.\d+)?/)?.[0]) : null;
      if (direct && p.grade_value !== null && min !== null) {
        return [p.grade_value >= min ? "match" : "conflict", `معدلك على نفس السلّم ${p.grade_value} ${p.grade_value >= min ? "يبلغ" : "أقل من"} البديل المنظم ${direct}.`];
      }
      return ["unknown", `بدائل المعدل: ${alternatives.join("، ")}. لا يوجد بديل على سلّم معدلك مباشرة أو لم تضف المعدل.`];
    }
    if (value && typeof value === "object") {
      const min = factNumber(value.min); const scale = factNumber(value.scale);
      const profileScale = p.grade_scale === "gpa4" ? 4 : p.grade_scale === "gpa5" ? 5 : p.grade_scale === "percent" ? 100 : null;
      if (min !== null && scale !== null && profileScale === scale && p.grade_value !== null) {
        return [p.grade_value >= min ? "match" : "conflict", `معدلك ${p.grade_value}/${scale} ${p.grade_value >= min ? "يبلغ" : "أقل من"} الحد المنظم ${min}/${scale}.`];
      }
      return ["unknown", `الحد المنظم ${min}/${scale}، ومعدلك ليس على السلّم نفسه مباشرة؛ لا نحوّل بين السلالم للحسم.`];
    }
    return ["unknown", `حد المعدل غير قابل للحسم: ${factValueText(value)}.`];
  }
  function evaluateFact(p, fact, cycle, now) {
    const kind = String(fact?.fact_kind || "");
    const value = fact?.value_jsonb;
    const valueText = factValueText(value);
    let status = "unknown"; let reason = `القيمة المنظمة: ${valueText}.`;
    if (kind === "deadline") {
      const obj = value && typeof value === "object" && !Array.isArray(value) ? value : {};
      const date = obj.programme_date || obj.date || obj.portal_date || obj.si_date || "";
      const ms = factDateMs(date);
      if (obj.central === null || /course_specific/i.test(String(obj.status || ""))) {
        status = "unknown"; reason = `لا موعد مركزيًا لهذه المنحة؛ الموعد خاص بالكورس. التفاصيل المنظمة: ${valueText}.`;
      } else if (obj.egypt_partner_date === "unknown") {
        status = "unknown"; reason = `موعد البوابة منظم، لكن موعد الشريك المصري غير محسوم: ${valueText}.`;
      } else if (!Number.isFinite(ms)) {
        status = "unknown"; reason = `الموعد المنظم غير قابل للحسم: ${valueText}.`;
      } else if (ms < now) {
        status = "conflict"; reason = `الموعد المنظم ${date} انتهى.`;
      } else {
        status = "match"; reason = `الموعد المنظم ${date} لم ينتهِ بعد${obj.documents_fee_date || obj.si_date ? `؛ وهناك مواعيد لاحقة للمستندات/المنحة: ${valueText}` : ""}.`;
      }
    } else if (["age","age_min","age_max","age_min_at","age_max_exclusive","age_max_exclusive_2026"].includes(kind)) {
      const limit = factNumber(value);
      if (p.age === null) { status = "unknown"; reason = `حد العمر المنظم: ${valueText}. أضف عمرك لحسمه.`; }
      else if (kind === "age_min" && limit !== null) { status = p.age >= limit ? "match" : "conflict"; reason = `عمرك ${p.age} ${p.age >= limit ? "يبلغ" : "أقل من"} الحد الأدنى ${limit}.`; }
      else if (kind === "age_max" && limit !== null) { status = p.age <= limit ? "match" : "conflict"; reason = `عمرك ${p.age} ${p.age <= limit ? "لا يتجاوز" : "يتجاوز"} الحد الأقصى ${limit}.`; }
      else if (kind.startsWith("age_max_exclusive") && limit !== null) { status = p.age < limit ? "match" : "conflict"; reason = `الشرط أقل من ${limit}، وعمرك ${p.age}.`; }
      else if (kind === "age_min_at") { status = p.age >= 18 ? "match" : "unknown"; reason = `يجب بلوغ السن القانونية بحلول ${valueText}؛ عمرك الحالي ${p.age}.`; }
      else { status = "unknown"; reason = `حد العمر غير منشور منظمًا أو غير قابل للحسم: ${valueText}.`; }
    } else if (kind === "ects_min" || kind === "natural_science_ects_min") {
      status = "unknown"; reason = `المطلوب ${value} ECTS${kind === "natural_science_ects_min" ? " في العلوم الطبيعية" : ""}؛ ملفك لا يحمل عدد وحداتك أو توزيعها.`;
    } else if (kind.startsWith("experience")) {
      if (kind === "experience_before") { status = "unknown"; reason = `تُحتسب الخبرة قبل ${valueText}؛ لا نعرف ساعات/شهور خبرتك من الملف الحالي.`; }
      else if (kind === "experience_hours_min") { status = "unknown"; reason = `المطلوب ${value} ساعة خبرة؛ سنوات الخبرة وحدها لا تثبت عدد الساعات.`; }
      else if (kind === "experience_months_min" && p.work_years !== null) {
        const months = p.work_years * 12; const min = factNumber(value);
        status = min !== null && months >= min ? "match" : "conflict";
        reason = `خبرتك المسجلة ${p.work_years} سنة (${months} شهرًا تقريبًا) ${status === "match" ? "تبلغ" : "أقل من"} الحد ${min} شهرًا.`;
      } else { status = "unknown"; reason = `شرط الخبرة: ${valueText}. أضف سنوات خبرتك أو راجع المصدر إن كان الحد غير منشور.`; }
    } else if (["gpa","gpa_percent_min","gpa_alternatives","grade_label_min"].includes(kind)) {
      [status, reason] = evaluateGradeFact(p, fact);
    } else if (kind === "language") {
      [status, reason] = evaluateLanguageFact(p, fact, now);
    } else if (kind === "language_expiry") {
      status = "unknown"; reason = "صلاحية شهادة اللغة غير منشورة منظمًا هنا؛ لا نفترض مدة.";
    } else if (kind === "nationality") {
      const raw = String(value || "");
      if (/worldwide|all_nationalities|^all;/i.test(raw)) { status = "match"; reason = "الجنسيات مفتوحة بحسب الحقيقة المنظمة، مع بقاء شروط البرنامج والحصص التنافسية."; }
      else if (!p.nationality) { status = "unknown"; reason = `شرط الجنسية: ${valueText}. أضف جنسيتك لحسمه.`; }
      else if (/Egypt/i.test(raw) && isEgypt(p.nationality)) {
        status = /nomination mandatory|seats/i.test(raw) ? "partial" : "match";
        reason = /nomination mandatory/i.test(raw) ? "مصر دولة مرسلة، لكن الترشيح الرسمي المصري إلزامي ولم يثبت في ملفك." :
          /seats/i.test(raw) ? "مصر ضمن الدول المدعوة في دورة المرجع، مع مقاعد محدودة." : "جنسيتك المصرية تطابق شرط الجنسية المنظم.";
      } else if (/Egypt/i.test(raw)) { status = "conflict"; reason = "الشرط المنظم مرتبط بمصر، وجنسيتك المسجلة ليست مصر."; }
      else if (/all_except_turkiye/i.test(raw)) {
        const turkish = /تركيا|turkiye|turkey/i.test(p.nationality);
        status = turkish ? "conflict" : "match";
        reason = turkish ? "المنحة تستبعد مواطني تركيا بحسب الحقيقة المنظمة." : "جنسيتك ليست ضمن الاستبعاد المنظم المعلن.";
      } else { status = "unknown"; reason = `شرط الجنسية يحتاج تحققًا: ${valueText}.`; }
    } else if (kind === "residence") {
      const raw = String(value || "");
      if (/Egypt_required/i.test(raw)) {
        if (!p.residence_country) { status = "unknown"; reason = "الإقامة في مصر مطلوبة؛ أضف دولة إقامتك لحسمها."; }
        else { status = isEgypt(p.residence_country) ? "match" : "conflict"; reason = status === "match" ? "إقامتك المسجلة في مصر تطابق الشرط." : "الإقامة في مصر مطلوبة، ودولة إقامتك المسجلة مختلفة."; }
      } else if (/Germany_over_15_months_excluded/i.test(raw)) {
        if (!p.residence_country) { status = "unknown"; reason = "الإقامة في ألمانيا أكثر من 15 شهرًا مستبعدة؛ أضف دولة ومدة إقامتك."; }
        else if (/ألمانيا|germany/i.test(p.residence_country)) { status = "unknown"; reason = "تقيم في ألمانيا، لكن ملفك لا يحمل مدة الإقامة للتحقق من حد 15 شهرًا."; }
        else { status = "match"; reason = "دولة إقامتك المسجلة ليست ألمانيا، فلا يظهر تعارض مع هذا الاستبعاد."; }
      } else { status = "unknown"; reason = `شرط الإقامة غير منشور منظمًا أو غير محسوم: ${valueText}.`; }
    } else if (kind.startsWith("graduation")) {
      const year = p.graduation_year;
      if (kind === "graduation_years_max_usual") {
        if (year === null) { status = "unknown"; reason = "عادة لا تتجاوز الدرجة 6 سنوات؛ أضف سنة تخرجك."; }
        else if (year > new Date(now).getUTCFullYear()) { status = "unknown"; reason = `سنة تخرجك ${year} مستقبلية؛ حداثة الدرجة تقارن عند التقديم.`; }
        else if (new Date(now).getUTCFullYear() - year <= Number(value)) { status = "match"; reason = `سنة تخرجك ${year} داخل الحد المعتاد ${value} سنوات.`; }
        else { status = "partial"; reason = `سنة تخرجك ${year} أقدم من الحد المعتاد ${value} سنوات؛ كلمة «عادة» تعني أنه ليس رفضًا آليًا هنا.`; }
      } else if (typeof value === "string" && /final_year|before_deadline|before_august|by_31_july/i.test(value)) {
        if (year === null) { status = "unknown"; reason = `شرط التخرج: ${valueText}. أضف سنة تخرجك.`; }
        else if (year < 2027) { status = "match"; reason = `سنة تخرجك ${year} قبل مواعيد دورة 2027 المنظمة.`; }
        else if (year === 2027) { status = "unknown"; reason = "سنة تخرجك 2027، لكن الشهر غير موجود في ملفك؛ لا نحسم إن كانت قبل الموعد النهائي."; }
        else { status = "conflict"; reason = `سنة تخرجك ${year} بعد دورة 2027 المنظمة.`; }
      } else { status = "unknown"; reason = `نافذة التخرج غير منشورة منظمًا أو غير محسومة: ${valueText}.`; }
    } else if (kind === "funding" || kind === "funding_2026") {
      status = "partial"; reason = `بنود التمويل المنظمة: ${valueText}. التمويل تفضيل وتخطيط، لا شرط أهلية في هذا التقييم.`;
    } else if (kind.startsWith("participation_fee") || kind === "application_fee_sek") {
      status = "partial"; reason = `المبلغ المنظم: ${valueText}. قارنه بميزانيتك وبنود التغطية؛ لا نخصمه من الأهلية.`;
    } else if (kind === "estimated_total_cost_status") {
      status = "unknown"; reason = "تقدير التكلفة الكلية متعارض داخل الصفحة الرسمية نفسها؛ لا نعرض رقمًا واحدًا كحقيقة.";
    } else if (kind === "start_date") {
      const year = Number(String(value || "").match(/20\d{2}/)?.[0]);
      if (!year) { status = "unknown"; reason = `تاريخ البداية غير محسوم: ${valueText}.`; }
      else if (!p.preferred_start_year) { status = "partial"; reason = `بداية الدراسة المنظمة: ${valueText}. لم تحدد سنة بداية مفضلة.`; }
      else { status = year === p.preferred_start_year ? "match" : "partial"; reason = `بداية الدراسة ${valueText}، وسنتك المفضلة ${p.preferred_start_year}.`; }
    } else if (kind === "study_language") {
      const raw = String(value || "");
      if (/programme_specific/i.test(raw)) { status = "unknown"; reason = "لغة الدراسة خاصة بالبرنامج؛ اختر البرنامج أولًا."; }
      else if (/English/i.test(raw)) {
        status = !p.study_language_preference || ["english","any"].includes(p.study_language_preference) ? "match" : "partial";
        reason = `لغة الدراسة المنظمة: ${valueText}.`;
      } else { status = "partial"; reason = `لغة الدراسة المنظمة: ${valueText}؛ راجع متطلبات البرنامج والسنة التحضيرية إن وجدت.`; }
    } else if (kind === "reference_cycle") {
      status = "partial"; reason = `القيم المرتبطة مرجعها دورة ${valueText}، وليست إعلانًا نهائيًا للدورة الحالية.`;
    }
    if (fact.status === "unknown") {
      status = "unknown";
      reason = `غير محسوم من المصدر المنظم: ${reason}`;
    } else if (fact.status === "conflict") {
      status = "unknown";
      reason = `المصدر نفسه متعارض في هذه النقطة، فلا نحسمها: ${reason}`;
    } else if (fact.status === "expected") {
      if (status === "conflict") {
        status = "unknown";
        reason = `يوجد تعارض محتمل بحسب قيمة متوقعة، لكنه ليس تعارضًا نهائيًا قبل الإعلان الرسمي: ${reason}`;
      } else if (status === "match") {
        status = "partial";
        reason = `مطابق بحسب قيمة متوقعة لم تُعلن نهائيًا بعد: ${reason}`;
      } else {
        reason = `قيمة متوقعة لم تُعلن نهائيًا بعد: ${reason}`;
      }
    }
    return component(`fact_${kind}`, FACT_LABELS[kind] || kind, status, reason, {
      category: factCategory(kind), structured: true, factKind: kind, factStatus: fact.status,
      cycleLabel: fact.cycle_label || "", sourceUrl: fact.source_url || "",
      sourceCheckedAt: fact.source_checked_at || "", sourceLocator: fact.source_locator || "",
      value: fact.value_jsonb,
    });
  }
  function sanitizeFacts(input) {
    return (Array.isArray(input) ? input : []).filter((fact) =>
      fact && typeof fact === "object" && typeof fact.fact_kind === "string" &&
      ["confirmed","expected","unknown","conflict"].includes(fact.status) &&
      typeof fact.source_url === "string" && fact.source_url.startsWith("https://") &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(fact.source_checked_at || "")));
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
    const facts = sanitizeFacts(opts.facts);
    const factComponents = facts.map((fact) => evaluateFact(p, fact, cycle, now));
    const hasDeadlineFact = factComponents.some((item) => item.factKind === "deadline");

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
    for (const item of factComponents.filter((fact) => fact.category === "eligibility")) {
      eligibility.push(item);
      if (item.status === "unknown") unknowns.push(item.label);
    }
    if (opts.factsState === "failed") {
      eligibility.push(component("facts_load_failed", "الحقائق المنظمة", "unknown",
        "تعذر تحميل الحقائق المنظمة الآن؛ نعرض القواعد العامة فقط ولا نعتبر غيابها مطابقة.", { category:"eligibility", structured:true }));
      unknowns.push("تحميل الحقائق المنظمة");
    }
    for (const rule of facts.length ? [] : (Array.isArray(rules) ? rules : [])) {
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
    if (hasDeadlineFact) {
      // Structured deadline fact above is the source of truth for this cycle.
    } else if (!Number.isFinite(deadline)) {
      eligibility.push(component("deadline", "الموعد", "unknown", "لا يوجد موعد إغلاق منظم للدورة الحالية."));
      unknowns.push("موعد الإغلاق");
    } else if (deadline < now) {
      eligibility.push(component("deadline", "الموعد", "conflict", "موعد الدورة المنظم انتهى."));
    } else {
      eligibility.push(component("deadline", "الموعد", "match",
        cycle?.status === "expected" ? "الموعد القادم متوقع ولم يُعلن رسميًا بعد." : "الدورة لم تغلق بعد بحسب الموعد المنظم."));
      if (cycle?.status === "expected") unknowns.push("تأكيد الموعد رسميًا");
    }

    const addPreference = (key, label, weight, status, points, reason, extra = {}) => {
      preference.push(component(key, label, status, reason, { weight, points: status === "unknown" ? null : points, ...extra }));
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

    const startFacts = factComponents.filter((item) => ["start_date","study_language"].includes(item.factKind));
    if (startFacts.length) {
      const startStatus = startFacts.some((item) => item.status === "unknown") ? "unknown" :
        startFacts.every((item) => item.status === "match") ? "match" : "partial";
      const startPoints = startStatus === "match" ? 10 : startStatus === "partial" ? 7 : null;
      addPreference("start", "موعد البداية واللغة", 10, startStatus, startPoints,
        startFacts.map((item) => `${item.label}: ${item.reason}`).join(" "), {
          structured: true,
          factStatus: startFacts.some((item) => item.factStatus === "expected") ? "expected" :
            startFacts.some((item) => item.factStatus === "unknown") ? "unknown" : "confirmed",
          sources: startFacts.map((item) => ({
            label: item.label, sourceUrl: item.sourceUrl, sourceCheckedAt: item.sourceCheckedAt,
          })),
        });
    } else {
      addPreference("start", "موعد البداية واللغة", 10, "unknown", null,
        "لا توجد حقول منظمة لموعد بداية الدراسة أو لغة البرنامج في البيانات العامة الحالية.");
      unknowns.push("موعد بداية الدراسة ولغة البرنامج");
    }
    for (const item of factComponents.filter((fact) => fact.category === "preference" && !["start_date","study_language"].includes(fact.factKind))) {
      preference.push({ ...item, weight: 0, points: null });
      if (item.status === "unknown") unknowns.push(item.label);
    }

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
      facts: {
        available: facts.length > 0,
        state: opts.factsState || (facts.length ? "loaded" : "none"),
        total: facts.length,
        components: factComponents,
        counts: {
          confirmed: facts.filter((fact) => fact.status === "confirmed").length,
          expected: facts.filter((fact) => fact.status === "expected").length,
          unknown: facts.filter((fact) => fact.status === "unknown").length,
          conflict: facts.filter((fact) => fact.status === "conflict").length,
        },
        confirmedConflicts: factComponents.filter((item) => item.category === "eligibility" && item.factStatus === "confirmed" && item.status === "conflict").length,
        unknownComponents: factComponents.filter((item) => item.status === "unknown").length,
        sourceCheckedAt: facts.map((fact) => fact.source_checked_at).sort().slice(-1)[0] || "",
      },
      summary: [
        eligibilityStatus === "conflict" ? "الأهلية الصريحة: يوجد تعارض منظم يحتاج مراجعة قبل الاعتماد على المنحة." :
          eligibilityStatus === "unknown" ? `الأهلية الصريحة: لا تعارض مؤكد، لكن ${eligibilityUnknown} بندًا غير محسوم من البيانات المنظمة.` :
            "الأهلية الصريحة: البنود المنظمة المتاحة مطابقة، وده مش ضمان قبول.",
        preferenceScore === null ? "ملاءمة التفضيلات: لا توجد تفضيلات كافية للحساب." :
          `ملاءمة التفضيلات: ${preferenceScore}% من البنود المعروفة فقط، وتغطية الحساب ${preferenceCoverage}%.`,
        readinessScore === null ? "جاهزية المستندات: لم تحدد حالة المستندات المطلوبة بعد." :
          `جاهزية المستندات: ${readinessScore}% من ${knownDocs} مستندًا حددت حالته، وتغطية القائمة ${readinessCoverage}%.`,
        facts.length ? `الحقائق المنظمة: ${facts.length} حقيقة (${facts.filter((fact) => fact.status === "confirmed").length} مؤكدة، ${facts.filter((fact) => fact.status === "expected").length} متوقعة، ${facts.filter((fact) => fact.status === "unknown").length} غير محسومة، ${facts.filter((fact) => fact.status === "conflict").length} متعارضة في المصدر)، آخر فحص ${facts.map((fact) => fact.source_checked_at).sort().slice(-1)[0]}.` :
          opts.factsState === "failed" ? "تعذر تحميل الحقائق المنظمة؛ التقييم الحالي يعتمد على القواعد العامة فقط." : "لا حقائق منظمة منشورة لهذه المنحة بعد.",
        uniqueUnknowns.length ? `غير المحسوم: ${uniqueUnknowns.slice(0, 6).join("، ")}${uniqueUnknowns.length > 6 ? "…" : ""}.` :
          "لا بنود مجهولة في هذا التقييم المنظم، مع بقاء المصدر الرسمي هو الحكم.",
      ],
    };
  }

  const api = {
    TARGET_LEVELS, CURRENT_STATUSES, FUNDING_PREFERENCES, GRADE_SCALES,
    ENGLISH_LEVELS, LANGUAGE_CERTIFICATES, DOCUMENT_TAGS, DOCUMENT_STATES,
    normalize, canonicalNationality, gradePercent, sanitizeProfile,
    validateProfile, completeness, assessScholarship, evaluateFact, sanitizeFacts, FACT_LABELS,
  };
  global.RADAR_PROFILE_MODEL = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
