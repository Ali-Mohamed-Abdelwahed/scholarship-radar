"use strict";

/* Shared, dependency-free logic for Arabic search, profile readiness and
   Arabic funding labels. Loaded before app.js / compare.js / scholarship.js.
   It never invents scholarship facts: unknown structured values stay
   explicitly unknown and detailed amounts remain in the official source. */
(function (global) {
  function normalizeSearchText(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[إأآٱ]/g, "ا")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/ی/g, "ي")
      .replace(/ک/g, "ك")
      .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
      .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
      .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const SYNONYM_GROUPS = [
    ["زراعه", "زراعي", "زراعيه", "علوم زراعيه", "agriculture", "agricultural", "agronomy"],
    ["غذاء", "اغذيه", "غذائيه", "علوم الاغذيه", "علوم اغذيه", "علوم غذائيه", "food", "food science", "food technology"],
    ["ماجستير", "ماستر", "master", "masters", "msc", "ms"],
    ["دكتوراه", "phd", "doctorate", "doctoral"],
    ["بكالوريوس", "bachelor", "undergraduate", "bsc", "ba"],
    ["هندسه", "engineering", "engineer"],
    ["حاسوب", "كمبيوتر", "برمجه", "computer", "computing", "software"],
    ["ذكاء اصطناعي", "artificial intelligence", "machine learning"],
    ["بيانات", "علم البيانات", "data", "data science"],
    ["طب", "طبي", "medicine", "medical"],
    ["صحه", "صحه عامه", "health", "public health"],
    ["اداره اعمال", "اداره", "business", "management", "mba"],
    ["قانون", "law", "legal"],
    ["تربيه", "تعليم", "education"],
    ["بيئه", "مناخ", "environment", "environmental", "climate"],
    ["اقتصاد", "economics", "economic"],
    ["تمويل كامل", "fully funded", "full funding"],
    ["تمويل جزئي", "partial funding", "partial"],
    // Countries present in the current catalog and likely Arabic queries.
    ["المانيا", "الماني", "المانيه", "germany", "german", "deutschland"],
    ["ايطاليا", "ايطالي", "italy", "italian"],
    ["اليابان", "يابان", "japan", "japanese"],
    ["الصين", "صين", "china", "chinese"],
    ["تركيا", "turkey", "turkiye", "turkish"],
    ["المجر", "hungary", "hungarian"],
    ["رومانيا", "romania", "romanian"],
    ["صربيا", "serbia", "serbian"],
    ["تشيلي", "chile", "chilean"],
    ["روسيا", "russia", "russian"],
    ["بريطانيا", "المملكه المتحده", "united kingdom", "uk", "britain", "british"],
    ["امريكا", "الولايات المتحده", "usa", "united states", "america", "american"],
    ["هولندا", "netherlands", "dutch", "holland"],
    ["بلجيكا", "belgium", "belgian"],
    ["كندا", "canada", "canadian"],
    ["استراليا", "australia", "australian"],
    ["فرنسا", "france", "french"],
    ["اسبانيا", "spain", "spanish"],
    ["السويد", "sweden", "swedish"],
    ["النرويج", "norway", "norwegian"],
    ["الدنمارك", "denmark", "danish"],
    ["فنلندا", "finland", "finnish"],
    ["ايرلندا", "ireland", "irish"],
    ["نيوزيلندا", "new zealand"],
    ["كوريا الجنوبيه", "كوريا", "south korea", "korea", "korean"],
    ["السعوديه", "saudi arabia", "saudi"],
    ["قطر", "qatar"],
    ["الامارات", "uae", "emirates", "united arab emirates"],
    ["الكويت", "kuwait"],
    ["بولندا", "poland", "polish"],
    ["النمسا", "austria", "austrian"],
    ["سويسرا", "switzerland", "swiss"],
    ["تايلاند", "thailand", "thai"],
    ["ماليزيا", "malaysia", "malaysian"],
    ["اندونيسيا", "indonesia", "indonesian"],
    ["الهند", "india", "indian"],
    ["باكستان", "pakistan", "pakistani"],
    ["بروناي", "brunei"],
    ["تايوان", "taiwan"],
    ["سنغافوره", "singapore"],
    ["جنوب افريقيا", "south africa"],
    ["مصر", "مصري", "مصريه", "egypt", "egyptian"],
  ].map((group) => [...new Set(group.map(normalizeSearchText).filter(Boolean))]);

  function phrasePresent(haystack, phrase) {
    if (!haystack || !phrase) return false;
    return ` ${haystack} `.includes(` ${phrase} `);
  }

  function conceptsIn(text) {
    const normalized = normalizeSearchText(text);
    const found = [];
    SYNONYM_GROUPS.forEach((group, index) => {
      const terms = [...group].sort((a, b) => b.length - a.length);
      if (terms.some((term) => phrasePresent(normalized, term))) found.push(index);
    });
    return found;
  }

  // Bounded memo: the same haystack is expanded several times per render
  // (advanced filters + quick filter + query). Keys are the raw input
  // strings, so a changed scholarship can never serve stale text.
  const expandedSearchCache = new Map();
  function expandedSearchText(value) {
    const key = String(value || "");
    const hit = expandedSearchCache.get(key);
    if (hit !== undefined) return hit;
    const base = normalizeSearchText(value);
    const additions = [];
    for (const index of conceptsIn(base)) additions.push(...SYNONYM_GROUPS[index]);
    const result = normalizeSearchText(`${base} ${additions.join(" ")}`);
    if (expandedSearchCache.size >= 500) expandedSearchCache.clear();
    expandedSearchCache.set(key, result);
    return result;
  }

  // Editorial negation must not become a positive search match. Remove only
  // explicit negated clauses from free-text fields/notes; structured fields
  // (name, level, country) and positive clauses stay searchable. The root
  // data cleanup remains a separate gate: notes belong outside fields.
  function stripNegatedClauses(value) {
    return String(value || "")
      .split(/(?<=[.;؛\n])\s+/)
      .map((clause) => clause
        .replace(/\b[^,;؛]*\bnot\s+(?:an?\s+|the\s+)?[^,;؛]*/gi, " ")
        .replace(/\bno\s+(?:agriculture|food|engineering|medicine|law|business)\b[^,;؛]*/gi, " ")
        .replace(/(?:ليست|ليس|غير\s+مدرج(?:ة)?|غير\s+مشمول(?:ة)?|لا\s+يشمل|لا\s+تتضمن)[^,;؛]*/g, " "))
      .join(" ");
  }

  const scholarshipTextCache = new WeakMap();
  function scholarshipSearchText(scholarship) {
    const s = scholarship || {};
    // Identity alone is not enough: validate against the source fields so
    // an in-place mutation can never serve stale search text.
    const sourceKey = [s.name, s.slug, s.provider, s.country, s.level,
      s.funding_type, s.funding_coverage, s.fields, s.search_aliases,
      s.public_notes].join("\u0000");
    if (scholarship && typeof scholarship === "object") {
      const hit = scholarshipTextCache.get(scholarship);
      if (hit && hit.key === sourceKey) return hit.result;
    }
    const levelLabels = [
      matchesLevel(s.level, "master") ? "ماجستير" : "",
      matchesLevel(s.level, "phd") ? "دكتوراه" : "",
      matchesLevel(s.level, "bachelor") ? "بكالوريوس" : "",
    ].filter(Boolean).join(" ");
    const result = expandedSearchText([
      s.name, s.slug, s.provider, s.country, s.level, levelLabels,
      stripNegatedClauses(s.fields),
      s.funding_type, fundingArabic(s).typeLabel, s.funding_coverage,
      stripNegatedClauses(s.search_aliases),
      stripNegatedClauses(s.public_notes),
    ].filter(Boolean).join(" "));
    if (scholarship && typeof scholarship === "object") scholarshipTextCache.set(scholarship, { key: sourceKey, result });
    return result;
  }

  // Degree matching reads the structured level field only. In particular,
  // "graduate" or "ma" inside a scholarship name can never imply a master,
  // while a level value of MA/MS/MSc still can.
  function matchesLevel(levelValue, target) {
    const level = ` ${normalizeSearchText(levelValue)} `;
    if (!level.trim() || !target) return false;
    if (target === "master") {
      return /\b(master|masters|msc|ms|ma|m sc|m a)\b/.test(level) ||
        level.includes(" ماجستير ") || level.includes(" ماستر ");
    }
    if (target === "phd") {
      return /\b(phd|doctorate|doctoral|doctor)\b/.test(level) ||
        level.includes(" دكتوراه ");
    }
    if (target === "bachelor") {
      return /\b(bachelor|bachelors|undergraduate|bsc|ba|b sc|b a)\b/.test(level) ||
        level.includes(" بكالوريوس ");
    }
    return false;
  }

  // The query side (concepts + uncovered tokens) is a pure function of the
  // normalized query, yet it was recomputed for every scholarship. Cache it
  // bounded; results are identical by construction.
  const preparedQueryCache = new Map();
  function preparedQuery(query) {
    const hit = preparedQueryCache.get(query);
    if (hit) return hit;
    const queryConcepts = conceptsIn(query);
    let remainder = ` ${query} `;
    const covered = queryConcepts
      .flatMap((index) => SYNONYM_GROUPS[index])
      .sort((a, b) => b.length - a.length);
    for (const term of covered) {
      remainder = remainder.split(` ${term} `).join(" ");
    }
    const prepared = {
      queryConcepts,
      tokens: normalizeSearchText(remainder).split(" ").filter(Boolean),
    };
    if (preparedQueryCache.size >= 64) preparedQueryCache.clear();
    preparedQueryCache.set(query, prepared);
    return prepared;
  }

  function matchesSearchText(haystackValue, queryValue) {
    const query = normalizeSearchText(queryValue);
    if (!query) return true;
    const haystack = expandedSearchText(haystackValue);
    const { queryConcepts, tokens } = preparedQuery(query);
    for (const index of queryConcepts) {
      if (!SYNONYM_GROUPS[index].some((term) => phrasePresent(haystack, term))) return false;
    }
    return tokens.every((token) => haystack.includes(token));
  }

  function matchesScholarshipSearch(scholarship, query) {
    return matchesSearchText(scholarshipSearchText(scholarship), query);
  }

  const PROFILE_KEYS = [
    "target_level", "specialization", "grade_pct", "english_level",
    "graduation_year", "age", "nationality",
  ];

  function profileReadiness(profile) {
    const p = profile && typeof profile === "object" ? profile : {};
    const completedKeys = PROFILE_KEYS.filter((key) =>
      p[key] !== undefined && p[key] !== null && String(p[key]).trim() !== "");
    const hasTarget = Boolean(String(p.target_level || "").trim());
    const hasSpecialization = Boolean(String(p.specialization || "").trim());
    const completed = completedKeys.length;
    // A percentage needs the two fields that actually drive level/field fit,
    // plus at least two more profile facts. Otherwise show no score at all.
    const sufficient = hasTarget && hasSpecialization && completed >= 4;
    const missing = [];
    if (!hasTarget) missing.push("المستوى المستهدف");
    if (!hasSpecialization) missing.push("التخصص");
    if (completed < 4) missing.push(`${4 - completed} من معلومات ملفك الإضافية (${completed}/7 حاليًا)`);
    return {
      completed,
      total: PROFILE_KEYS.length,
      hasTarget,
      hasSpecialization,
      sufficient,
      missing,
      message: sufficient ? "" : "أكمل ملفك لترى توافقك",
    };
  }

  function effectiveCatalogView(explicitView, profileSufficient) {
    if (explicitView === "fit" || explicitView === "all") return explicitView;
    return profileSufficient ? "fit" : "all";
  }

  // Fit is an initial shortlist, never an eligibility verdict. A missing
  // cycle/deadline does not exclude; an explicit past deadline does.
  // "other" is intentionally unmeasured: never hide scholarships behind a
  // fit threshold whose level points are structurally zero. The catalog
  // shows all of them, compatibility-sorted, with an explicit notice.
  function classifyFit(input) {
    const value = input && typeof input === "object" ? input : {};
    if (!value.sufficient) return { fit: false, reasons: ["profile"] };
    const target = String(value.targetLevel || "");
    if (target === "other") {
      return { fit: true, reasons: [], unmeasuredLevel: true, showAllSorted: true };
    }
    const reasons = [];
    const deadlineMs = value.deadlineMs === null || value.deadlineMs === undefined || value.deadlineMs === "" ? NaN : Number(value.deadlineMs);
    const nowMs = Number.isFinite(Number(value.nowMs)) ? Number(value.nowMs) : Date.now();
    if (Number.isFinite(deadlineMs) && deadlineMs < nowMs) reasons.push("expired");
    if (["bachelor", "master", "phd"].includes(target) && !matchesLevel(value.level, target)) {
      reasons.push("level");
    }
    const score = Number(value.score);
    if (!Number.isFinite(score) || score < 50) reasons.push("low");
    return { fit: reasons.length === 0, reasons };
  }

  const FUNDING_TYPE_AR = {
    full: "تمويل كامل",
    tuition_plus: "الرسوم وأكثر",
    partial: "تمويل جزئي",
  };
  const COVERAGE_ROWS = [
    ["covers_tuition", "الرسوم الدراسية", "مغطاة", "مغطاة جزئيًا", "غير مغطاة"],
    ["covers_stipend", "الراتب أو بدل المعيشة الشهري", "مغطى", "مغطى جزئيًا", "غير مغطى"],
    ["covers_housing", "السكن", "مغطى", "مغطى جزئيًا", "غير مغطى"],
    ["covers_insurance", "التأمين", "مغطى", "مغطى جزئيًا", "غير مغطى"],
    ["covers_travel", "السفر", "مغطى", "مغطى جزئيًا", "غير مغطى"],
  ];

  function coverageState(value) {
    if (value === true || value === "yes") return "yes";
    if (value === "partial") return "partial";
    if (value === false || value === "no") return "no";
    return "unknown";
  }

  function fundingArabic(scholarship) {
    const s = scholarship || {};
    const typeLabel = FUNDING_TYPE_AR[s.funding_type] ||
      "نوع التمويل غير معلن في البيانات المنظمة";
    const rows = COVERAGE_ROWS.map(([key, label, yes, partial, no]) => {
      const state = coverageState(s[key]);
      const value = state === "yes" ? yes
        : state === "partial" ? partial
        : state === "no" ? no
        : "غير معلن في البيانات المنظمة؛ راجع المصدر الرسمي";
      return { key, label, state, value };
    });
    const covered = rows.filter((row) => row.state === "yes").map((row) => row.label);
    const partial = rows.filter((row) => row.state === "partial").map((row) => `${row.label} جزئيًا`);
    const notCovered = rows.filter((row) => row.state === "no").map((row) => row.label);
    const unknown = rows.filter((row) => row.state === "unknown").map((row) => row.label);
    const coveredText = [...covered, ...partial].join("، ");
    const summary = coveredText
      ? `${typeLabel} · يشمل: ${coveredText}`
      : `${typeLabel} · تفاصيل التغطية المنظمة غير معلنة؛ راجع المصدر الرسمي`;
    return {
      typeLabel,
      rows,
      covered,
      partial,
      notCovered,
      unknown,
      summary,
      notCoveredText: notCovered.length
        ? notCovered.join("، ")
        : "لا توجد بنود مسجلة صراحة كغير مغطاة في البيانات المنظمة؛ راجع المصدر الرسمي",
      durationText: "غير معلنة في البيانات المنظمة؛ راجع المصدر الرسمي",
      amountsText: "المبالغ التفصيلية في المصدر الرسمي، ولا نعرضها هنا كنص خام غير مترجم",
    };
  }


  const COUNTRY_AR = {
    germany:"ألمانيا", italy:"إيطاليا", japan:"اليابان", china:"الصين",
    turkey:"تركيا", turkiye:"تركيا", hungary:"المجر", romania:"رومانيا",
    serbia:"صربيا", chile:"تشيلي", russia:"روسيا", "united kingdom":"المملكة المتحدة",
    uk:"المملكة المتحدة", usa:"الولايات المتحدة", "united states":"الولايات المتحدة",
    netherlands:"هولندا", belgium:"بلجيكا", canada:"كندا", australia:"أستراليا",
    france:"فرنسا", spain:"إسبانيا", sweden:"السويد", norway:"النرويج",
    denmark:"الدنمارك", finland:"فنلندا", ireland:"أيرلندا", "new zealand":"نيوزيلندا",
    "south korea":"كوريا الجنوبية", korea:"كوريا الجنوبية", "saudi arabia":"السعودية",
    qatar:"قطر", uae:"الإمارات", emirates:"الإمارات", kuwait:"الكويت",
    poland:"بولندا", austria:"النمسا", switzerland:"سويسرا", thailand:"تايلاند",
    malaysia:"ماليزيا", indonesia:"إندونيسيا", india:"الهند", pakistan:"باكستان",
    brunei:"بروناي", taiwan:"تايوان", singapore:"سنغافورة", "south africa":"جنوب أفريقيا",
    egypt:"مصر", multiple:"دول متعددة", various:"دول متعددة", europe:"أوروبا",
    portugal: "البرتغال", estonia: "إستونيا", ghana: "غانا", lithuania: "ليتوانيا", croatia: "كرواتيا", mexico: "المكسيك", azerbaijan: "أذربيجان", slovakia: "سلوفاكيا", greece: "اليونان", kazakhstan: "كازاخستان",
  };
  function countryArabic(value) {
    if (!value) return "الدولة غير معلنة في البيانات المنظمة";
    const parts = String(value).split(/\s*[/،,]\s*/).filter(Boolean);
    if (parts.length > 1) {
      return parts.map((part) => countryArabic(part)).join(" / ");
    }
    const raw = String(value).trim().toLowerCase();
    if (raw === "türkiye" || raw === "turkiye" || raw === "turkey") return "تركيا";
    return COUNTRY_AR[normalizeSearchText(value)] || String(value);
  }
  function levelArabic(value) {
    const level = normalizeSearchText(value);
    if (!level) return "المستوى غير معلن في البيانات المنظمة";
    const labels = [];
    if (matchesLevel(value, "master")) labels.push("ماجستير");
    if (matchesLevel(value, "phd")) labels.push("دكتوراه");
    if (matchesLevel(value, "bachelor")) labels.push("بكالوريوس");
    return labels.length ? [...new Set(labels)].join(" / ") : String(value);
  }

  global.RADAR_CORE = {
    normalizeSearchText,
    expandedSearchText,
    scholarshipSearchText,
    matchesSearchText,
    matchesScholarshipSearch,
    matchesLevel,
    stripNegatedClauses,
    profileReadiness,
    effectiveCatalogView,
    classifyFit,
    fundingArabic,
    countryArabic,
    levelArabic,
    SYNONYM_GROUPS,
  };
})(typeof window !== "undefined" ? window : globalThis);
