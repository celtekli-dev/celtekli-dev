// Builds the SVG assets used by the profile README into assets/.
// Run: pnpm build
//
// Design constraints:
// - Transparent background, one file per GitHub theme, so nothing sits on the page as a coloured box.
// - All text is converted to outlines (Host Grotesk / Geist Mono), so it renders the same on every device.
// - Pure SVG + CSS. Animations only touch transform and opacity and live inside
//   `prefers-reduced-motion: no-preference`; without motion the image shows its final state.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import opentype from "opentype.js";
import wawoff2 from "wawoff2";

const TAGLINE = "Automate your work. Focus on growth.";
const [LINE1, LINE2] = ["Automate your work.", "Focus on growth."];
const DIGEST = createHash("sha256").update(TAGLINE, "utf8").digest("hex");

// Cinderhash palette (marka/2-renk-paleti): Sis #EDF1F7, Kobalt #2447E8, Gece #0D1433, Buz #C8D5FF, Gri #48526F.
// The artwork sits on GitHub's own page colour, so each theme maps the palette to what stays readable there:
// Kobalt carries shapes in both themes, but on the dark page text and glows use Buz, as the palette asks on Gece.
// `muted`, `rest` and the dark `line` are Buz or Gri mixed into the page colour, not extra brand colours.
const KOBALT = "#2447E8";
const THEMES = {
  dark: { fg: "#FFFFFF", muted: "#909AB9", line: "#2B3557", accent: KOBALT, glow: "#C8D5FF", rest: "#61697F" },
  light: { fg: "#0D1433", muted: "#48526F", line: "#C8D5FF", accent: KOBALT, glow: KOBALT, rest: "#9197A9" },
};

// Cinderhash mark, viewBox 0 0 1921 2220.
const LOGO = "M795 1L0 488L1 1718L794 2219L1254 1954L1254 1411L790 1670L451 1463L440 754L794 541L794 913L1251 637L1254 261ZM1473 153L1470 173L1457 790L1197 790L791 1027L790 1543L1254 1285L1480 1285L1480 2063L1921 1798L1921 417Z";
const LOGO_RATIO = 1921 / 2220;

const r = (n) => Math.round(n * 10) / 10;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---------- fonts ----------

// Host Grotesk ships as WOFF2 only, which opentype.js cannot read, so those files are unpacked first.
async function loadFont(pkg, file) {
  let buf = readFileSync(new URL(`../node_modules/@fontsource/${pkg}/files/${file}`, import.meta.url));
  if (file.endsWith(".woff2")) buf = Buffer.from(await wawoff2.decompress(buf));
  return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}
// Each entry is a fallback chain: the first font that has the glyph wins.
const FONTS = {
  sans600: [await loadFont("host-grotesk", "host-grotesk-latin-600-normal.woff2")],
  mono400: [await loadFont("geist-mono", "geist-mono-latin-400-normal.woff"), await loadFont("geist-mono", "geist-mono-latin-ext-400-normal.woff")],
  mono500: [await loadFont("geist-mono", "geist-mono-latin-500-normal.woff"), await loadFont("geist-mono", "geist-mono-latin-ext-500-normal.woff")],
};

// Serialises outline commands ourselves: one decimal is plenty at these sizes and keeps the files small.
function pathData(path) {
  let d = "";
  for (const c of path.commands) {
    if (c.type === "M" || c.type === "L") d += `${c.type}${r(c.x)} ${r(c.y)}`;
    else if (c.type === "Q") d += `Q${r(c.x1)} ${r(c.y1)} ${r(c.x)} ${r(c.y)}`;
    else if (c.type === "C") d += `C${r(c.x1)} ${r(c.y1)} ${r(c.x2)} ${r(c.y2)} ${r(c.x)} ${r(c.y)}`;
    else if (c.type === "Z") d += "Z";
  }
  if (d.includes("NaN")) throw new Error("Invalid outline data");
  return d;
}

