/* ==========================================================================
   LIFE OS — config.js
   Paste your Supabase publishable (anon) key below.
   Find it in: Supabase Dashboard → Project Settings → API Keys.
   The publishable/anon key is safe to ship in a public site: Row Level
   Security on your tables is what protects the data.
   ========================================================================== */

const SUPABASE_URL = "https://xdosceagnfbfkjuxghac.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_Cz3Xvrw2DzZELbIr9CkszQ_yrUFjCIl";

/* True once a real key has been pasted in. app.js shows the
   [ SYSTEM SETUP ] banner and holds the login screen while this is false. */
const LIFE_OS_CONFIG_READY =
  typeof SUPABASE_ANON_KEY === "string" &&
  SUPABASE_ANON_KEY.trim().length > 20 &&
  !SUPABASE_ANON_KEY.includes("PASTE_YOUR");
