/* ==========================================================================
   LIFE OS — app.js
   Personal RPG dashboard wired to Supabase (supabase-js v2 via CDN).
   Depends on globals from: supabase CDN, config.js, avatar.js (HunterAvatar),
   audio.js (SFX).
   ========================================================================== */

(() => {
  "use strict";

  // ------------------------------------------------------------------
  // Constants
  // ------------------------------------------------------------------
  const STATS = ["STR", "INT", "DEX", "GLD"];
  const STAT_COL = { STR: "str_stat", INT: "int_stat", DEX: "dex_stat", GLD: "gld_stat" };
  const DUNGEON_STATS = ["INT", "DEX", "GLD"];

  const FALLBACK_NAME = "HUNTER"; // display-only fallback if a profile has no name
  const NAME_MAX = 24;
  const QUEST_STAT_GAIN = 1;   // stat points per completed quest
  const BOSS_DAMAGE = 20;
  const DUNGEON_XP = 25;
  const DUNGEON_STAT_GAIN = 2;
  const STREAK_MIN = 3;        // quests needed to keep the streak alive

  // Optional "General Starter Pack" offered during onboarding. Generic on purpose.
  const STARTER_PACK = {
    quests: [
      { title: "Workout / Movement (30m)", xp_reward: 25, stat_type: "STR" },
      { title: "Deep Focus Study / Work (45m)", xp_reward: 30, stat_type: "INT" },
      { title: "Build or Practice a Skill (30m)", xp_reward: 25, stat_type: "DEX" },
    ],
    bosses: [{ title: "Complete First 7-Day Streak", max_hp: 100, xp_reward: 100 }],
  };

  const xpNeeded = (level) => 100 * level;
  function rankFor(level) {
    if (level >= 30) return "S";
    if (level >= 20) return "A";
    if (level >= 15) return "B";
    if (level >= 10) return "C";
    if (level >= 5) return "D";
    return "E";
  }

  /** Hunter Class from the 4 attributes. Ties between some (not all) stats go to the first in STR, INT, DEX, GLD order. */
  const CLASS_BY_STAT = { STR: "VANGUARD", INT: "STRATEGIST", DEX: "SHADOW ASSASSIN", GLD: "GUILD MASTER" };
  function hunterClass(src) {
    const vals = STATS.map((s) => Math.max(0, Number(src && src[STAT_COL[s]]) || 0));
    const max = Math.max(...vals);
    if (vals.every((v) => v === max)) return max >= 25 ? "MONARCH" : "AWAKENED";
    return CLASS_BY_STAT[STATS[vals.indexOf(max)]];
  }
  const hasStats = (m) => !!m && STATS.some((s) => m[STAT_COL[s]] != null);

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clampInt = (v, min, max, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const uuid = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
        });
  const BASE_TITLE = document.title;

  function friendly(err) {
    const msg = (err && (err.message || err.error_description || err.error)) || String(err || "Unknown error");
    if (/failed to fetch|networkerror|load failed/i.test(msg)) return "Connection lost. Check your internet.";
    if (/row-level security|permission denied/i.test(msg)) return "Blocked by Row Level Security policy.";
    if (/jwt|token/i.test(msg) && /expired|invalid/i.test(msg)) return "Session expired. Please sign in again.";
    return msg;
  }

  // ------------------------------------------------------------------
  // State
  // ------------------------------------------------------------------
  let sb = null;
  let user = null;
  let bootedFor = null;
  let bootToken = 0;
  let lastFetch = 0;
  let mutationVersion = 0;

  const state = { profile: null, quests: [], bosses: [] };

  // ------------------------------------------------------------------
  // Toasts
  // ------------------------------------------------------------------
  function toast(msg, type = "info", ms = 3800) {
    const box = $("#toasts");
    while (box.children.length >= 4) box.firstElementChild.remove();
    const t = document.createElement("div");
    t.className = `toast toast-${type}`;
    t.textContent = msg;
    t.addEventListener("click", () => t.remove());
    box.appendChild(t);
    requestAnimationFrame(() => t.classList.add("show"));
    setTimeout(() => {
      t.classList.remove("show");
      setTimeout(() => t.remove(), 300);
    }, ms);
  }

  // ------------------------------------------------------------------
  // Cloud sync queue — every write runs in order, one at a time, so
  // rapid clicks can never land out of order in the database.
  // ------------------------------------------------------------------
  let pending = 0;
  let syncErr = false;
  let chain = Promise.resolve();
  let resyncTimer = null;

  function renderSync() {
    const s = $("#sync");
    const st = pending > 0 ? "syncing" : syncErr ? "error" : "synced";
    s.dataset.state = st;
    $("#sync-label").textContent = st === "syncing" ? "SYNCING..." : st === "error" ? "SYNC ERROR" : "SYNCED";
  }

  function enqueue(label, fn) {
    mutationVersion++;
    pending++;
    renderSync();
    const p = chain.then(async () => {
      try {
        const res = await fn();
        if (res && res.error) throw res.error;
        syncErr = false;
        return res ? res.data : null;
      } catch (e) {
        console.error("[LIFE OS]", label, e);
        syncErr = true;
        toast(`${label} failed: ${friendly(e)}`, "error", 5000);
        scheduleResync();
        return null;
      } finally {
        pending--;
        renderSync();
      }
    });
    chain = p;
    return p;
  }

  /** After a failed write, pull the truth back from Supabase. */
  function scheduleResync() {
    clearTimeout(resyncTimer);
    resyncTimer = setTimeout(() => {
      if (!user) return;
      if (pending > 0) return scheduleResync();
      refetch();
    }, 1500);
  }

  // ------------------------------------------------------------------
  // Data loading + first-login seeding
  // ------------------------------------------------------------------
  const canOrder = { quests: true, bosses: true };

  async function fetchTable(table) {
    if (canOrder[table]) {
      const r = await sb.from(table).select("*").eq("user_id", user.id).order("created_at", { ascending: true });
      if (!r.error) return r.data || [];
      // Table has no created_at column: fall back to unordered.
      if (/created_at/i.test(r.error.message || "")) canOrder[table] = false;
      else throw r.error;
    }
    const r2 = await sb.from(table).select("*").eq("user_id", user.id);
    if (r2.error) throw r2.error;
    return r2.data || [];
  }

  function normalizeProfile(p) {
    return {
      ...p,
      hunter_name: (p.hunter_name || "").trim() || FALLBACK_NAME,
      xp: Math.max(0, p.xp ?? 0),
      level: Math.max(1, p.level ?? 1),
      streak: Math.max(0, p.streak ?? 0),
      str_stat: p.str_stat ?? 10,
      int_stat: p.int_stat ?? 10,
      dex_stat: p.dex_stat ?? 10,
      gld_stat: p.gld_stat ?? 10,
    };
  }

  /** Creates the profile row with the hunter's chosen name (overrides any DB default). */
  async function createProfile(hunterName) {
    const row = {
      id: user.id,
      hunter_name: hunterName,
      xp: 0,
      level: 1,
      streak: 0,
      str_stat: 10,
      int_stat: 10,
      dex_stat: 10,
      gld_stat: 10,
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await sb.from("profiles").insert(row).select().single();
    if (error) {
      // Row appeared meanwhile (another tab, or a DB trigger on sign-up):
      // keep it, but apply the name the hunter just chose.
      if (error.code === "23505") {
        const r = await sb
          .from("profiles")
          .update({ hunter_name: hunterName, updated_at: new Date().toISOString() })
          .eq("id", user.id)
          .select()
          .single();
        if (r.error) throw r.error;
        return r.data;
      }
      throw error;
    }
    return data;
  }

  /** Seeds the optional General Starter Pack. Blank Slate seeds nothing. */
  async function seedStarterPack() {
    const quests = STARTER_PACK.quests.map((q) => ({ id: uuid(), user_id: user.id, completed: false, ...q }));
    const bosses = STARTER_PACK.bosses.map((b) => ({
      id: uuid(),
      user_id: user.id,
      title: b.title,
      current_hp: b.max_hp,
      max_hp: b.max_hp,
      xp_reward: b.xp_reward,
      cleared: false,
    }));
    const [rq, rb] = await Promise.all([
      sb.from("quests").insert(quests).select(),
      sb.from("bosses").insert(bosses).select(),
    ]);
    if (rq.error) throw rq.error;
    if (rb.error) throw rb.error;
    return [rq.data || quests, rb.data || bosses];
  }

  /**
   * Loads the signed-in hunter. Existing profiles and their quests/bosses are
   * only ever read here, never overwritten. Returns null when the user has no
   * profile row yet, which means onboarding is needed.
   */
  async function fetchAll() {
    const { data: prof, error } = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
    if (error) throw error;
    if (!prof) return null;
    const [quests, bosses] = await Promise.all([fetchTable("quests"), fetchTable("bosses")]);
    return { profile: normalizeProfile(prof), quests, bosses };
  }

  function apply(data) {
    state.profile = data.profile;
    state.quests = data.quests;
    state.bosses = data.bosses;
    lastFetch = Date.now();
  }

  /** Quiet background refresh. Dropped if the user changed anything meanwhile. */
  async function refetch() {
    if (!user) return;
    const v = mutationVersion;
    pending++;
    renderSync();
    try {
      const data = await fetchAll();
      if (v !== mutationVersion || !user || !data) return;
      apply(data);
      syncErr = false;
      renderAll();
    } catch (e) {
      syncErr = true;
      toast(`Sync failed: ${friendly(e)}`, "error");
    } finally {
      pending--;
      renderSync();
    }
  }

  // ------------------------------------------------------------------
  // Profile: XP, levels, stats
  // ------------------------------------------------------------------
  function saveProfile() {
    scheduleGuildRefresh(); // keep the guild leaderboard in step with my progress
    return enqueue("Profile sync", () => {
      const p = state.profile; // snapshot taken when the write actually runs
      return sb
        .from("profiles")
        .update({
          xp: p.xp,
          level: p.level,
          streak: p.streak,
          str_stat: p.str_stat,
          int_stat: p.int_stat,
          dex_stat: p.dex_stat,
          gld_stat: p.gld_stat,
          updated_at: new Date().toISOString(),
        })
        .eq("id", user.id);
    });
  }

  /** Add (or remove, with negatives) XP and stat points, handling level changes. */
  function grantXP(amount, statKey, statDelta = 0) {
    const p = state.profile;
    const prevLevel = p.level;

    p.xp += amount;
    if (amount >= 0) {
      while (p.xp >= xpNeeded(p.level)) {
        p.xp -= xpNeeded(p.level);
        p.level++;
      }
    } else {
      while (p.xp < 0 && p.level > 1) {
        p.level--;
        p.xp += xpNeeded(p.level);
      }
      if (p.xp < 0) p.xp = 0;
    }

    if (statKey && STAT_COL[statKey] && statDelta) {
      const col = STAT_COL[statKey];
      p[col] = Math.max(0, (p[col] || 0) + statDelta);
      bumpStat(statKey);
    }

    renderProfile();
    if (p.level > prevLevel) showLevelUp(p.level, rankFor(prevLevel));
    return saveProfile();
  }

  // ------------------------------------------------------------------
  // Rendering: header
  // ------------------------------------------------------------------
  function renderProfile() {
    const p = state.profile;
    if (!p) return;
    const need = xpNeeded(p.level);
    const rank = rankFor(p.level);

    $("#hunter-name").textContent = p.hunter_name;
    $("#level").textContent = p.level;
    $("#rank-letter").textContent = rank;
    $("#rank-text").textContent = `${rank}-RANK`;
    $("#rank-badge").dataset.rank = rank;
    $("#xp-text").textContent = `${p.xp} / ${need} XP`;
    $("#xp-fill").style.width = `${Math.min(100, (p.xp / need) * 100)}%`;
    $("#xp-next").textContent = `${need - p.xp} XP TO LV ${p.level + 1}`;
    $("#streak").textContent = p.streak;
    $("#streak-unit").textContent = p.streak === 1 ? "DAY" : "DAYS";

    renderClass(p);
    renderAvatar(p.level);
    renderStats();
  }

  let shownClass = null;
  function renderClass(p) {
    const cls = hunterClass(p);
    const pill = $("#class-pill");
    pill.textContent = cls;
    pill.dataset.class = cls;
    pill.title = `Hunter Class: ${cls}`;
    if (shownClass && shownClass !== cls) toast(`[ SYSTEM ] Class change detected: ${cls}`, "success");
    shownClass = cls;
  }

  // ------------------------------------------------------------------
  // Pixel Hunter avatar + Evolution Codex (sprites come from avatar.js)
  // ------------------------------------------------------------------
  let shownAvatarRank = null;

  /** Re-renders the header sprite only when the evolution stage changes. */
  function renderAvatar(level) {
    const stage = HunterAvatar.stageFor(level);
    if (stage.rank === shownAvatarRank) return;
    shownAvatarRank = stage.rank;
    $("#avatar-sprite").innerHTML = HunterAvatar.render(level, { size: 64 }); // 4x
    const portrait = $("#avatar-portrait");
    portrait.dataset.rank = stage.rank;
    portrait.title = `${stage.rank}-RANK · ${stage.title}: open Evolution Codex`;
  }

  function openCodex() {
    const level = state.profile ? state.profile.level : 1;
    const current = HunterAvatar.stageFor(level);
    const idx = HunterAvatar.STAGES.indexOf(current);
    $("#codex-grid").innerHTML = HunterAvatar.STAGES.map((s, i) => {
      const locked = i > idx;
      const active = i === idx;
      const range = s.max ? `LV ${s.min}–${s.max}` : `LV ${s.min}+`;
      const tag = active ? "ACTIVE" : locked ? `LOCKED · LV ${s.min}` : "UNLOCKED";
      return `<div class="codex-stage ${active ? "active" : locked ? "locked" : "unlocked"}">
        <div class="codex-rank">${s.rank}</div>
        ${HunterAvatar.render(s.min, { size: 64, silhouette: locked })}
        <div class="codex-title">${locked ? "???" : s.title}</div>
        <div class="codex-range">${range}</div>
        <span class="codex-tag">${tag}</span>
      </div>`;
    }).join("");
    $("#codex-progress").textContent = `STAGE ${idx + 1} / ${HunterAvatar.STAGES.length} · ${current.title}`;
    SFX.click();
    openModal("#codex-modal");
  }

  // ------------------------------------------------------------------
  // Radar chart + attribute bars
  // ------------------------------------------------------------------
  const CX = 130, CY = 130, R = 92;
  const AXIS = { STR: [0, -1], INT: [1, 0], DEX: [0, 1], GLD: [-1, 0] };
  let radarCur = [0, 0, 0, 0];
  let radarRaf = null;

  function buildRadar() {
    const pt = (s, k) => `${CX + AXIS[s][0] * R * k},${CY + AXIS[s][1] * R * k}`;
    let h = `<defs>
      <filter id="radarGlow" x="-50%" y="-50%" width="200%" height="200%">
        <feGaussianBlur stdDeviation="3.5" result="b"/>
        <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
      <radialGradient id="radarFill" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#00D4FF" stop-opacity="0.5"/>
        <stop offset="100%" stop-color="#00D4FF" stop-opacity="0.14"/>
      </radialGradient>
    </defs>`;
    [0.25, 0.5, 0.75, 1].forEach((k) => {
      h += `<polygon class="radar-ring${k === 1 ? " outer" : ""}" points="${STATS.map((s) => pt(s, k)).join(" ")}"/>`;
    });
    STATS.forEach((s) => {
      h += `<line class="radar-axis" x1="${CX}" y1="${CY}" x2="${CX + AXIS[s][0] * R}" y2="${CY + AXIS[s][1] * R}"/>`;
    });
    h += `<polygon id="radar-poly" class="radar-poly" filter="url(#radarGlow)" points="${STATS.map(() => `${CX},${CY}`).join(" ")}"/>`;
    STATS.forEach(() => (h += `<circle class="radar-dot" r="3.5" cx="${CX}" cy="${CY}"/>`));
    STATS.forEach((s) => {
      const off = R + 26;
      const x = CX + AXIS[s][0] * off;
      const y = CY + AXIS[s][1] * off;
      h += `<text class="radar-label" x="${x}" y="${y - 3}" text-anchor="middle">${s}</text>`;
      h += `<text class="radar-val" id="rv-${s}" x="${x}" y="${y + 12}" text-anchor="middle">0</text>`;
    });
    $("#radar").innerHTML = h;

    $("#stat-bars").innerHTML = STATS.map(
      (s) => `<li class="stat-bar stat-${s}" id="bar-${s}">
        <span class="s-name">${s}</span>
        <div class="s-track"><div class="s-fill"></div></div>
        <span class="s-val">0</span>
      </li>`
    ).join("");
  }

  function statScale() {
    const max = Math.max(...STATS.map((s) => state.profile[STAT_COL[s]] || 0));
    return Math.max(20, Math.ceil((max * 1.25) / 10) * 10);
  }

  function renderStats() {
    const p = state.profile;
    const scale = statScale();
    const values = STATS.map((s) => p[STAT_COL[s]] || 0);
    const ratios = values.map((v) => Math.min(1, v / scale));

    STATS.forEach((s, i) => {
      $(`#rv-${s}`).textContent = values[i];
      const bar = $(`#bar-${s}`);
      bar.querySelector(".s-fill").style.width = `${ratios[i] * 100}%`;
      bar.querySelector(".s-val").textContent = values[i];
    });
    $("#stat-power").textContent = `POWER ${values.reduce((a, b) => a + b, 0)}`;
    animateRadar(ratios);
  }

  function animateRadar(target) {
    const from = radarCur.slice();
    const t0 = performance.now();
    const dur = 750;
    cancelAnimationFrame(radarRaf);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      radarCur = from.map((f, i) => f + (target[i] - f) * e);
      drawRadar(radarCur);
      if (k < 1) radarRaf = requestAnimationFrame(step);
    };
    radarRaf = requestAnimationFrame(step);
  }

  function drawRadar(vals) {
    const pts = STATS.map((s, i) => {
      const r = Math.max(0.04, vals[i]) * R;
      return [CX + AXIS[s][0] * r, CY + AXIS[s][1] * r];
    });
    $("#radar-poly").setAttribute("points", pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" "));
    $$(".radar-dot").forEach((d, i) => {
      d.setAttribute("cx", pts[i][0].toFixed(1));
      d.setAttribute("cy", pts[i][1].toFixed(1));
    });
  }

  function bumpStat(s) {
    const bar = $(`#bar-${s}`);
    if (!bar) return;
    bar.classList.remove("bump");
    void bar.offsetWidth;
    bar.classList.add("bump");
  }

  // ------------------------------------------------------------------
  // Daily quests
  // ------------------------------------------------------------------
  function renderQuests() {
    const qs = state.quests;
    const list = $("#quest-list");
    list.innerHTML = qs.length
      ? qs
          .map(
            (q) => `<li class="quest${q.completed ? " done" : ""}" data-id="${esc(q.id)}">
          <button class="q-check" data-act="toggle" aria-pressed="${!!q.completed}" aria-label="Toggle quest: ${esc(q.title)}">
            <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
          </button>
          <div class="q-body">
            <div class="q-title">${esc(q.title)}</div>
            <div class="q-meta">
              <span class="chip chip-${esc(q.stat_type)}">${esc(q.stat_type)}</span>
              <span class="q-xp">+${Number(q.xp_reward) || 0} XP</span>
            </div>
          </div>
          <button class="icon-btn q-del" data-act="delete" aria-label="Delete quest">&times;</button>
        </li>`
          )
          .join("")
      : `<li class="empty">
          <div>No quests yet. The System awaits your orders.</div>
          <button class="btn" data-act="first-quest">+ Add First Quest</button>
        </li>`;

    const done = qs.filter((q) => q.completed).length;
    $("#quest-count").textContent = `${done}/${qs.length}`;
    $("#quest-progress").style.width = qs.length ? `${(done / qs.length) * 100}%` : "0";
    const hint = $("#streak-hint");
    hint.textContent = done >= STREAK_MIN ? "STREAK SECURED FOR TODAY" : `${STREAK_MIN - done} MORE TO SECURE STREAK`;
    hint.classList.toggle("ok", done >= STREAK_MIN);
  }

  function toggleQuest(id, anchor) {
    const q = state.quests.find((x) => x.id === id);
    if (!q) return;
    q.completed = !q.completed;
    const val = q.completed;
    const reward = Number(q.xp_reward) || 0;
    renderQuests();

    if (val) {
      SFX.questComplete();
      floatText(anchor, `+${reward} XP`);
    } else {
      SFX.questUndo();
      floatText(anchor, `-${reward} XP`, "neg");
    }

    enqueue("Quest update", () => sb.from("quests").update({ completed: val }).eq("id", id));
    grantXP(val ? reward : -reward, q.stat_type, val ? QUEST_STAT_GAIN : -QUEST_STAT_GAIN);
  }

  async function deleteQuest(id) {
    const q = state.quests.find((x) => x.id === id);
    if (!q) return;
    const ok = await confirmBox("[ Abandon Quest ]", `Delete “${q.title}”?\nXP already earned is kept.`, "Delete");
    if (!ok) return;
    state.quests = state.quests.filter((x) => x.id !== id);
    renderQuests();
    enqueue("Delete quest", () => sb.from("quests").delete().eq("id", id));
  }

  function addQuest(e) {
    e.preventDefault();
    const title = $("#quest-title").value.trim();
    if (!title) return $("#quest-title").focus();
    const xp = clampInt($("#quest-xp").value, 1, 500, 20);
    const stat = STATS.includes($("#quest-stat").value) ? $("#quest-stat").value : "STR";
    const q = { id: uuid(), user_id: user.id, title, xp_reward: xp, stat_type: stat, completed: false };
    state.quests.push(q);
    renderQuests();
    SFX.click();
    $("#quest-title").value = "";
    $("#quest-title").focus();
    enqueue("Add quest", () => sb.from("quests").insert(q));
  }

  function toggleQuestForm(show) {
    const form = $("#quest-form");
    const open = show ?? form.classList.contains("hidden");
    form.classList.toggle("hidden", !open);
    $("#quest-add-toggle").classList.toggle("hidden", open);
    if (open) $("#quest-title").focus();
  }

  async function newDayReset() {
    const p = state.profile;
    const done = state.quests.filter((q) => q.completed).length;
    const keeps = done >= STREAK_MIN;
    const body = keeps
      ? `${done} quests complete today.\nStreak: ${p.streak} → ${p.streak + 1}\n\nAll quests will reset for the new day.`
      : `Only ${done}/${STREAK_MIN} quests complete.\nYour streak (${p.streak}) will reset to 0\nand you will enter the PENALTY ZONE.\n\nStart a new day anyway?`;
    const ok = await confirmBox("[ New Day ]", body, keeps ? "Advance Day" : "Reset Anyway");
    if (!ok) return;

    p.streak = keeps ? p.streak + 1 : 0;
    state.quests.forEach((q) => (q.completed = false));
    renderQuests();
    renderProfile();
    enqueue("New day reset", () =>
      sb.from("quests").update({ completed: false }).eq("user_id", user.id).eq("completed", true)
    );
    saveProfile();
    if (keeps) {
      SFX.dungeonClear();
      toast(`[ NEW DAY ] Streak extended to ${p.streak} ${p.streak === 1 ? "day" : "days"}.`, "success");
    } else {
      enterPenalty("failed");
    }
  }

  // ------------------------------------------------------------------
  // Penalty Zone (state lives in localStorage per user; no schema needed)
  //   Triggers: failed New Day Reset · 2+ calendar days since last visit
  //   · ?test=penalty
  // ------------------------------------------------------------------
  const PENALTY_XP = 15;
  const SURVIVAL_SECONDS = 10 * 60;
  const PENALTY_TASKS = [
    "Drink a full glass of water",
    "10 minutes of zero-distraction work or movement",
    "Plan your #1 priority for today",
  ];
  const PENALTY_REASONS = {
    failed: "DAILY REQUIREMENT FAILED",
    missed: "INACTIVITY DETECTED",
    test: "TEST MODE · NO XP",
  };
  let penalty = null; // { reason, since, tasks: [bool, bool, bool], timerEnd, test }
  let penaltyTick = null;
  let penaltyTestRequested = false;

  const penaltyKey = () => `lifeos.penalty.${user ? user.id : "anon"}`;
  const activeKey = () => `lifeos.last_active_date.${user ? user.id : "anon"}`;

  function localDate(d = new Date()) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  /** Whole calendar days from a to b ("YYYY-MM-DD"), immune to DST shifts. */
  function daysBetween(a, b) {
    const [y1, m1, d1] = a.split("-").map(Number);
    const [y2, m2, d2] = b.split("-").map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
  }

  function savePenalty() {
    try {
      if (penalty) localStorage.setItem(penaltyKey(), JSON.stringify(penalty));
      else localStorage.removeItem(penaltyKey());
    } catch (e) { /* storage blocked */ }
  }
  function loadPenalty() {
    penalty = null;
    try {
      const p = JSON.parse(localStorage.getItem(penaltyKey()) || "null");
      if (p && typeof p === "object") {
        penalty = {
          reason: PENALTY_REASONS[p.reason] ? p.reason : "failed",
          since: Number(p.since) || Date.now(),
          tasks: PENALTY_TASKS.map((_, i) => !!(Array.isArray(p.tasks) && p.tasks[i])),
          timerEnd: Number(p.timerEnd) || null,
          test: !!p.test,
        };
      }
    } catch (e) { penalty = null; }
  }

  /** Stamps today as active and returns calendar days since the previous visit (0 on a first visit). */
  function touchActive() {
    const today = localDate();
    let gap = 0;
    try {
      const last = localStorage.getItem(activeKey());
      if (last && /^\d{4}-\d{2}-\d{2}$/.test(last)) gap = daysBetween(last, today);
      localStorage.setItem(activeKey(), today);
    } catch (e) { /* storage blocked */ }
    return gap;
  }

  /** Runs when the dashboard opens for a user (boot or onboarding). */
  function checkPenaltyOnEntry() {
    loadPenalty();
    const gap = touchActive();
    if (penaltyTestRequested) {
      penaltyTestRequested = false;
      return enterPenalty("test");
    }
    if (gap >= 2) return enterPenalty("missed", gap);
    renderPenalty();
  }

  function enterPenalty(reason, gap = 0) {
    if (!penalty) {
      penalty = { reason, since: Date.now(), tasks: PENALTY_TASKS.map(() => false), timerEnd: null, test: reason === "test" };
    } else if (reason !== "test") {
      // A real trigger upgrades a test run and keeps any progress already made.
      penalty.reason = reason;
      penalty.test = false;
    }
    savePenalty();
    renderPenalty();
    SFX.penaltyAlarm();
    const missed = Math.max(1, gap - 1);
    const msg =
      reason === "missed"
        ? `[ WARNING ] ${missed} full ${missed === 1 ? "day" : "days"} without logging in. Penalty Zone activated.`
        : reason === "failed"
          ? "[ WARNING ] Daily quest requirement failed. Streak broken. Penalty Zone activated."
          : "[ TEST ] Penalty Zone activated. Test runs award no XP.";
    toast(msg, "penalty", 6500);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderPenalty() {
    const on = !!penalty;
    document.body.classList.toggle("penalty-mode", on);
    $("#penalty-badge").classList.toggle("hidden", !on);
    $("#penalty-card").classList.toggle("hidden", !on);
    const meta = $("#theme-color");
    if (meta) meta.setAttribute("content", on ? "#FF2A4B" : "#00D4FF");
    if (!on) return stopPenaltyTick();

    $("#penalty-reason").textContent = PENALTY_REASONS[penalty.reason];
    const done = penalty.tasks.filter(Boolean).length;
    $("#penalty-task-count").textContent = `${done}/${PENALTY_TASKS.length}`;
    $("#penalty-tasks").innerHTML = PENALTY_TASKS.map(
      (t, i) => `<li><button type="button" class="p-task${penalty.tasks[i] ? " done" : ""}" data-ptask="${i}" aria-pressed="${penalty.tasks[i]}">
          <span class="p-box" aria-hidden="true"></span><span class="p-label">${esc(t)}</span>
        </button></li>`
    ).join("");
    renderPenaltyTimer();
  }

  function penaltyLeft() {
    return penalty && penalty.timerEnd ? Math.max(0, Math.ceil((penalty.timerEnd - Date.now()) / 1000)) : SURVIVAL_SECONDS;
  }
  function renderPenaltyTimer() {
    if (!penalty) return;
    const running = !!penalty.timerEnd;
    const display = $("#penalty-timer");
    display.textContent = fmt(penaltyLeft());
    display.classList.toggle("running", running);
    $("#penalty-timer-btn").textContent = running ? "Abort Timer" : "Start Survival Timer";
    if (running && !penaltyTick) penaltyTick = setInterval(onPenaltyTick, 250);
    if (!running) stopPenaltyTick();
  }
  function stopPenaltyTick() {
    clearInterval(penaltyTick);
    penaltyTick = null;
  }
  function onPenaltyTick() {
    if (!penalty || !penalty.timerEnd) return stopPenaltyTick();
    if (penalty.timerEnd <= Date.now()) return clearPenalty();
    $("#penalty-timer").textContent = fmt(penaltyLeft());
  }

  function togglePenaltyTimer() {
    if (!penalty) return;
    if (penalty.timerEnd) {
      penalty.timerEnd = null;
      SFX.questUndo();
    } else {
      penalty.timerEnd = Date.now() + SURVIVAL_SECONDS * 1000;
      SFX.timerStart();
    }
    savePenalty();
    renderPenaltyTimer();
  }

  function togglePenaltyTask(i) {
    if (!penalty || !(i in penalty.tasks)) return;
    penalty.tasks[i] = !penalty.tasks[i];
    savePenalty();
    if (penalty.tasks.every(Boolean)) return clearPenalty();
    if (penalty.tasks[i]) SFX.questComplete();
    else SFX.questUndo();
    renderPenalty();
  }

  function clearPenalty() {
    if (!penalty) return;
    const wasTest = penalty.test;
    penalty = null;
    savePenalty();
    renderPenalty();
    SFX.penaltyClear();
    toast("[ SYSTEM ] Penalty cleared. System restored.", "success", 5000);
    if (!wasTest && state.profile) {
      floatText($("#xp-text"), `+${PENALTY_XP} SURVIVAL XP`, "gold");
      grantXP(PENALTY_XP);
    }
  }

  /** Hides the red HUD on sign-out without touching the stored penalty. */
  function resetPenaltyUI() {
    stopPenaltyTick();
    penalty = null;
    renderPenalty();
  }

  /** ?test=penalty forces the Penalty Zone once after sign-in, then leaves the URL. */
  function captureTestFlag() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("test") !== "penalty") return;
    penaltyTestRequested = true;
    params.delete("test");
    const qs = params.toString();
    history.replaceState(history.state, "", window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash);
  }

  // ------------------------------------------------------------------
  // Installable app (PWA)
  // ------------------------------------------------------------------
  let deferredInstall = null;
  const isStandalone = () =>
    (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;

  function setupPWA() {
    const secure = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
    if ("serviceWorker" in navigator && secure) {
      navigator.serviceWorker
        .register("./sw.js", { scope: "./", updateViaCache: "none" })
        .catch((e) => console.warn("[LIFE OS] service worker", e));
    }
    const btn = $("#install-btn");
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault(); // keep Chrome's mini-infobar away; we show our own button
      if (isStandalone()) return;
      deferredInstall = e;
      btn.classList.remove("hidden");
    });
    window.addEventListener("appinstalled", () => {
      deferredInstall = null;
      btn.classList.add("hidden");
      toast("[ SYSTEM ] LIFE OS installed. Launch it from your home screen.", "success", 5000);
    });
    btn.addEventListener("click", async () => {
      const ev = deferredInstall;
      if (!ev) return btn.classList.add("hidden");
      deferredInstall = null;
      btn.classList.add("hidden");
      SFX.click();
      try {
        await ev.prompt();
        await ev.userChoice; // if dismissed, Chrome fires beforeinstallprompt again later
      } catch (e) { /* prompt unavailable */ }
    });
  }

  // ------------------------------------------------------------------
  // Boss raids
  // ------------------------------------------------------------------
  function bossHTML(b) {
    const pct = b.max_hp > 0 ? (Math.max(0, b.current_hp) / b.max_hp) * 100 : 0;
    return `<li class="boss${b.cleared ? " cleared" : ""}" data-id="${esc(b.id)}">
      <div class="boss-top">
        <div>
          <div class="boss-tag">${b.cleared ? "[ RAID CLEARED ]" : "[ BOSS RAID ]"}</div>
          <div class="boss-title">${esc(b.title)}</div>
        </div>
        <button class="icon-btn" data-act="delete" aria-label="Delete boss">&times;</button>
      </div>
      <div class="hp">
        <div class="hp-fill" style="width:${pct}%"></div>
        <div class="hp-text"><span>HP</span><span class="hp-num">${b.current_hp} / ${b.max_hp}</span></div>
      </div>
      <div class="boss-foot">
        <span class="boss-reward">REWARD +${Number(b.xp_reward) || 0} XP</span>
        ${b.cleared ? `<span class="cleared-stamp">DEFEATED</span>` : `<button class="btn btn-attack" data-act="attack">-${BOSS_DAMAGE} HP Attack</button>`}
      </div>
    </li>`;
  }

  function renderBosses() {
    const active = state.bosses.filter((b) => !b.cleared);
    const cleared = state.bosses.filter((b) => b.cleared);
    $("#boss-list").innerHTML = state.bosses.length
      ? [...active, ...cleared].map(bossHTML).join("")
      : `<li class="empty">
          <div>No bosses on the radar. Name a big goal and raid it.</div>
          <button class="btn" data-act="first-boss">+ Add First Boss</button>
        </li>`;
    $("#boss-count").textContent = `${active.length} ACTIVE · ${cleared.length} CLEARED`;
  }

  function attackBoss(id, li, anchor) {
    const b = state.bosses.find((x) => x.id === id);
    if (!b || b.cleared) return;
    b.current_hp = Math.max(0, b.current_hp - BOSS_DAMAGE);
    const killed = b.current_hp === 0;
    if (killed) b.cleared = true;

    // Patch in place so the HP bar animates.
    li.querySelector(".hp-fill").style.width = `${b.max_hp > 0 ? (b.current_hp / b.max_hp) * 100 : 0}%`;
    li.querySelector(".hp-num").textContent = `${b.current_hp} / ${b.max_hp}`;
    li.classList.remove("hit");
    void li.offsetWidth;
    li.classList.add("hit");

    const hp = b.current_hp;
    enqueue("Boss attack", () => sb.from("bosses").update({ current_hp: hp, cleared: killed }).eq("id", id));

    if (killed) {
      SFX.bossDefeat();
      const reward = Number(b.xp_reward) || 0;
      floatText(anchor, `BOSS DEFEATED +${reward} XP`, "gold");
      toast(`[ RAID CLEARED ] ${b.title}. +${reward} XP`, "success", 4500);
      setTimeout(renderBosses, 700);
      grantXP(reward);
    } else {
      SFX.bossHit();
      floatText(anchor, `-${BOSS_DAMAGE} HP`, "neg");
    }
  }

  async function deleteBoss(id) {
    const b = state.bosses.find((x) => x.id === id);
    if (!b) return;
    const ok = await confirmBox("[ Abandon Raid ]", `Delete boss “${b.title}”?`, "Delete");
    if (!ok) return;
    state.bosses = state.bosses.filter((x) => x.id !== id);
    renderBosses();
    enqueue("Delete boss", () => sb.from("bosses").delete().eq("id", id));
  }

  function addBoss(e) {
    e.preventDefault();
    const title = $("#boss-title").value.trim();
    if (!title) return $("#boss-title").focus();
    const maxHp = clampInt($("#boss-hp").value, 20, 5000, 100);
    const xp = clampInt($("#boss-xp").value, 1, 5000, 100);
    const b = { id: uuid(), user_id: user.id, title, current_hp: maxHp, max_hp: maxHp, xp_reward: xp, cleared: false };
    state.bosses.push(b);
    renderBosses();
    closeModal("#boss-modal");
    SFX.bossHit();
    toast(`[ WARNING ] Boss detected: ${title}`);
    enqueue("Add boss", () => sb.from("bosses").insert(b));
  }

  function openBossModal() {
    $("#boss-form").reset();
    openModal("#boss-modal");
  }

  // ------------------------------------------------------------------
  // Hunter name: onboarding + rename
  // ------------------------------------------------------------------
  /** Trims, collapses spaces and caps the length. Returns "" if unusable. */
  const cleanName = (v) => String(v || "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);

  function showOnboarding() {
    $("#onboard-form").reset();
    $("#onboard-msg").textContent = "";
    $("#onboard-submit").disabled = false;
    $("#onboard-submit").textContent = "[ Accept ]";
    showScreen("boot");
    setBoot("AWAITING PLAYER REGISTRATION...");
    openModal("#onboard-modal");
  }

  async function submitOnboarding(e) {
    e.preventDefault();
    const name = cleanName($("#onboard-name").value);
    const msg = $("#onboard-msg");
    if (!name) {
      msg.textContent = "A Hunter needs a name.";
      return $("#onboard-name").focus();
    }
    const loadout = ($("#onboard-form").elements.loadout || {}).value === "starter" ? "starter" : "blank";
    const btn = $("#onboard-submit");
    btn.disabled = true;
    btn.textContent = "[ Registering... ]";
    msg.textContent = "";
    const token = bootToken;

    try {
      const profile = await createProfile(name);
      let quests = [];
      let bosses = [];
      // Only seed when the account really has nothing, so nothing is ever duplicated.
      if (loadout === "starter") {
        const [existingQ, existingB] = await Promise.all([fetchTable("quests"), fetchTable("bosses")]);
        if (!existingQ.length && !existingB.length) [quests, bosses] = await seedStarterPack();
        else [quests, bosses] = [existingQ, existingB];
      } else {
        [quests, bosses] = await Promise.all([fetchTable("quests"), fetchTable("bosses")]);
      }
      if (token !== bootToken) return;

      apply({ profile: normalizeProfile(profile), quests, bosses });
      closeModal("#onboard-modal");
      renderAll();
      loadDungeon();
      showScreen("app");
      SFX.levelUp();
      toast(`[ SYSTEM ] Player registered: ${state.profile.hunter_name}. Welcome, Hunter.`, "success", 5000);
      checkPenaltyOnEntry();
      afterAppReady();
    } catch (err) {
      console.error("[LIFE OS] onboarding", err);
      msg.textContent = friendly(err);
      btn.disabled = false;
      btn.textContent = "[ Accept ]";
    }
  }

  function openRenameModal() {
    if (!state.profile) return;
    $("#rename-input").value = state.profile.hunter_name;
    openModal("#rename-modal");
    setTimeout(() => $("#rename-input").select(), 40);
  }

  function submitRename(e) {
    e.preventDefault();
    const name = cleanName($("#rename-input").value);
    if (!name) return $("#rename-input").focus();
    closeModal("#rename-modal");
    if (name === state.profile.hunter_name) return;
    state.profile.hunter_name = name;
    renderProfile();
    SFX.click();
    toast(`[ SYSTEM ] Hunter designation updated: ${name}`);
    enqueue("Rename hunter", () =>
      sb.from("profiles").update({ hunter_name: name, updated_at: new Date().toISOString() }).eq("id", user.id)
    );
  }

  // ------------------------------------------------------------------
  // Dungeon mode (focus timer)
  // Uses an absolute end time, so it stays accurate in background tabs
  // and survives reloads (state kept in localStorage).
  // ------------------------------------------------------------------
  const RING_C = 2 * Math.PI * 54;
  const dungeon = { duration: 25 * 60, remaining: 25 * 60, running: false, endAt: null, stat: "INT", tick: null };
  const dungeonKey = () => `lifeos.dungeon.${user ? user.id : "anon"}`;

  function saveDungeon() {
    localStorage.setItem(
      dungeonKey(),
      JSON.stringify({ duration: dungeon.duration, remaining: dungeon.remaining, endAt: dungeon.endAt, stat: dungeon.stat })
    );
  }

  function loadDungeon() {
    stopTick();
    dungeon.running = false;
    dungeon.endAt = null;
    try {
      const s = JSON.parse(localStorage.getItem(dungeonKey()) || "null");
      if (s) {
        dungeon.duration = [15, 25, 45].map((m) => m * 60).includes(s.duration) ? s.duration : 25 * 60;
        dungeon.stat = DUNGEON_STATS.includes(s.stat) ? s.stat : "INT";
        dungeon.remaining = clampInt(s.remaining, 0, dungeon.duration, dungeon.duration) || dungeon.duration;
        if (s.endAt) {
          if (s.endAt <= Date.now()) return finishDungeon(true);
          dungeon.endAt = s.endAt;
          startTick();
          return;
        }
      } else {
        dungeon.duration = dungeon.remaining = 25 * 60;
        dungeon.stat = "INT";
      }
    } catch (e) { /* corrupt storage: use defaults */ }
    renderDungeon();
  }

  function fmt(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function renderDungeon() {
    $("#timer-display").textContent = fmt(dungeon.remaining);
    $("#timer-reward").textContent = `+${DUNGEON_XP} XP · +${DUNGEON_STAT_GAIN} ${dungeon.stat}`;
    const progress = dungeon.duration ? 1 - dungeon.remaining / dungeon.duration : 0;
    const ring = $("#ring-fg");
    ring.style.strokeDasharray = `${RING_C}`;
    ring.style.strokeDashoffset = `${RING_C * (1 - progress)}`;

    $$("#preset-seg .seg-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.min) * 60 === dungeon.duration);
      b.disabled = dungeon.running;
    });
    $$("#stat-seg .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.stat === dungeon.stat));

    const paused = !dungeon.running && dungeon.remaining < dungeon.duration;
    $("#timer-start").textContent = paused ? "Resume" : "Enter Dungeon";
    $("#timer-start").disabled = dungeon.running;
    $("#timer-pause").disabled = !dungeon.running;
    $("#dungeon-card").classList.toggle("running", dungeon.running);
    $("#dungeon-state").textContent = dungeon.running ? "GATE OPEN" : paused ? "PAUSED" : "GATE CLOSED";
    document.title = dungeon.running ? `${fmt(dungeon.remaining)} · DUNGEON` : BASE_TITLE;
  }

  function startTick() {
    dungeon.running = true;
    clearInterval(dungeon.tick);
    dungeon.tick = setInterval(onTick, 250);
    onTick();
  }
  function stopTick() {
    clearInterval(dungeon.tick);
    dungeon.tick = null;
  }
  function onTick() {
    const left = Math.max(0, Math.ceil((dungeon.endAt - Date.now()) / 1000));
    dungeon.remaining = left;
    if (left <= 0) return finishDungeon(false);
    renderDungeon();
  }

  function startDungeon() {
    if (dungeon.running) return;
    if (dungeon.remaining <= 0) dungeon.remaining = dungeon.duration;
    dungeon.endAt = Date.now() + dungeon.remaining * 1000;
    saveDungeon();
    SFX.timerStart();
    startTick();
  }

  function pauseDungeon() {
    if (!dungeon.running) return;
    dungeon.remaining = Math.max(0, Math.ceil((dungeon.endAt - Date.now()) / 1000));
    dungeon.endAt = null;
    dungeon.running = false;
    stopTick();
    saveDungeon();
    SFX.click();
    renderDungeon();
  }

  function resetDungeon() {
    stopTick();
    dungeon.running = false;
    dungeon.endAt = null;
    dungeon.remaining = dungeon.duration;
    saveDungeon();
    renderDungeon();
  }

  function finishDungeon(whileAway) {
    stopTick();
    dungeon.running = false;
    dungeon.endAt = null;
    dungeon.remaining = dungeon.duration;
    saveDungeon();
    renderDungeon();

    SFX.dungeonClear();
    if (navigator.vibrate) navigator.vibrate([180, 80, 180]);
    floatText($("#timer-display"), `+${DUNGEON_XP} XP · +${DUNGEON_STAT_GAIN} ${dungeon.stat}`, "gold");
    toast(
      `[ DUNGEON CLEARED ] +${DUNGEON_XP} XP, +${DUNGEON_STAT_GAIN} ${dungeon.stat}${whileAway ? " (completed while you were away)" : ""}`,
      "success",
      5000
    );
    grantXP(DUNGEON_XP, dungeon.stat, DUNGEON_STAT_GAIN);
  }

  // ------------------------------------------------------------------
  // Effects: floating text, level up overlay
  // ------------------------------------------------------------------
  function floatText(anchor, text, kind = "") {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const f = document.createElement("div");
    f.className = `float-xp ${kind}`;
    f.textContent = text;
    f.style.left = `${Math.min(window.innerWidth - 60, Math.max(60, r.left + r.width / 2))}px`;
    f.style.top = `${r.top + r.height / 2}px`;
    document.body.appendChild(f);
    setTimeout(() => f.remove(), 1300);
  }

  let luTimer = null;
  let luHideTimer = null;
  function showLevelUp(level, prevRank) {
    const ov = $("#levelup");
    const rank = rankFor(level);
    const stage = HunterAvatar.stageFor(level);
    $("#lu-avatar").innerHTML = HunterAvatar.render(level, { size: 96 }); // 6x
    $("#lu-level").textContent = level;
    $("#lu-rank").textContent = `${rank}-RANK · ${stage.title}`;
    $("#lu-rankup").classList.toggle("hidden", rank === prevRank);
    clearTimeout(luTimer);
    clearTimeout(luHideTimer);
    ov.classList.remove("hidden", "show");
    void ov.offsetWidth;
    ov.classList.add("show");
    setTimeout(() => SFX.levelUp(), 120);
    luTimer = setTimeout(hideLevelUp, 2500);
  }
  function hideLevelUp() {
    const ov = $("#levelup");
    clearTimeout(luTimer);
    ov.classList.remove("show");
    luHideTimer = setTimeout(() => ov.classList.add("hidden"), 300);
  }

  // ------------------------------------------------------------------
  // Guild hall: Supabase RPCs
  //   create_guild · preview_guild_by_code · join_guild_by_code
  //   leave_guild · get_my_guild
  // ------------------------------------------------------------------
  const INVITE_KEY = "life_os_pending_invite";
  const guildUI = { guild: null, loaded: false, error: null, view: null, tab: "create" };
  let guildRefreshTimer = null;
  let guildLoadSeq = 0;
  let pendingPreview = null; // the guild currently offered in the invitation modal

  const CROWN_SVG = `<svg class="lb-crown" viewBox="0 0 24 24" role="img" aria-label="Guild leader"><path d="M3 8l4.5 4L12 4.5 16.5 12 21 8l-2 11H5z"/></svg>`;
  const COPY_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="1"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/></svg>`;

  /** RPCs may return a JSON value, a JSON string, or a one-row set. */
  const parseJSON = (v) => {
    if (typeof v !== "string") return v;
    try { return JSON.parse(v); } catch (e) { return null; }
  };
  const firstRow = (v) => {
    const d = parseJSON(v);
    return parseJSON(Array.isArray(d) ? d[0] ?? null : d ?? null);
  };
  const cleanCode = (v) => String(v || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 32);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const inviteLink = (code) => window.location.origin + window.location.pathname + "?invite=" + code;

  // ---------- pending invite (?invite=CODE) ----------
  function getPendingInvite() {
    try { return cleanCode(localStorage.getItem(INVITE_KEY)) || null; } catch (e) { return null; }
  }
  function setPendingInvite(code) {
    try {
      if (code) localStorage.setItem(INVITE_KEY, code);
      else localStorage.removeItem(INVITE_KEY);
    } catch (e) { /* storage blocked */ }
    renderInviteBanner();
  }
  /** Moves ?invite=CODE into localStorage and strips it from the address bar. */
  function captureInviteFromURL() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("invite")) return;
    const code = cleanCode(params.get("invite"));
    if (code) setPendingInvite(code);
    params.delete("invite");
    const qs = params.toString();
    history.replaceState(history.state, "", window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash);
  }
  function renderInviteBanner() {
    const code = getPendingInvite();
    const b = $("#invite-banner");
    b.classList.toggle("hidden", !code);
    if (code) {
      b.innerHTML = `<b>GUILD INVITATION DETECTED:</b> <code>[${esc(code)}]</code> — Sign in or create a Hunter account to join.`;
    }
  }

  // ---------- data ----------
  function normalizeGuild(raw) {
    const g = firstRow(raw);
    if (!g || !g.id) return null;
    let members = parseJSON(g.members);
    if (!Array.isArray(members)) members = [];
    members = members
      .map((m) => {
        const statSum = num(m.str_stat) + num(m.int_stat) + num(m.dex_stat) + num(m.gld_stat);
        return {
          ...m,
          level: Math.max(1, num(m.level) || 1),
          xp: num(m.xp),
          streak: num(m.streak),
          power: m.power == null ? statSum : num(m.power),
          is_me: !!m.is_me || (!!user && m.user_id === user.id),
          is_owner: !!m.is_owner || (!!g.owner_id && m.user_id === g.owner_id),
        };
      })
      .sort((a, b) => b.power - a.power || b.level - a.level || b.xp - a.xp);
    const total = g.total_power == null ? members.reduce((s, m) => s + m.power, 0) : num(g.total_power);
    return { ...g, members, total_power: total };
  }

  async function loadGuild({ quiet = false } = {}) {
    if (!sb || !user) return;
    const seq = ++guildLoadSeq;
    const uid = user.id;
    if (!guildUI.loaded) renderGuild();
    try {
      const { data, error } = await sb.rpc("get_my_guild");
      if (error) throw error;
      if (seq !== guildLoadSeq || !user || user.id !== uid) return;
      guildUI.guild = normalizeGuild(data);
      guildUI.error = null;
    } catch (e) {
      if (seq !== guildLoadSeq) return;
      console.error("[LIFE OS] guild", e);
      guildUI.error = friendly(e);
      if (!quiet) toast(`Guild sync failed: ${guildUI.error}`, "error");
    }
    guildUI.loaded = true;
    renderGuild();
  }

  /** Debounced leaderboard refresh after my own profile writes land. */
  function scheduleGuildRefresh(delay = 4000) {
    if (!guildUI.guild) return;
    clearTimeout(guildRefreshTimer);
    guildRefreshTimer = setTimeout(() => chain.then(() => loadGuild({ quiet: true })), delay);
  }

  // ---------- rendering ----------
  function renderGuild(force = false) {
    const body = $("#guild-body");
    const status = $("#guild-status");
    const g = guildUI.guild;
    const view = !guildUI.loaded ? "loading" : g ? "guild" : guildUI.error ? "error" : "forms";
    // Don't wipe the create/join forms while someone is typing in them.
    if (view === "forms" && guildUI.view === "forms" && !force) return;
    guildUI.view = view;

    if (view === "loading") {
      status.textContent = "SCANNING...";
      body.innerHTML = `<div class="guild-loading">SCANNING GUILD REGISTRY...</div>`;
    } else if (view === "error") {
      status.textContent = "OFFLINE";
      body.innerHTML = `<div class="empty">
          <div>Guild registry unreachable: ${esc(guildUI.error)}</div>
          <button class="btn" data-gact="refresh">Retry</button>
        </div>`;
    } else if (view === "forms") {
      status.textContent = "NO GUILD";
      body.innerHTML = guildFormsHTML();
    } else {
      const n = g.members.length;
      status.textContent = `${n} ${n === 1 ? "MEMBER" : "MEMBERS"}`;
      body.innerHTML = guildHallHTML(g);
    }
  }

  function guildFormsHTML() {
    const t = guildUI.tab;
    return `<p class="guild-intro">Band together with other Hunters. Compare power, levels and streaks on a live guild leaderboard.</p>
      <div class="seg guild-tabs" role="tablist">
        <button type="button" class="seg-btn${t === "create" ? " active" : ""}" data-gtab="create" role="tab">Create Guild</button>
        <button type="button" class="seg-btn${t === "join" ? " active" : ""}" data-gtab="join" role="tab">Join Guild</button>
      </div>
      <form class="guild-form${t === "create" ? "" : " hidden"}" data-gform="create" autocomplete="off" novalidate>
        <div class="field-row">
          <label class="field"><span>Guild Name</span>
            <input type="text" name="gname" minlength="2" maxlength="24" placeholder="e.g. Shadow Legion" required></label>
          <label class="field"><span>Tag</span>
            <input class="tag" type="text" name="gtag" minlength="2" maxlength="5" placeholder="EXE" required></label>
        </div>
        <p class="guild-msg" aria-live="polite"></p>
        <button type="submit" class="btn btn-primary">Found Guild</button>
      </form>
      <form class="guild-form${t === "join" ? "" : " hidden"}" data-gform="join" autocomplete="off" novalidate>
        <label class="field"><span>Invite Code</span>
          <input class="code" type="text" name="gcode" maxlength="32" placeholder="EXE-9F2A" required></label>
        <p class="guild-msg" aria-live="polite"></p>
        <button type="submit" class="btn btn-primary">Join Guild</button>
      </form>`;
  }

  function guildHallHTML(g) {
    const top = Math.max(1, ...g.members.map((m) => m.power));
    const myPos = g.members.findIndex((m) => m.is_me) + 1;
    const rows = g.members
      .map((m, i) => {
        const pos = i + 1;
        const rank = rankFor(m.level);
        const pct = Math.max(2, (m.power / top) * 100).toFixed(1);
        // My own row uses my live local stats; others use whatever the RPC returned.
        const cls = m.is_me && state.profile ? hunterClass(state.profile) : hasStats(m) ? hunterClass(m) : null;
        return `<li class="lb-row${pos <= 3 ? ` pos-${pos}` : ""}${m.is_me ? " me" : ""}">
          <span class="lb-pos">#${pos}</span>
          <span class="lb-avatar">${HunterAvatar.render(m.level, { size: 32 })}</span>
          <div class="lb-main">
            <div class="lb-name">
              <span class="nm">${esc((m.hunter_name || "").trim() || FALLBACK_NAME)}</span>
              ${m.is_owner ? CROWN_SVG : ""}
              ${m.is_me ? `<span class="pill-you">YOU</span>` : ""}
            </div>
            <div class="lb-meta">
              <span class="lb-rank r-${rank}">${rank}-RANK</span>
              ${cls ? `<span class="class-pill sm" data-class="${cls}">${cls}</span>` : ""}
              <span>LV <b class="mono">${m.level}</b></span>
              <span class="mono">${m.xp} XP</span>
              <span title="Streak">🔥 ${m.streak}d</span>
            </div>
            <div class="lb-bar" title="${pct}% of the #1 Hunter's power"><div style="width:${pct}%"></div></div>
          </div>
          <div class="lb-power"><div class="mono">${m.power}</div><div class="micro">POWER</div></div>
        </li>`;
      })
      .join("");
    const n = g.members.length;
    return `<div class="guild-head">
        <div>
          <div class="guild-name"><span class="guild-tag">[${esc(g.tag)}]</span>${esc(g.name)}</div>
          <div class="micro guild-meta">${n} ${n === 1 ? "MEMBER" : "MEMBERS"}${myPos ? ` · YOU ARE #${myPos}` : ""}</div>
        </div>
        <div class="guild-power"><div class="micro">TOTAL POWER</div><div class="mono">${g.total_power}</div></div>
      </div>
      <div class="guild-invite">
        <button class="invite-code" data-gact="copy-code" title="Copy invite code">${esc(g.invite_code)}${COPY_SVG}</button>
        <button class="btn btn-sm" data-gact="copy-link">Copy Invite Link</button>
        <button class="btn btn-ghost btn-sm" data-gact="refresh">Refresh</button>
      </div>
      <ol class="leaderboard">${rows}</ol>
      <div class="guild-foot"><button class="btn-link" data-gact="leave">Leave Guild</button></div>`;
  }

  // ---------- actions ----------
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (err) { /* ignore */ }
      ta.remove();
      return ok;
    }
  }

  function setGuildMsg(form, text) {
    const m = form.querySelector(".guild-msg");
    if (m) m.textContent = text;
  }

  async function createGuild(form) {
    const name = cleanName(form.elements.gname.value);
    const tag = form.elements.gtag.value.trim().toUpperCase();
    if (name.length < 2) return setGuildMsg(form, "Guild name must be 2–24 characters.");
    if (!/^[A-Z]{2,5}$/.test(tag)) return setGuildMsg(form, "Tag must be 2–5 letters (A–Z).");
    setGuildMsg(form, "");
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    btn.textContent = "Founding...";
    try {
      const { data, error } = await sb.rpc("create_guild", { p_name: name, p_tag: tag });
      if (error) throw error;
      const g = firstRow(data) || {};
      SFX.dungeonClear();
      toast(`[ GUILD FOUNDED ] [${g.tag || tag}] ${g.name || name}${g.invite_code ? `. Invite code: ${g.invite_code}` : ""}`, "success", 6000);
      await loadGuild();
    } catch (e) {
      setGuildMsg(form, friendly(e));
      btn.disabled = false;
      btn.textContent = "Found Guild";
    }
  }

  async function joinFromForm(form) {
    const code = cleanCode(form.elements.gcode.value);
    if (code.length < 3) return setGuildMsg(form, "Paste a valid invite code, e.g. EXE-9F2A.");
    setGuildMsg(form, "");
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    btn.textContent = "Scanning...";
    const found = await openInvitePreview(code, "form");
    btn.disabled = false;
    btn.textContent = "Join Guild";
    if (!found) setGuildMsg(form, `No guild found for code ${code}.`);
  }

  /** Looks up a code and shows the [ GUILD INVITATION ] modal. Returns false if not found. */
  async function openInvitePreview(code, source) {
    let preview = null;
    try {
      const { data, error } = await sb.rpc("preview_guild_by_code", { p_code: code });
      if (error) throw error;
      preview = firstRow(data);
    } catch (e) {
      toast(`Invitation check failed: ${friendly(e)}`, "error");
      return source === "form"; // form shows its own message only for "not found"
    }
    if (!preview || !preview.id) {
      if (source === "link") {
        setPendingInvite(null);
        toast(`[ SYSTEM ] Invitation ${code} is invalid or has expired.`, "error");
      }
      return false;
    }

    const current = guildUI.guild;
    if (current && current.id === preview.id) {
      if (source === "link") setPendingInvite(null);
      toast(`You're already a member of [${preview.tag}] ${preview.name}.`);
      return true;
    }

    pendingPreview = { ...preview, code, source };
    $("#invite-guild").innerHTML = `<span class="guild-tag">[${esc(preview.tag)}]</span>${esc(preview.name)}`;
    const n = num(preview.member_count);
    $("#invite-members").textContent = `${n} ${n === 1 ? "MEMBER" : "MEMBERS"} · CODE ${preview.invite_code || code}`;
    const warn = $("#invite-warn");
    warn.classList.toggle("hidden", !current);
    if (current) warn.textContent = `You are currently in [${current.tag}] ${current.name}. Accepting will leave it.`;
    const accept = $("#invite-accept");
    accept.disabled = false;
    accept.textContent = current ? "Leave & Join" : "Accept Invitation";
    SFX.timerStart();
    openModal("#invite-modal");
    return true;
  }

  async function acceptInvite() {
    const p = pendingPreview;
    if (!p) return;
    const btn = $("#invite-accept");
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Joining...";
    try {
      if (guildUI.guild && guildUI.guild.id !== p.id) {
        const r = await sb.rpc("leave_guild");
        if (r.error) throw r.error;
        guildUI.guild = null;
      }
      const { error } = await sb.rpc("join_guild_by_code", { p_code: p.invite_code || p.code });
      if (error) throw error;
      pendingPreview = null;
      setPendingInvite(null);
      closeModal("#invite-modal");
      SFX.levelUp();
      toast(`[ GUILD JOINED ] Welcome to [${p.tag}] ${p.name}.`, "success", 5000);
      await loadGuild();
      const card = $(".card-guild");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      toast(`Could not join guild: ${friendly(e)}`, "error", 5000);
      btn.disabled = false;
      btn.textContent = label;
      loadGuild({ quiet: true }); // re-sync in case we left the old guild
    }
  }

  function declineInvite() {
    const p = pendingPreview;
    pendingPreview = null;
    closeModal("#invite-modal");
    if (p && p.source === "link") {
      setPendingInvite(null);
      toast("Invitation declined.");
    }
  }

  async function leaveGuild() {
    const g = guildUI.guild;
    if (!g) return;
    const me = g.members.find((m) => m.is_me);
    const leaderNote = me && me.is_owner && g.members.length > 1 ? "\nYou are the guild leader." : "";
    const ok = await confirmBox(
      "[ Leave Guild ]",
      `Leave [${g.tag}] ${g.name}?${leaderNote}\nYou can rejoin later with an invite code.`,
      "Leave Guild"
    );
    if (!ok) return;
    try {
      const { error } = await sb.rpc("leave_guild");
      if (error) throw error;
      guildUI.guild = null;
      guildUI.tab = "create";
      renderGuild(true);
      toast(`You left [${g.tag}] ${g.name}.`);
    } catch (e) {
      toast(`Could not leave guild: ${friendly(e)}`, "error");
    }
  }

  async function onGuildClick(e) {
    const tabBtn = e.target.closest("[data-gtab]");
    if (tabBtn) {
      guildUI.tab = tabBtn.dataset.gtab;
      $$("#guild-body [data-gtab]").forEach((b) => b.classList.toggle("active", b === tabBtn));
      $$("#guild-body [data-gform]").forEach((f) => f.classList.toggle("hidden", f.dataset.gform !== guildUI.tab));
      const input = $(`#guild-body [data-gform="${guildUI.tab}"] input`);
      if (input) input.focus();
      return;
    }
    const act = e.target.closest("[data-gact]");
    if (!act) return;
    const g = guildUI.guild;
    switch (act.dataset.gact) {
      case "refresh":
        act.disabled = true;
        await loadGuild();
        SFX.click();
        if (guildUI.guild) toast("[ SYSTEM ] Guild leaderboard refreshed.");
        break;
      case "copy-link":
        if (g && (await copyText(inviteLink(g.invite_code)))) toast("Invite link copied. Send it to your allies.", "success");
        else toast("Could not access the clipboard.", "error");
        break;
      case "copy-code":
        if (g && (await copyText(g.invite_code))) toast(`Invite code ${g.invite_code} copied.`, "success");
        else toast("Could not access the clipboard.", "error");
        break;
      case "leave":
        leaveGuild();
        break;
    }
  }

  function onGuildSubmit(e) {
    const form = e.target.closest("[data-gform]");
    if (!form) return;
    e.preventDefault();
    if (form.dataset.gform === "create") createGuild(form);
    else joinFromForm(form);
  }

  /** Runs once the dashboard is visible: load the guild, then offer any pending invite. */
  async function afterAppReady() {
    await loadGuild({ quiet: true });
    const code = getPendingInvite();
    if (code && user) openInvitePreview(code, "link");
  }

  function resetGuild() {
    clearTimeout(guildRefreshTimer);
    guildLoadSeq++;
    guildUI.guild = null;
    guildUI.loaded = false;
    guildUI.error = null;
    guildUI.view = null;
    guildUI.tab = "create";
    pendingPreview = null;
  }

  // ------------------------------------------------------------------
  // Modals
  // ------------------------------------------------------------------
  let confirmResolve = null;

  function openModal(sel) {
    const m = $(sel);
    m.classList.remove("hidden");
    const first = m.querySelector("input, button.btn-primary");
    if (first) setTimeout(() => first.focus(), 30);
  }
  function closeModal(sel) {
    $(sel).classList.add("hidden");
  }

  function confirmBox(title, body, okLabel = "Confirm") {
    $("#confirm-title").textContent = title;
    $("#confirm-body").textContent = body;
    $("#confirm-ok").textContent = okLabel;
    openModal("#confirm-modal");
    return new Promise((resolve) => (confirmResolve = resolve));
  }
  function settleConfirm(val) {
    closeModal("#confirm-modal");
    if (confirmResolve) confirmResolve(val);
    confirmResolve = null;
  }

  // ------------------------------------------------------------------
  // Screens + auth
  // ------------------------------------------------------------------
  function showScreen(name) {
    $("#boot").classList.toggle("hidden", name !== "boot");
    $("#auth-screen").classList.toggle("hidden", name !== "auth");
    $("#app").classList.toggle("hidden", name !== "app");
  }

  function setBoot(text, isError = false) {
    $("#boot-text").textContent = text;
    $("#boot-text").classList.toggle("error", isError);
    $("#boot-actions").classList.toggle("hidden", !isError);
  }

  let authMode = "signin";
  function setAuthMode(mode) {
    authMode = mode;
    $$(".auth-tabs .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
    $("#auth-submit").textContent = mode === "signin" ? "[ Enter the System ]" : "[ Awaken as Hunter ]";
    $("#auth-password").autocomplete = mode === "signin" ? "current-password" : "new-password";
    setAuthMsg("");
  }
  function setAuthMsg(msg, kind = "") {
    const f = $("#auth-foot");
    f.textContent = msg;
    f.className = `auth-foot ${kind}`;
  }

  async function submitAuth(e) {
    e.preventDefault();
    if (!sb) return;
    const email = $("#auth-email").value.trim();
    const password = $("#auth-password").value;
    if (!email || !/\S+@\S+\.\S+/.test(email)) return setAuthMsg("Enter a valid email.", "err");
    if (password.length < 6) return setAuthMsg("Password must be at least 6 characters.", "err");

    const btn = $("#auth-submit");
    btn.disabled = true;
    btn.textContent = "[ Verifying... ]";
    SFX.unlock();
    try {
      if (authMode === "signin") {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
        setAuthMsg("Access granted.", "ok");
      } else {
        const { data, error } = await sb.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: location.origin + location.pathname },
        });
        if (error) throw error;
        if (!data.session) {
          setAuthMode("signin");
          setAuthMsg("Hunter registered. Confirm via the link in your email, then sign in.", "ok");
        }
      }
    } catch (err) {
      setAuthMsg(friendly(err), "err");
    } finally {
      btn.disabled = false;
      btn.textContent = authMode === "signin" ? "[ Enter the System ]" : "[ Awaken as Hunter ]";
    }
  }

  async function signOut() {
    const btn = $("#signout-btn");
    btn.disabled = true;
    try {
      await chain; // let queued writes finish first
      const { error } = await sb.auth.signOut();
      if (error) throw error;
    } catch (e) {
      toast(`Sign out failed: ${friendly(e)}`, "error");
    } finally {
      btn.disabled = false;
    }
  }

  function teardown() {
    stopTick();
    dungeon.running = false;
    user = null;
    bootedFor = null;
    bootToken++;
    state.profile = null;
    state.quests = [];
    state.bosses = [];
    syncErr = false;
    shownAvatarRank = null;
    shownClass = null;
    resetGuild();
    resetPenaltyUI();
    document.title = BASE_TITLE;
    $$(".modal").forEach((m) => m.classList.add("hidden"));
    toggleQuestForm(false);
    renderInviteBanner(); // a pending invite survives sign-out
  }

  async function handleSession(session) {
    if (!session || !session.user) {
      if (user || bootedFor) teardown();
      showScreen("auth");
      return;
    }
    if (bootedFor === session.user.id) return;

    if (user) teardown();
    bootedFor = session.user.id;
    user = session.user;
    const token = ++bootToken;

    showScreen("boot");
    setBoot("SYNCING HUNTER DATA...");
    try {
      const data = await fetchAll();
      if (token !== bootToken) return;
      if (!data) return showOnboarding(); // first login: no profile row yet
      apply(data);
      renderAll();
      loadDungeon();
      showScreen("app");
      toast(`Welcome back, Hunter ${state.profile.hunter_name}.`);
      checkPenaltyOnEntry();
      afterAppReady();
    } catch (e) {
      if (token !== bootToken) return;
      console.error("[LIFE OS] boot", e);
      bootedFor = null;
      setBoot(`SYSTEM ERROR: ${friendly(e)}`, true);
    }
  }

  function renderAll() {
    renderProfile();
    renderQuests();
    renderBosses();
    renderSync();
  }

  function renderMute() {
    const m = SFX.isMuted();
    const b = $("#mute-btn");
    b.classList.toggle("muted", m);
    b.setAttribute("aria-label", m ? "Unmute sound" : "Mute sound");
    b.title = m ? "Sound off" : "Sound on";
  }

  // ------------------------------------------------------------------
  // Event wiring
  // ------------------------------------------------------------------
  function bindUI() {
    // Mobile browsers only allow audio after a gesture.
    document.addEventListener("pointerdown", () => SFX.unlock(), { once: true });

    // Auth
    $$(".auth-tabs .seg-btn").forEach((b) => b.addEventListener("click", () => setAuthMode(b.dataset.mode)));
    $("#auth-form").addEventListener("submit", submitAuth);

    // Header
    $("#mute-btn").addEventListener("click", () => {
      SFX.toggle();
      renderMute();
      SFX.click();
    });
    $("#signout-btn").addEventListener("click", signOut);

    // Boot errors
    $("#boot-retry").addEventListener("click", async () => {
      if (!sb) return location.reload();
      setBoot("RETRYING...");
      const { data } = await sb.auth.getSession();
      handleSession(data.session);
    });
    $("#boot-signout").addEventListener("click", () => sb && sb.auth.signOut());

    // Quests
    $("#quest-list").addEventListener("click", (e) => {
      if (e.target.closest('[data-act="first-quest"]')) return toggleQuestForm(true);
      const li = e.target.closest(".quest");
      if (!li) return;
      const id = li.dataset.id;
      if (e.target.closest('[data-act="delete"]')) return deleteQuest(id);
      toggleQuest(id, li.querySelector(".q-check"));
    });
    $("#quest-add-toggle").addEventListener("click", () => toggleQuestForm(true));
    $("#quest-cancel").addEventListener("click", () => toggleQuestForm(false));
    $("#quest-form").addEventListener("submit", addQuest);
    $("#new-day-btn").addEventListener("click", newDayReset);

    // Bosses
    $("#boss-list").addEventListener("click", (e) => {
      if (e.target.closest('[data-act="first-boss"]')) return openBossModal();
      const li = e.target.closest(".boss");
      if (!li) return;
      const id = li.dataset.id;
      if (e.target.closest('[data-act="delete"]')) return deleteBoss(id);
      const atk = e.target.closest('[data-act="attack"]');
      if (atk) attackBoss(id, li, atk);
    });
    $("#boss-add-btn").addEventListener("click", openBossModal);
    $("#boss-form").addEventListener("submit", addBoss);

    // Hunter name
    $("#name-edit-btn").addEventListener("click", openRenameModal);
    $("#rename-form").addEventListener("submit", submitRename);

    // Avatar codex
    $("#avatar-portrait").addEventListener("click", openCodex);

    // Penalty quest
    $("#penalty-timer-btn").addEventListener("click", togglePenaltyTimer);
    $("#penalty-tasks").addEventListener("click", (e) => {
      const b = e.target.closest("[data-ptask]");
      if (b) togglePenaltyTask(Number(b.dataset.ptask));
    });

    // Guild hall
    $("#guild-body").addEventListener("click", onGuildClick);
    $("#guild-body").addEventListener("submit", onGuildSubmit);
    $("#invite-accept").addEventListener("click", acceptInvite);
    $("#invite-decline").addEventListener("click", declineInvite);

    // Onboarding
    $("#onboard-form").addEventListener("submit", submitOnboarding);
    $("#onboard-signout").addEventListener("click", () => sb && sb.auth.signOut());

    // Dungeon
    $("#preset-seg").addEventListener("click", (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b || dungeon.running) return;
      dungeon.duration = Number(b.dataset.min) * 60;
      dungeon.remaining = dungeon.duration;
      saveDungeon();
      SFX.click();
      renderDungeon();
    });
    $("#stat-seg").addEventListener("click", (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b) return;
      dungeon.stat = b.dataset.stat;
      saveDungeon();
      SFX.click();
      renderDungeon();
    });
    $("#timer-start").addEventListener("click", startDungeon);
    $("#timer-pause").addEventListener("click", pauseDungeon);
    $("#timer-reset").addEventListener("click", resetDungeon);

    // Modals
    $$(".modal").forEach((m) =>
      m.addEventListener("click", (e) => {
        // Onboarding must be completed; invitations need an explicit Accept/Decline.
        if (m.id === "onboard-modal" || m.id === "invite-modal") return;
        if (e.target === m || e.target.closest("[data-close]")) {
          if (m.id === "confirm-modal") settleConfirm(false);
          else closeModal(`#${m.id}`);
        }
      })
    );
    $("#confirm-ok").addEventListener("click", () => settleConfirm(true));
    $("#confirm-cancel").addEventListener("click", () => settleConfirm(false));

    // Level-up overlay
    $("#levelup").addEventListener("click", hideLevelUp);

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!$("#levelup").classList.contains("hidden")) return hideLevelUp();
      if (!$("#confirm-modal").classList.contains("hidden")) return settleConfirm(false);
      if (!$("#boss-modal").classList.contains("hidden")) return closeModal("#boss-modal");
      if (!$("#rename-modal").classList.contains("hidden")) return closeModal("#rename-modal");
      if (!$("#codex-modal").classList.contains("hidden")) return closeModal("#codex-modal");
      if (!$("#quest-form").classList.contains("hidden")) toggleQuestForm(false);
    });

    // Pull fresh data when returning to the app (e.g. after using another device).
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || !user || !state.profile) return;
      if (dungeon.endAt && dungeon.endAt <= Date.now()) onTick();
      if (penalty && penalty.timerEnd) onPenaltyTick();
      const gap = touchActive(); // the app was left open across days
      if (gap >= 2) enterPenalty("missed", gap);
      if (pending === 0 && Date.now() - lastFetch > 20000) refetch();
      if (guildUI.guild) scheduleGuildRefresh(500);
    });
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  function init() {
    setupPWA();
    captureTestFlag();
    captureInviteFromURL();
    renderInviteBanner();
    buildRadar();
    bindUI();
    renderMute();
    setAuthMode("signin");

    const ready = typeof LIFE_OS_CONFIG_READY !== "undefined" && LIFE_OS_CONFIG_READY;
    if (!ready) {
      $("#setup-banner").classList.remove("hidden");
      showScreen("auth");
      $$("#auth-form input, #auth-form button").forEach((el) => (el.disabled = true));
      setAuthMsg("System offline: waiting for your Supabase key in config.js.", "err");
      return;
    }

    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      showScreen("boot");
      setBoot("SYSTEM ERROR: Could not load the Supabase SDK. Check your connection and reload.", true);
      $("#boot-signout").classList.add("hidden");
      return;
    }

    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });

    // Defer so we never await Supabase calls inside the auth callback.
    sb.auth.onAuthStateChange((_event, session) => setTimeout(() => handleSession(session), 0));
    sb.auth.getSession().then(({ data }) => handleSession(data.session));
  }

  init();
})();