// Lays out a string and returns one outline per character plus the total width.
function layout(str, size, font, tracking = 0) {
  const chain = FONTS[font];
  const chars = [];
  let x = 0;
  let prev = null;
  for (const ch of str) {
    const face = chain.find((f) => f.charToGlyph(ch).index !== 0);
    if (!face) throw new Error(`No glyph for "${ch}" in ${font}`);
    const glyph = face.charToGlyph(ch);
    const scale = size / face.unitsPerEm;
    if (prev && prev.face === face) x += (face.getKerningValue(prev.glyph, glyph) || 0) * scale;
    const at = x;
    chars.push({ ch, x: at, d: (ox, oy) => pathData(glyph.getPath(ox + at, oy, size)) });
    x += glyph.advanceWidth * scale + tracking * size;
    prev = { face, glyph };
  }
  return { chars, width: x - tracking * size };
}

// A whole string as a single path.
function text(str, x, y, size, font, fill, { tracking = 0, anchor = "start", attrs = "" } = {}) {
  const { chars, width } = layout(str, size, font, tracking);
  const ox = anchor === "middle" ? x - width / 2 : anchor === "end" ? x - width : x;
  const d = chars.map((c) => c.d(ox, y)).join("");
  return { svg: `<path fill="${fill}" d="${d}"${attrs ? ` ${attrs}` : ""}/>`, width };
}

const logo = (x, y, h, fill, attrs = "") =>
  `<path transform="translate(${r(x)} ${r(y)}) scale(${(h / 2220).toFixed(5)})" fill="${fill}" fill-rule="evenodd" d="${LOGO}"${attrs ? ` ${attrs}` : ""}/>`;

// Pointy-top hexagon, the same orientation as the logo.
function hex(cx, cy, rad) {
  const w = (Math.sqrt(3) * rad) / 2;
  return `M${r(cx)} ${r(cy - rad)}L${r(cx + w)} ${r(cy - rad / 2)}L${r(cx + w)} ${r(cy + rad / 2)}L${r(cx)} ${r(cy + rad)}L${r(cx - w)} ${r(cy + rad / 2)}L${r(cx - w)} ${r(cy - rad / 2)}Z`;
}

