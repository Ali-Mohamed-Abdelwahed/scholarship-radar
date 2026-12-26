"use strict";
/* Shared shell: legacy redirects, current-page state, compact account menu.
   Auth hashes from Supabase are never treated as legacy navigation hashes.
   Visual tokens live in styles.css (:root --radar-*), so a later approved
   visual concept can retune colour/layers without changing this logic. */
(function () {
  const path = window.location.pathname.split("/").pop() || "index.html";
  const hash = window.location.hash || "";
  const isAuthHash = /(?:^#|&)access_token=|(?:^#|&)refresh_token=|(?:^#|&)type=(?:recovery|signup|magiclink|invite)|(?:^#|&)error(?:_code|_description)?=/.test(hash);
  if (!isAuthHash) {
    const legacy = { "#scholarships": "scholarships.html", "#compare": "compare.html", "#account": "account.html" };
    if (path === "account.html" && hash === "#profile") {
      window.location.replace("profile.html" + window.location.search);
      return;
    }
    if ((path === "index.html" || path === "") && hash === "#about") {
      window.location.replace("about.html" + window.location.search);
      return;
    }
    if (legacy[hash]) {
      window.location.replace(legacy[hash] + window.location.search);
      return;
    }
  }

  const page = document.body?.dataset.page || "";
  const header = document.querySelector(".site-header,.topbar,.mini-header");
  const syncHeaderHeight = () => {
    if (!header) return;
    const height = Math.ceil(header.getBoundingClientRect().height);
    if (height > 0) document.documentElement.style.setProperty("--radar-header-height", `${height + 1}px`);
  };
  syncHeaderHeight();
  if (header && "ResizeObserver" in window) new ResizeObserver(syncHeaderHeight).observe(header);
  window.addEventListener("resize", syncHeaderHeight, { passive: true });

  const navPage = page === "scholarship" ? "scholarships" : page;
  for (const link of document.querySelectorAll("[data-nav]")) {
    const current = link.dataset.nav === navPage;
    link.classList.toggle("is-current", current);
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }

  const authBox = document.getElementById("authBox");
  const sb = typeof window.getRadarSupabaseClient === "function" ? window.getRadarSupabaseClient() : null;
  let currentUser = null;
  let isOwner = false;
  let ownerCheckSeq = 0;
  let ownerCheckIdentity = undefined; // dedupe getSession + INITIAL_SESSION

  function toast(message, tone = "success") {
    let region = document.querySelector(".toast-region");
    if (!region) {
      region = el("div", "toast-region");
      region.setAttribute("aria-live", "polite");
      region.setAttribute("aria-atomic", "true");
      document.body.append(region);
    }
    const safeMessage = String(message || "").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "البريد");
    const node = el("div", `toast toast-${tone}`, safeMessage);
    node.setAttribute("role", tone === "error" ? "alert" : "status");
    region.replaceChildren(node);
    window.requestAnimationFrame(() => node.classList.add("is-visible"));
    window.setTimeout(() => {
      node.classList.remove("is-visible");
      window.setTimeout(() => node.remove(), 240);
    }, 3400);
    return node;
  }
  function confirmDialog({ title, body, confirmText = "تأكيد", cancelText = "إلغاء", danger = false } = {}) {
    return new Promise((resolve) => {
      const dialog = el("dialog", "confirm-dialog");
      const heading = el("h2", "", title || "تأكيد الإجراء");
      heading.id = "confirmDialogTitle";
      const text = el("p", "", body || "");
      const actions = el("div", "confirm-dialog-actions");
      const cancel = el("button", "btn btn-ghost", cancelText); cancel.type = "button";
      const confirm = el("button", danger ? "btn danger-btn" : "btn btn-gold", confirmText); confirm.type = "button";
      actions.append(cancel, confirm);
      dialog.append(heading, text, actions);
      dialog.setAttribute("aria-labelledby", heading.id);
      document.body.append(dialog);
      const opener = document.activeElement;
      const finish = (value) => {
        if (dialog.open) dialog.close();
        dialog.remove();
        if (opener?.isConnected) opener.focus();
        resolve(value);
      };
      cancel.addEventListener("click", () => finish(false));
      confirm.addEventListener("click", () => finish(true));
      dialog.addEventListener("cancel", (event) => { event.preventDefault(); finish(false); });
      dialog.addEventListener("click", (event) => { if (event.target === dialog) finish(false); });
      if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", "");
      cancel.focus();
    });
  }
  window.RadarUI = { toast, confirmDialog };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  };

  async function copyText(text, statusNode, button) {
    const done = (ok) => {
      if (statusNode) statusNode.textContent = ok ? "اتنسخ الإيميل." : "تعذر النسخ تلقائيًا؛ حدّد الإيميل وانسخه يدويًا.";
      toast(ok ? "اتنسخ الإيميل ✓" : "تعذر النسخ التلقائي", ok ? "success" : "error");
      if (button) {
        const old = button.dataset.copyLabel || button.textContent;
        button.dataset.copyLabel = old;
        button.textContent = ok ? "اتنسخ ✓" : old;
        window.setTimeout(() => { if (button.isConnected) button.textContent = old; }, 1800);
      }
    };
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement("textarea");
        area.value = text; area.setAttribute("readonly", "");
        area.style.position = "fixed"; area.style.opacity = "0";
        document.body.append(area); area.select();
        const ok = document.execCommand("copy");
        area.remove();
        if (!ok) throw new Error("copy unavailable");
      }
      done(true);
    } catch { done(false); }
  }

  // Copy buttons outside the account menu (About feedback email).
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-copy-text]");
    if (!button || button.closest("#authBox")) return;
    const status = button.dataset.copyStatus ? document.getElementById(button.dataset.copyStatus) : null;
    copyText(button.dataset.copyText || "", status, button);
  });

  function closeMenu(returnFocus = false) {
    const panel = authBox?.querySelector(".account-menu-panel");
    const button = authBox?.querySelector(".account-menu-btn");
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    button?.setAttribute("aria-expanded", "false");
    if (returnFocus) button?.focus();
  }

  function paintOwnerFooter() {
    document.querySelectorAll("[data-owner-footer-link]").forEach((node) => node.remove());
    if (!isOwner || !currentUser) return;
    document.querySelectorAll(".footer-info").forEach((nav) => {
      const link = el("a", "", "المالك");
      link.href = "owner.html";
      link.dataset.ownerFooterLink = "true";
      if (page === "owner") link.setAttribute("aria-current", "page");
      nav.append(link);
    });
  }

  function paint(user) {
    currentUser = user || null;
    if (!authBox) { paintOwnerFooter(); return; }
    const wasOpen = Boolean(authBox.querySelector(".account-menu-panel:not([hidden])"));
    authBox.replaceChildren();
    if (!currentUser) {
      const link = el("a", "account-login-btn", "تسجيل الدخول");
      link.href = "account.html";
      if (page === "account") { link.classList.add("is-current"); link.setAttribute("aria-current", "page"); }
      authBox.append(link);
      paintOwnerFooter();
      syncHeaderHeight();
      return;
    }
    const email = currentUser.email || "حسابك";
    const wrap = el("div", "account-menu");
    const button = el("button", "account-menu-btn");
    button.type = "button";
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", wasOpen ? "true" : "false");
    button.setAttribute("aria-controls", "accountMenuPanel");
    button.setAttribute("aria-label", `قائمة الحساب: ${email}`);
    const avatar = el("span", "account-avatar", (email.trim()[0] || "ح").toUpperCase());
    avatar.setAttribute("aria-hidden", "true");
    const label = el("span", "account-menu-label", "حسابي");
    const chevron = el("span", "account-chevron", "▾");
    chevron.setAttribute("aria-hidden", "true");
    button.append(avatar, label, chevron);

    const panel = el("div", "account-menu-panel");
    panel.id = "accountMenuPanel";
    panel.setAttribute("role", "menu");
    panel.setAttribute("aria-label", "قائمة الحساب");
    panel.hidden = !wasOpen;

    const identity = el("div", "account-menu-identity");
    identity.append(el("small", "", "مسجل الدخول بـ"));
    const emailNode = el("strong", "account-menu-email", email);
    emailNode.dir = "ltr";
    identity.append(emailNode);
    panel.append(identity);

    const copy = el("button", "account-menu-item account-copy-btn", "انسخ الإيميل");
    copy.type = "button";
    copy.setAttribute("role", "menuitem");
    copy.dataset.copyText = email;
    panel.append(copy);
    const status = el("p", "account-menu-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    panel.append(status);


    const profile = el("a", "account-menu-item", "ملفي الدراسي");
    profile.href = "profile.html"; profile.setAttribute("role", "menuitem");
    if (page === "profile") profile.setAttribute("aria-current", "page");
    panel.append(profile);

    const account = el("a", "account-menu-item", "حسابي والأمان والبيانات");
    account.href = "account.html"; account.setAttribute("role", "menuitem");
    if (page === "account") account.setAttribute("aria-current", "page");
    panel.append(account);

    if (isOwner) {
      const owner = el("a", "account-menu-item account-owner-link", "لوحة المالك");
      owner.href = "owner.html"; owner.setAttribute("role", "menuitem");
      owner.dataset.ownerLink = "true";
      if (page === "owner") owner.setAttribute("aria-current", "page");
      panel.append(owner);
    }

    const logout = el("button", "account-menu-item account-logout-btn", "تسجيل الخروج");
    logout.type = "button";
    logout.setAttribute("role", "menuitem");
    panel.append(logout);

    wrap.append(button, panel);
    authBox.append(wrap);
    paintOwnerFooter();
    syncHeaderHeight();
  }

  // app.js calls this instead of painting a raw email chip, so the menu
  // survives auth re-renders on catalog/profile/account pages.
  window.renderRadarAccountMenu = (user) => paint(user || null);

  if (authBox) {
    authBox.addEventListener("click", async (event) => {
      const menuButton = event.target.closest?.(".account-menu-btn");
      if (menuButton) {
        const panel = authBox.querySelector(".account-menu-panel");
        const open = panel.hidden;
        panel.hidden = !open;
        menuButton.setAttribute("aria-expanded", String(open));
        if (open) panel.querySelector(".account-menu-item")?.focus();
        return;
      }
      const copy = event.target.closest?.(".account-copy-btn");
      if (copy) {
        copyText(copy.dataset.copyText || "", authBox.querySelector(".account-menu-status"), copy);
        return;
      }
      const logout = event.target.closest?.(".account-logout-btn");
      if (logout) {
        if (!sb) return;
        logout.disabled = true;
        logout.textContent = "جارٍ تسجيل الخروج…";
        try {
          const { error } = await sb.auth.signOut();
          if (error) throw error;
          isOwner = false;
          ownerCheckIdentity = null;
          paint(null);
          if (page === "owner") window.location.href = "account.html";
        } catch {
          const status = authBox.querySelector(".account-menu-status");
          if (status) status.textContent = "تعذر تسجيل الخروج الآن. حاول مرة أخرى.";
          logout.disabled = false;
          logout.textContent = "تسجيل الخروج";
        }
        return;
      }
      if (event.target.closest?.(".account-menu-item")) closeMenu(false);
    });
    authBox.addEventListener("keydown", (event) => {
      const panel = authBox.querySelector(".account-menu-panel");
      if (!panel || panel.hidden) {
        if ((event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") &&
            event.target.closest?.(".account-menu-btn")) {
          event.preventDefault();
          authBox.querySelector(".account-menu-btn")?.click();
        }
        return;
      }
      const items = [...panel.querySelectorAll(".account-menu-item:not(:disabled)")];
      const index = items.indexOf(document.activeElement);
      if (event.key === "Escape") { event.preventDefault(); closeMenu(true); }
      else if (event.key === "ArrowDown") { event.preventDefault(); items[(index + 1) % items.length]?.focus(); }
      else if (event.key === "ArrowUp") { event.preventDefault(); items[(index - 1 + items.length) % items.length]?.focus(); }
      else if (event.key === "Home") { event.preventDefault(); items[0]?.focus(); }
      else if (event.key === "End") { event.preventDefault(); items[items.length - 1]?.focus(); }
      else if (event.key === "Tab") closeMenu(false);
    });
    document.addEventListener("click", (event) => {
      if (!authBox.contains(event.target)) closeMenu(false);
    });
  }

  async function paintOwnerLink(user) {
    const identity = user?.id || null;
    if (identity === ownerCheckIdentity) return;
    ownerCheckIdentity = identity;
    const seq = ++ownerCheckSeq;
    isOwner = false;
    if (!user || !sb) { paint(user || null); return; }
    try {
      // Reveals only the signed-in user's own owner role/AAL.
      const { data, error } = await sb.rpc("owner_access_status");
      if (seq !== ownerCheckSeq) return;
      if (error) ownerCheckIdentity = undefined; // allow a later auth event to retry
      isOwner = Boolean(!error && data?.is_owner_role);
    } catch {
      if (seq !== ownerCheckSeq) return;
      ownerCheckIdentity = undefined;
      isOwner = false;
    }
    if (seq === ownerCheckSeq) paint(currentUser);
  }

  const paintSession = (user) => {
    paint(user || null);
    paintOwnerLink(user || null);
  };

  paint(null); // never leave account state blank if CDN/session is slow
  if (!sb) return;
  sb.auth.getSession().then(({ data, error }) => {
    if (error) { paintSession(null); return; }
    paintSession(data?.session?.user || null);
  }).catch(() => paintSession(null));
  sb.auth.onAuthStateChange((_event, session) => paintSession(session?.user || null));

  // Living motion, bounded: reveal once on entry, pause radar off-screen/hidden.
  // No-JS and reduced-motion users always see content immediately.
  const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const revealTargets = document.querySelectorAll(
    ".nearest,.home-section-head,.trust-strip div,.how,.steps li,.about-teaser,.feedback-teaser,.page-hero,.card"
  );
  if (!prefersReducedMotion && "IntersectionObserver" in window && revealTargets.length) {
    document.documentElement.classList.add("js-motion");
    revealTargets.forEach((node, index) => {
      node.dataset.reveal = "";
      node.style.setProperty("--reveal-delay", `${Math.min(index % 4, 3) * 55}ms`);
    });
    const revealObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-visible");
        revealObserver.unobserve(entry.target);
      }
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });
    revealTargets.forEach((node) => revealObserver.observe(node));
    // Safety: never leave content hidden if observation is interrupted.
    window.setTimeout(() => revealTargets.forEach((node) => node.classList.add("is-visible")), 3500);
  }
  const radar = document.querySelector(".radar");
  if (radar && "IntersectionObserver" in window) {
    new IntersectionObserver((entries) => {
      for (const entry of entries) radar.classList.toggle("is-offscreen", !entry.isIntersecting);
    }, { threshold: 0.05 }).observe(radar);
  }
  document.addEventListener("visibilitychange", () => {
    document.body.classList.toggle("is-hidden", document.hidden);
  });

})();
