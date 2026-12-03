/* ==========================================================================
   LIFE OS — avatar.js
   Hand-crafted 16x16 pixel-art Hunter sprites, one evolution per Rank.
   Renders crisp SVG (shape-rendering="crispEdges"). No images, no deps.
   Exposes a global `HunterAvatar`:
     HunterAvatar.STAGES               -> the 6 evolution stages
     HunterAvatar.stageFor(level)      -> stage object for a level
     HunterAvatar.render(level, opts)  -> SVG markup string
       opts: { size = 64, silhouette = false, animated = true, fx = true }
     Use sizes that are whole multiples of 16 (32, 64, 96...) so every sprite
     pixel maps to a whole number of screen pixels. The viewBox is exactly
     16x16; aura/FX pixels render outside it via overflow: visible.
   ========================================================================== */

const HunterAvatar = (() => {
  const STAGES = [
    { rank: "E", title: "ROOKIE",         min: 1,  max: 4 },
    { rank: "D", title: "SCOUT",          min: 5,  max: 9 },
    { rank: "C", title: "STRIKER",        min: 10, max: 14 },
    { rank: "B", title: "VANGUARD",       min: 15, max: 19 },
    { rank: "A", title: "ELITE ASSASSIN", min: 20, max: 29 },
    { rank: "S", title: "SHADOW MONARCH", min: 30, max: null },
  ];

  function stageFor(level) {
    const lv = Math.max(1, Number(level) || 1);
    for (let i = STAGES.length - 1; i >= 0; i--) if (lv >= STAGES[i].min) return STAGES[i];
    return STAGES[0];
  }

  /* ------------------------------------------------------------------
     Sprites: 16 rows x 16 columns. "." is transparent; every other
     character is a palette key for that rank.
     Shared keys: o outline · h hood/hair · H shade · s skin · S skin shade
     e eyes · b body · B body shade · a accent · l belt · p pants · f boots
     w/W blade + highlight · x/X second blade · g guard/handle
     v visor · r/R pauldron · k/K shadow + cloak · c crown/horns
     ------------------------------------------------------------------ */
  const SPRITES = {
    // E: ROOKIE: dark hoodie, iron dagger
    E: [
      "................",
      ".....oooooo.....",
      "....ohhhhhho....",
      "...ohhhhhhhho...",
      "...ohHssssHho...",
      "...ohsesseshow..",
      "...ohSssssShow..",
      "....oHhhhhHo.w..",
      "...ohhhhhhhhow..",
      "..ohhhhhhhhhhw..",
      "..ohHhhhhhhHggg.",
      "..osHaaaaaaHss..",
      "...oppppppppog..",
      "...opppoopppo...",
      "...offfoofffo...",
      "...oooo..oooo...",
    ],
    // D: SCOUT: visor band, reinforced vest, steel dagger, ice-blue eyes
    D: [
      "................",
      "................",
      ".....oooooo.....",
      "....ohhhhhho....",
      "...ohhhhhhhhoW..",
      "...ovvvvvvvvow..",
      "...ohsesseshow..",
      "....oSssssSo.w..",
      "...obaabbaabow..",
      "..obbaBbbBabbw..",
      "..obBaabbaaBggg.",
      "..osBllllllBss..",
      "...oppppppppog..",
      "...opppoopppo...",
      "...offfoofffo...",
      "...oooo..oooo...",
    ],
    // C: STRIKER: tactical armor, cyan trim, glowing cyan blade, electric eyes
    C: [
      "................",
      "................",
      ".....oooooo..W..",
      "....ohhhhhho.W..",
      "...ohhhhhhhhow..",
      "...ohHhhhhHhow..",
      "...ohsesseshow..",
      "....oSssssSo.w..",
      "...oaBbbbbBaow..",
      "..obBbbbbbbBbw..",
      "..obBbaabbBbggg.",
      "..osBaaaaaaBss..",
      "...oppppppppog..",
      "...opppoopppo...",
      "...offfoofffo...",
      "...oooo..oooo...",
    ],
    // B: VANGUARD: armored pauldrons, dual reverse-grip glowing daggers
    B: [
      "................",
      "................",
      ".....oooooo.....",
      "....ohaaaaho....",
      "...ohhhhhhhho...",
      "...ohHhhhhHho...",
      "...ohsessesho...",
      "....oSssssSo....",
      ".orrRbbbbbbRrro.",
      ".oRRbBbaabBbRRo.",
      "..obBbbbbbbBbo..",
      "..gsBaaaaaaBsg..",
      "..woppppppppow..",
      "..wopppoopppow..",
      "..WofffoofffoW..",
      "...oooo..oooo...",
    ],
    // A: ELITE ASSASSIN: shadow hood, glowing visor, twin cyan/indigo blades
    A: [
      "................",
      "......oooo......",
      ".....ohhhho.....",
      "....ohhhhhho....",
      "...ohhhhhhhho...",
      "...ohHkkkkHho...",
      "...ohvvvvvvho...",
      "....oHkkkkHo....",
      "...oaaaaaaaao...",
      "..ohbBbbbbBbho..",
      "..ohBbbaabbBho..",
      "..gsBllllllBsg..",
      "..woppppppppox..",
      "..wopppoopppox..",
      "..WofffoofffoX..",
      "..woooo..oooox..",
    ],
    // S: SHADOW MONARCH: obsidian-violet cloak, horned crown, twin luminous blades
    S: [
      "...c........c...",
      "...co.oooo.oc...",
      "....cohhhhoc....",
      "....ohhhhhho....",
      "...ohhhhhhhho...",
      "...ohkkkkkkho...",
      "...ohkekkekho...",
      "...KoKkkkkKoK...",
      "..KKaabbbbaaKK..",
      ".KkKbbbbbbbbKkK.",
      ".KkgsbbaabbsgkK.",
      "KkkwBaaaaaaBxkkK",
      "KkkwppppppppxkkK",
      "KkKwpppkkpppxKkK",
      ".KKWfffkkfffXKK.",
      "..K.Koo..ooK.K..",
    ],
  };

  const SKIN = { s: "#C9A58A", S: "#A5836B" };

  const PALETTES = {
    E: { ...SKIN, o: "#3A4660", h: "#2A3345", H: "#1D2433", e: "#0E131D", a: "#4A5670",
         p: "#232B3B", f: "#141A26", w: "#9AA3AD", g: "#6B4F3A" },
    D: { ...SKIN, o: "#2B3A52", h: "#3B2F2A", v: "#5D7FA3", e: "#BFEFFF", b: "#3A4A5E",
         B: "#2B3848", a: "#5F7A98", l: "#4A3A2C", p: "#2A3446", f: "#161D2A",
         w: "#D4DDE6", W: "#FFFFFF", g: "#5B6676" },
    C: { ...SKIN, o: "#0E2238", h: "#1A2436", H: "#26334A", e: "#3FB8FF", b: "#141D2E",
         B: "#0D1422", a: "#00D4FF", p: "#182234", f: "#0B111C",
         w: "#7DF0FF", W: "#E6FDFF", g: "#2B3A52" },
    B: { ...SKIN, o: "#0F2A44", h: "#22324A", H: "#2E4060", e: "#5FE0FF", r: "#3A5578",
         R: "#2A3F5C", b: "#18243A", B: "#101A2C", a: "#00D4FF", p: "#1A2538",
         f: "#0D1420", w: "#58E6FF", W: "#E0FBFF", g: "#41597A" },
    A: { ...SKIN, o: "#120F2E", h: "#141A2E", H: "#1F2742", k: "#06080F", v: "#00E5FF",
         a: "#3B2F7A", b: "#121A2C", B: "#0B1120", l: "#2A2F55", g: "#2A3350",
         p: "#121A2A", f: "#090D16", w: "#4FE8FF", W: "#E0FBFF", x: "#7B6CFF", X: "#D6D0FF" },
    S: { s: "#BFA08A", S: "#9A7D6A", c: "#B98CFF", o: "#1A0F33", h: "#1B1430", k: "#0C0718",
         K: "#2A1650", e: "#7FF3FF", a: "#8A5CFF", b: "#120D22", B: "#0B0816",
         g: "#3A2A66", p: "#100B1E", f: "#08050F", w: "#5FF0FF", W: "#E6FDFF",
         x: "#A97BFF", X: "#F0E6FF" },
  };

  /** Keys that get a soft bloom layer (eyes, blades, energy trim). */
  const GLOW_KEYS = {
    E: "",
    D: "e",
    C: "ewW",
    B: "ewW",
    A: "vwWxX",
    S: "ewWxXc",
  };

  /** Extra animated pixels: [x, y, kind, color]. Coordinates may sit outside 0..15. */
  const CYAN = "#7DF0FF", INDIGO = "#8C7CFF", VIOLET = "#A97BFF", DEEP = "#6B3FD6";
  const FX = {
    E: [],
    D: [],
    C: [[15, 5, "spark", CYAN], [0, 8, "spark", CYAN]],
    B: [[-1, 2, "spark", CYAN], [16, 4, "spark", CYAN], [0, 9, "spark", CYAN],
        [16, 11, "spark", CYAN], [14, 0, "spark", CYAN], [1, 5, "spark", CYAN]],
    A: [[-1, 3, "spark", CYAN], [16, 6, "spark", INDIGO], [-1, 11, "spark", INDIGO],
        [16, 13, "spark", CYAN], [3, -1, "spark", INDIGO], [12, -1, "spark", CYAN]],
    S: [[-1, 15, "flame", VIOLET], [0, 13, "flame", DEEP], [-1, 10, "flame", VIOLET],
        [16, 15, "flame", VIOLET], [15, 13, "flame", DEEP], [16, 9, "flame", VIOLET],
        [1, 16, "flame", DEEP], [14, 16, "flame", DEEP], [4, 16, "flame", VIOLET],
        [11, 16, "flame", VIOLET], [7, 16, "flame", DEEP], [8, -2, "spark", CYAN],
        [2, -1, "spark", VIOLET], [13, -1, "spark", CYAN]],
  };
  const RING = { A: "#7B6CFF", S: "#A97BFF" };

  const SIL_FILL = "#0B111F";
  const SIL_EDGE = "#18223A";

  let uid = 0;

  function render(level, opts = {}) {
    const { size = 64, silhouette = false, animated = true, fx = true } = opts;
    const stage = opts.rank ? STAGES.find((s) => s.rank === opts.rank) || STAGES[0] : stageFor(level);
    const rank = stage.rank;
    const grid = SPRITES[rank];
    const pal = PALETTES[rank];
    const glowKeys = silhouette ? "" : GLOW_KEYS[rank];
    const id = `hav${++uid}`;

    let body = "";
    let glow = "";
    for (let y = 0; y < 16; y++) {
      const row = grid[y];
      let x = 0;
      while (x < 16) {
        const ch = row[x];
        if (ch === "." || !ch) { x++; continue; }
        let end = x;
        while (end + 1 < 16 && row[end + 1] === ch) end++;
        const fill = silhouette ? (ch === "o" ? SIL_EDGE : SIL_FILL) : pal[ch] || "#FF00FF";
        const rect = `<rect x="${x}" y="${y}" width="${end - x + 1}" height="1" fill="${fill}"/>`;
        body += rect;
        if (glowKeys.includes(ch)) glow += rect;
        x = end + 1;
      }
    }

    let fxSvg = "";
    if (!silhouette && fx) {
      FX[rank].forEach(([fx_, fy, kind, color], i) => {
        fxSvg += `<rect class="av-${kind}" x="${fx_}" y="${fy}" width="1" height="1" fill="${color}" style="animation-delay:${(i * 0.23).toFixed(2)}s"/>`;
      });
    }
    const ring = !silhouette && RING[rank]
      ? `<ellipse class="av-ring" cx="8" cy="15.6" rx="7.5" ry="1.7" fill="none" stroke="${RING[rank]}" stroke-width="0.5" shape-rendering="geometricPrecision"/>`
      : "";

    const classes = ["hunter-avatar", `av-${rank}`];
    if (animated && !silhouette) classes.push("av-anim");
    if (silhouette) classes.push("av-sil");

    return `<svg class="${classes.join(" ")}" width="${size}" height="${size}" viewBox="0 0 16 16" overflow="visible" shape-rendering="crispEdges" aria-hidden="true" focusable="false">
      <defs><filter id="${id}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="0.7"/></filter></defs>
      <ellipse class="av-shadow" cx="8" cy="16.3" rx="5" ry="0.8" fill="#000" opacity="0.55" shape-rendering="geometricPrecision"/>
      ${ring}
      <g class="av-body">${body}${glow ? `<g filter="url(#${id})" opacity="0.85">${glow}</g>` : ""}</g>
      ${fxSvg ? `<g class="av-fx">${fxSvg}</g>` : ""}
    </svg>`;
  }

  return { STAGES, stageFor, render };
})();