// Small deterministic PRNG so every build produces the same file.
function prng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function svgDoc({ w, h, title, desc, css, body }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-labelledby="t d">
<title id="t">${esc(title)}</title>
<desc id="d">${esc(desc)}</desc>
<style>
.fx{transform-box:fill-box;transform-origin:center}
.em{opacity:0}
@media (prefers-reduced-motion:no-preference){
${css.trim()}
}
</style>
${body}
</svg>
`;
}

// ---------- hero ----------

// One layout for every width: GitHub rewrites the media query of theme-aware <source> elements
// when a visitor picks a theme by hand, which would break a separate mobile variant.
// Sizes are chosen so the image still reads when the README column shrinks to about 360 px.
const HERO_W = 800;
const HERO_PAD = 4;

// The digest block: the tagline is typed, then its SHA-256 lights up digit by digit and cools down.
// Afterwards single digits keep lighting up at random.
function digestBlock(t, y) {
  const out = [];
  const rand = prng(0xc1de);
  const x = HERO_PAD;
  const labelSize = 19;
  const size = 35;
  const perRow = 32;
  const rowGap = 50;

  const pre = text("sha256(", x, y, labelSize, "mono400", t.muted);
  out.push(pre.svg);
  const quoted = layout(`"${TAGLINE}"`, labelSize, "mono400");
  const typeStart = 0.9;
  const perChar = 0.032;
  quoted.chars.forEach((c, i) => {
    out.push(`<path class="ty" style="animation-delay:${r2(typeStart + i * perChar)}s" fill="${t.fg}" d="${c.d(x + pre.width, y)}"/>`);
  });
  const typed = typeStart + quoted.chars.length * perChar;
  out.push(text(")", x + pre.width + quoted.width, y, labelSize, "mono400", t.muted, { attrs: `class="ty" style="animation-delay:${r2(typed)}s"` }).svg);

  // One outline per hex digit, reused for every occurrence. Groups of four fill the full width.
  const adv = layout("00", size, "mono500").chars[1].x;
  const groupGap = (HERO_W - 2 * HERO_PAD - perRow * adv) / (perRow / 4 - 1);
  const glyphDefs = [...new Set(DIGEST)].map((ch) => `<path id="x${ch}" d="${layout(ch, size, "mono500").chars[0].d(0, 0)}"/>`).join("");
  const first = y + 52;
  const start = typed + 0.25;
  const step = 0.028;
  [...DIGEST].forEach((ch, i) => {
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    const gx = r(x + col * adv + Math.floor(col / 4) * groupGap);
    const gy = r(first + row * rowGap);
    const at = start + i * step;
    const flickDur = 7 + rand() * 8;
    const flickDelay = start + DIGEST.length * step + 2 + rand() * flickDur;
    out.push(
      `<use href="#x${ch}" x="${gx}" y="${gy}" fill="${t.rest}" class="dg" style="animation-delay:${r2(at)}s"/>` +
        `<use href="#x${ch}" x="${gx}" y="${gy}" fill="${t.glow}" class="em" style="animation-delay:${r2(at)}s,${r2(flickDelay)}s;animation-duration:1.9s,${r2(flickDur)}s"/>`,
    );
  });
  return { svg: out.join("\n"), defs: glyphDefs, bottom: first + rowGap };
}
const r2 = (n) => Math.round(n * 100) / 100;

function hero(theme) {
  const t = THEMES[theme];
  const x = HERO_PAD;
  const block = digestBlock(t, 298);
  const line2 = text(LINE2, x + 13, 201, 62, "sans600", "#FFFFFF", { tracking: -0.04 });
  const h = Math.ceil(block.bottom + 26);
  const body = `<defs>${block.defs}</defs>
<g class="e">${logo(x, 6, 34, t.fg)}${text("Cinderhash", x + 42, 32, 25, "sans600", t.fg, { tracking: -0.03 }).svg}</g>
<g class="e" style="animation-delay:.1s">${text(LINE1, x - 3, 130, 62, "sans600", t.fg, { tracking: -0.04 }).svg}</g>
<rect class="blk" x="${x}" y="146" width="${r(line2.width + 30)}" height="76" rx="5" fill="${t.accent}"/>
<g class="e" style="animation-delay:.3s">${line2.svg}</g>
<path class="rule" d="M${x} 252.5H${HERO_W - x}" stroke="${t.line}"/>
${block.svg}`;
  const css = `
@keyframes enter{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
@keyframes appear{from{opacity:0}to{opacity:1}}
@keyframes ignite{0%{opacity:0}7%{opacity:1}100%{opacity:0}}
@keyframes flick{0%,100%{opacity:0}5%{opacity:.95}24%{opacity:0}}
@keyframes draw{from{transform:scaleX(0)}to{transform:none}}
.e{animation:enter .8s cubic-bezier(.16,1,.3,1) both}
.ty{animation:appear .01s linear both}
.dg{animation:appear .3s ease-out both}
.em{animation:ignite ease-out both,flick ease-in-out infinite}
.blk{transform-origin:${x}px 0;animation:draw .7s cubic-bezier(.16,1,.3,1) .12s both}
.rule{transform-origin:${x}px 0;animation:draw 1s cubic-bezier(.16,1,.3,1) .4s both}`;
  return svgDoc({
    w: HERO_W,
    h,
    title: "Cinderhash by Nazım Çeltekli",
    desc: `${TAGLINE} Below the headline, the tagline is typed out and turns into its SHA-256 digest (${DIGEST}), whose digits light up one after another.`,
    css,
    body,
  });
}

// ---------- network scan strip (Phrach-Net) ----------

// A probe travels along a network segment; each host lights up as the probe reaches it.
function scan(theme) {
  const t = THEMES[theme];
  const w = 800;
  const h = 92;
  const cy = h / 2;
  const x0 = 34;
  const x1 = w - 12;
  const cycle = 7;
  const sweep = 0.7; // share of the cycle the probe spends travelling
  const rand = prng(0x5ca9);
  const hosts = [];
  for (let i = 0; i < 11; i++) {
    const hx = 104 + i * 62 + (rand() - 0.5) * 22;
    const up = i % 2 === 0 ? -1 : 1;
    const stub = 14 + rand() * 12;
    const rad = 7 + rand() * 3.5;
    hosts.push({ x: hx, y: cy + up * (stub + rad), stubTo: cy + up * stub, rad });
  }
  const parts = hosts.map((n) => {
    const delay = ((n.x - x0) / (x1 - x0)) * sweep * cycle;
    return `<path d="M${r(n.x)} ${cy}V${r(n.stubTo)}" stroke="${t.line}"/>
<path d="${hex(n.x, n.y, n.rad)}" fill="none" stroke="${t.rest}" stroke-width="1.25"/>
<path class="em lit" style="animation-delay:${r2(delay)}s" d="${hex(n.x, n.y, n.rad)}" fill="${t.accent}" stroke="${t.accent}" stroke-width="1.25"/>`;
  });
  const body = `<path d="M${x0} ${cy}H${x1}" stroke="${t.line}"/>
${parts.join("\n")}
<path d="${hex(x0 - 14, cy, 15)}" fill="none" stroke="${t.fg}" stroke-width="1.5"/>
<path d="${hex(x0 - 14, cy, 5)}" fill="${t.accent}"/>
<circle class="em probe" cx="${x0}" cy="${cy}" r="3.5" fill="${t.glow}"/>`;
  const css = `
@keyframes probe{0%{opacity:0;transform:translateX(0)}3%{opacity:1}${sweep * 100 - 3}%{opacity:1}${sweep * 100}%,100%{opacity:0;transform:translateX(${x1 - x0}px)}}
@keyframes lit{0%{opacity:0}2%{opacity:1}12%{opacity:1}45%,100%{opacity:0}}
.probe{animation:probe ${cycle}s linear infinite}
.lit{animation:lit ${cycle}s ease-out infinite}`;
  return svgDoc({
    w,
    h,
    title: "Network scan",
    desc: "A probe travels along a network segment and each host lights up as it is discovered.",
    css,
    body,
  });
}

// ---------- closing mark ----------

function mark(theme) {
  const t = THEMES[theme];
  const w = 800;
  const h = 44;
  const cy = h / 2;
  const mid = w / 2;
  const lh = 24;
  const lw = lh * LOGO_RATIO;
  const body = `<defs>
<linearGradient id="l" x1="60" x2="${mid - 30}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${t.line}" stop-opacity="0"/><stop offset="1" stop-color="${t.line}"/></linearGradient>
<linearGradient id="r" x1="${mid + 30}" x2="${w - 60}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${t.line}"/><stop offset="1" stop-color="${t.line}" stop-opacity="0"/></linearGradient>
</defs>
<path d="M60 ${cy}.5H${mid - 30}" stroke="url(#l)"/>
<path d="M${mid + 30} ${cy}.5H${w - 60}" stroke="url(#r)"/>
${logo(mid - lw / 2, cy - lh / 2, lh, t.fg)}
${logo(mid - lw / 2, cy - lh / 2, lh, t.accent, 'class="em glow"')}`;
  const css = `
@keyframes glow{0%,100%{opacity:0}50%{opacity:1}}
.glow{animation:glow 6s ease-in-out infinite}`;
  return svgDoc({ w, h, title: "Cinderhash", desc: "The Cinderhash mark between two thin lines.", css, body });
}

// ---------- write ----------

mkdirSync(new URL("../assets/", import.meta.url), { recursive: true });
const files = [];
for (const theme of Object.keys(THEMES)) {
  files.push([`hero-${theme}.svg`, hero(theme)]);
  files.push([`scan-${theme}.svg`, scan(theme)]);
  files.push([`mark-${theme}.svg`, mark(theme)]);
}
for (const [name, svg] of files) {
  writeFileSync(new URL(`../assets/${name}`, import.meta.url), svg);
  console.log(name.padEnd(24), `${(Buffer.byteLength(svg) / 1024).toFixed(1)} KB`);
}
console.log(`sha256("${TAGLINE}") = ${DIGEST}`);
