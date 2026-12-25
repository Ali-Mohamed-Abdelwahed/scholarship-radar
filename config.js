window.RADAR_CONFIG = {
  supabaseUrl: "https://ztyrzvubfzlkkuajcmwe.supabase.co",
  // Replace with the project's anon / publishable key only. Never put service_role here.
  supabaseAnonKey: "sb_publishable_mtRKH52u3uAthBAbVD7F4Q_IpXVC5FT"
};

/* One shared Supabase client for every page. Creating a second client with
   the same storage key causes duplicate auth listeners and refresh races. */
window.RADAR_SB = null;
window.getRadarSupabaseClient = function getRadarSupabaseClient() {
  if (window.RADAR_SB) return window.RADAR_SB;
  const cfg = window.RADAR_CONFIG || {};
  const configured = Boolean(
    cfg.supabaseUrl &&
    cfg.supabaseAnonKey &&
    !String(cfg.supabaseAnonKey).startsWith("REPLACE_") &&
    window.supabase &&
    typeof window.supabase.createClient === "function"
  );
  if (!configured) return null;
  window.RADAR_SB = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  return window.RADAR_SB;
};
