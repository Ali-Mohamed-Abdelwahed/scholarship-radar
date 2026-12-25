"use strict";
/* Shared shell: old-hash redirects, current-page state, account chip.
   Auth hashes from Supabase (access_token/type=recovery etc.) are never
   treated as legacy navigation hashes. */
(function () {
  const legacy = { "#scholarships": "scholarships.html", "#compare": "compare.html", "#account": "account.html" };
  const hash = window.location.hash || "";
  const isAuthHash = /(?:^#|&)access_token=|(?:^#|&)refresh_token=|(?:^#|&)type=(?:recovery|signup|magiclink|invite)|(?:^#|&)error(?:_code|_description)?=/.test(hash);
  if (!isAuthHash && legacy[hash]) {
    window.location.replace(legacy[hash] + window.location.search);
    return;
  }

  const page = document.body?.dataset.page || "";
  // Sticky compare header follows the real wrapped header height (long
  // signed-in email can wrap it), instead of a fragile breakpoint guess.
  // CSS breakpoint values remain the no-JS / pre-measure fallback.
  const header = document.querySelector(".topbar,.mini-header");
  const syncHeaderHeight = () => {
    if (!header) return;
    const height = Math.ceil(header.getBoundingClientRect().height);
    if (height > 0) document.documentElement.style.setProperty("--radar-header-height", `${height + 1}px`);
  };
  syncHeaderHeight();
  if (header && "ResizeObserver" in window) new ResizeObserver(syncHeaderHeight).observe(header);
  window.addEventListener("resize", syncHeaderHeight, { passive: true });
  for (const link of document.querySelectorAll("[data-nav]")) {
    const current = link.dataset.nav === page || (page === "account" && link.dataset.nav === "profile" && link.closest(".bottom-nav"));
    link.classList.toggle("is-current", current);
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }

  const authBox = document.getElementById("authBox");
  if (!authBox) return;
  const paint = (user) => {
    authBox.replaceChildren();
    const link = document.createElement("a");
    link.className = "auth-chip-link";
    link.href = "account.html";
    link.textContent = user?.email || "تسجيل الدخول";
    link.title = user?.email || "تسجيل الدخول"; if(page==="account"){link.setAttribute("aria-current","page");link.classList.add("is-current");}
    authBox.append(link);
    syncHeaderHeight();
  };
  paint(null); // never leave account state blank if CDN/session is slow
  const sb = typeof window.getRadarSupabaseClient === "function" ? window.getRadarSupabaseClient() : null;
  if (!sb) return;
  let ownerCheckSeq = 0;
  let ownerCheckIdentity = undefined; // dedupe getSession + INITIAL_SESSION
  const paintOwnerLink = async (user) => {
    const identity = user?.id || null;
    if (identity === ownerCheckIdentity) return;
    ownerCheckIdentity = identity;
    const seq = ++ownerCheckSeq;
    document.querySelectorAll("[data-owner-link]").forEach((node) => node.remove());
    if (!user) return;
    try {
      // SQL 07: reveals only the signed-in user's own owner role/AAL.
      // Missing RPC (before 07) or non-owner => no link anywhere.
      const { data, error } = await sb.rpc("owner_access_status");
      if (error && seq === ownerCheckSeq) ownerCheckIdentity = undefined; // allow a later auth event to retry
      if (seq !== ownerCheckSeq || error || !data?.is_owner_role) return;
      const makeLink = () => {
        const link = document.createElement("a");
        link.href = "owner.html";
        link.textContent = "المالك";
        link.dataset.nav = "owner";
        link.dataset.ownerLink = "true";
        if (page === "owner") {
          link.classList.add("is-current");
          link.setAttribute("aria-current", "page");
        }
        return link;
      };
      document.querySelectorAll("header nav").forEach((nav) => nav.append(makeLink()));
      document.querySelectorAll(".footer-info").forEach((nav) => nav.append(makeLink()));
    } catch {
      if (seq === ownerCheckSeq) ownerCheckIdentity = undefined;
      // Owner link stays hidden; owner.html itself still fails closed.
    }
  };
  const paintSession = (user) => {
    paint(user);
    paintOwnerLink(user);
  };
  sb.auth.getSession().then(({ data, error }) => {
    if (error) { paint(null); authBox.querySelector("a").textContent="حسابي"; paintOwnerLink(null); return; }
    paintSession(data?.session?.user || null);
  }).catch(() => { paint(null); authBox.querySelector("a").textContent="حسابي"; paintOwnerLink(null); });
  sb.auth.onAuthStateChange((_event, session) => paintSession(session?.user || null));
})();
