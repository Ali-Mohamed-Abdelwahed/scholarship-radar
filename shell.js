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
  for (const link of document.querySelectorAll("[data-nav]")) {
    const current = link.dataset.nav === page;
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
  };
  paint(null); // never leave account state blank if CDN/session is slow
  const cfg = window.RADAR_CONFIG || {};
  const configured = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey &&
    !String(cfg.supabaseAnonKey).startsWith("REPLACE_") && window.supabase &&
    typeof window.supabase.createClient === "function");
  if (!configured) return;
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  let ownerCheckSeq = 0;
  const paintOwnerLink = async (user) => {
    const seq = ++ownerCheckSeq;
    document.querySelectorAll("[data-owner-link]").forEach((node) => node.remove());
    if (!user) return;
    try {
      // SQL 07: reveals only the signed-in user's own owner role/AAL.
      // Missing RPC (before 07) or non-owner => no link anywhere.
      const { data, error } = await sb.rpc("owner_access_status");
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
