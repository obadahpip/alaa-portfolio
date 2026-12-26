// Shared by the public site and the admin panel. No DOM access in this file.

export const LANGUAGES = ["en", "ar"];

export const CONTACT_FIELDS = ["whatsapp", "phone", "email", "instagram", "tiktok", "youtube", "facebook"];

const SOCIAL_BASE = {
  instagram: "https://www.instagram.com/",
  tiktok: "https://www.tiktok.com/@",
  youtube: "https://www.youtube.com/@",
  facebook: "https://www.facebook.com/",
};

/** Text in the requested language, or in the other one when it is empty. */
export function pick(text, lang) {
  if (!text) return "";
  return text[lang] || text.en || text.ar || "";
}

/** The page address for a contact value, or "" when the value can't be used. */
export function contactLink(field, value) {
  const v = String(value || "").trim();
  if (!v) return "";
  if (field === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? `mailto:${v}` : "";
  if (field === "whatsapp" || field === "phone") {
    let digits = v.replace(/[^\d+]/g, "").replace(/^00/, "+");
    // Jordanian numbers are usually written locally, as 07XXXXXXXX.
    if (/^0\d{8,9}$/.test(digits)) digits = `+962${digits.slice(1)}`;
    digits = digits.replace(/\+/g, "");
    if (!/^\d{8,15}$/.test(digits)) return "";
    return field === "whatsapp" ? `https://wa.me/${digits}` : `tel:+${digits}`;
  }
  if (/^https?:\/\//i.test(v)) {
    try {
      return new URL(v).href;
    } catch {
      return "";
    }
  }
  const handle = v.replace(/^@/, "");
  return SOCIAL_BASE[field] && /^[\w.\-]+$/.test(handle) ? SOCIAL_BASE[field] + handle : "";
}

/** Reads a YouTube or Vimeo link. Returns {type, videoId, hash?} or null. */
export function parseVideoLink(link) {
  let url;
  try {
    url = new URL(String(link).trim());
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m)\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  if (host === "youtu.be" || host === "youtube.com") {
    let id = "";
    if (host === "youtu.be") id = parts[0];
    else if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (["shorts", "embed", "live"].includes(parts[0])) id = parts[1];
    return /^[\w-]{11}$/.test(id || "") ? { type: "youtube", videoId: id } : null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const at = parts.findIndex((part) => /^\d+$/.test(part));
    if (at < 0) return null;
    // Unlisted Vimeo videos carry a second code after the number, or as ?h=.
    const hash = url.searchParams.get("h") || parts[at + 1] || "";
    return { type: "vimeo", videoId: parts[at], ...(/^[\da-f]+$/i.test(hash) ? { hash } : {}) };
  }
  return null;
}

export function embedUrl(project) {
  const id = encodeURIComponent(project.videoId || "");
  if (project.type === "youtube") return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`;
  if (project.type === "vimeo") {
    const hash = project.hash ? `&h=${encodeURIComponent(project.hash)}` : "";
    return `https://player.vimeo.com/video/${id}?autoplay=1${hash}`;
  }
  return "";
}

export function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Every media file that the content uses. */
export function mediaPaths(content) {
  const paths = new Set();
  for (const p of content.projects || []) {
    for (const path of [p.src, p.cover, p.strip]) {
      if (path && path.startsWith("media/")) paths.add(path);
    }
  }
  return paths;
}

/** Problems that would leave the public site broken. Returns a list of sentences. */
export function findProblems(content) {
  const problems = [];
  if (!pick(content.site.name, "en")) problems.push("The site needs a name. Add it under Text.");
  const categories = new Set(content.categories.map((c) => c.id));
  content.projects.forEach((p, i) => {
    const label = pick(p.title, "en") || `Video ${i + 1}`;
    if (!pick(p.title, "en")) problems.push(`Video ${i + 1} needs a title.`);
    if (!p.cover) problems.push(`"${label}" needs a cover image.`);
    if (!categories.has(p.category)) problems.push(`"${label}" needs a category.`);
  });
  if (content.categories.some((c) => !pick(c.name, "en"))) problems.push("Every category needs a name.");
  for (const field of CONTACT_FIELDS) {
    if (content.contact[field] && !contactLink(field, content.contact[field])) {
      problems.push(`The ${field} entry under Contact isn't a valid ${["phone", "whatsapp"].includes(field) ? "number" : "address"}.`);
    }
  }
  return problems;
}

/** Justified rows: each row fills the width at close to the target height. */
export function layoutRows(ratios, width, target, gap) {
  const rows = [];
  let row = [];
  const heightOf = (items) => (width - gap * (items.length - 1)) / items.reduce((sum, i) => sum + ratios[i], 0);
  ratios.forEach((_, i) => {
    const next = [...row, i];
    const isWorse = row.length && Math.abs(heightOf(next) - target) > Math.abs(heightOf(row) - target);
    if (isWorse) {
      rows.push({ items: row, height: heightOf(row) });
      row = [i];
    } else {
      row = next;
    }
  });
  if (row.length) rows.push({ items: row, height: Math.min(heightOf(row), target * 1.35) });
  return rows;
}

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const HEAD_BLOCK = /<!-- share:start -->[\s\S]*?<!-- share:end -->/;

/**
 * Puts the name, role and first cover into the static page head. WhatsApp, Google and
 * others read these without running the page's script.
 */
export function writeShareTags(html, content, baseUrl) {
  if (!HEAD_BLOCK.test(html)) return html;
  const lang = content.site.defaultLanguage;
  const name = escapeHtml(pick(content.site.name, lang));
  const role = escapeHtml(pick(content.site.role, lang));
  const first = content.projects.find((p) => !p.hidden && p.cover);
  const lines = [
    `<title>${name}${role ? ` | ${role}` : ""}</title>`,
    `<meta name="description" content="${escapeHtml(pick(content.about.body, lang)) || role}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${name}">`,
    `<meta property="og:description" content="${role}">`,
  ];
  if (baseUrl) {
    lines.push(`<meta property="og:url" content="${escapeHtml(baseUrl)}">`);
    if (first) lines.push(`<meta property="og:image" content="${escapeHtml(new URL(first.cover, baseUrl).href)}">`);
  }
  const block = `<!-- share:start -->\n  ${lines.join("\n  ")}\n  <!-- share:end -->`;
  return html.replace(HEAD_BLOCK, () => block);
}
