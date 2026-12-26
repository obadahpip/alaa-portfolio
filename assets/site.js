import { CONTACT_FIELDS, contactLink, embedUrl, formatTime, layoutRows, pick } from "./common.js";

const UI = {
  en: {
    skip: "Skip to the work", other: "العربية", otherLang: "ar",
    watch: "Watch with sound", play: "Play", pause: "Pause", all: "All", close: "Close",
    timeline: "Timeline of selected videos", filters: "Show by category",
    empty: "No videos here yet.", failed: "The videos didn't load. Check your connection and reload the page.",
    whatsapp: "WhatsApp", phone: "Phone", email: "Email",
    work: "Work", about: "About", services: "Services", contact: "Contact",
  },
  ar: {
    skip: "انتقل إلى الأعمال", other: "English", otherLang: "en",
    watch: "شاهد مع الصوت", play: "تشغيل", pause: "إيقاف", all: "الكل", close: "إغلاق",
    timeline: "شريط الفيديوهات المختارة", filters: "عرض حسب الفئة",
    empty: "لا توجد فيديوهات هنا بعد.", failed: "لم يتم تحميل الفيديوهات. تحقّق من الاتصال وأعد تحميل الصفحة.",
    whatsapp: "واتساب", phone: "هاتف", email: "البريد الإلكتروني",
    work: "الأعمال", about: "عن علاء", services: "الخدمات", contact: "تواصل",
  },
};
const SOCIAL_NAMES = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", facebook: "Facebook" };

const STRIP_FRAMES = 16;
const TILE_WIDTH = 48;

const $ = (id) => document.getElementById(id);
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches || navigator.connection?.saveData;

let content;
let lang = "en";
let filter = "";
/** In the admin preview, files that are not published yet live at temporary addresses. */
let draftFiles = {};

const media = (path) => draftFiles[path] || path;
const ui = (key) => UI[lang][key];
const text = (value) => pick(value, lang);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function labelColour(categoryId) {
  const at = content.categories.findIndex((c) => c.id === categoryId);
  return `var(--label-${Math.max(at, 0) % 6})`;
}

/* ---------- Opening timeline ---------- */

const reel = $("reel");
let clips = [];
let current = -1;
let wantsToPlay = !calm;
let onScreen = true;
let pendingSeek = 0;

function buildTimeline() {
  clips = content.projects.filter((p) => !p.hidden && p.featured && p.type === "file" && p.src);
  $("editor").hidden = !clips.length;
  $("timeline").setAttribute("aria-label", ui("timeline"));
  $("track").replaceChildren(
    ...clips.map((project, index) => {
      const button = el("button", { type: "button", className: "clip" });
      button.style.setProperty("--seconds", project.duration || 10);
      button.style.setProperty("--label", labelColour(project.category));
      button.append(
        el("span", { className: "clip-name", dir: "auto", textContent: text(project.title) }),
        el("span", { className: "clip-frames" }),
        el("span", { className: "playhead" }),
      );
      button.addEventListener("click", (event) => {
        // A keyboard press has no position, so it starts the clip from the beginning.
        const box = button.getBoundingClientRect();
        const at = event.detail ? (event.clientX - box.left) / box.width : 0;
        showClip(index, at * (project.duration || 0));
      });
      return button;
    }),
  );
  drawFrames();
}

/** Fills each clip with stills from the moments they sit at. */
function drawFrames() {
  clips.forEach((project, index) => {
    const button = $("track").children[index];
    const count = button.clientWidth / TILE_WIDTH;
    const tiles = [];
    for (let i = 0; i < count && project.strip; i++) {
      const frame = Math.min(STRIP_FRAMES - 1, Math.floor(((i + 0.5) / count) * STRIP_FRAMES));
      const tile = el("i");
      tile.style.backgroundImage = `url("${media(project.strip)}")`;
      tile.style.backgroundPosition = `${(frame / (STRIP_FRAMES - 1)) * 100}% 0`;
      tiles.push(tile);
    }
    button.querySelector(".clip-frames").replaceChildren(...tiles);
  });
}

function showClip(index, time = 0) {
  const project = clips[index];
  if (!project) return;
  const changed = index !== current;
  current = index;
  [...$("track").children].forEach((node, i) => {
    if (i === index) node.setAttribute("aria-current", "true");
    else node.removeAttribute("aria-current");
  });
  if (changed) {
    $("frame").style.setProperty("--ratio", project.width / project.height || 16 / 9);
    reel.poster = media(project.cover);
    reel.src = media(project.src);
    pendingSeek = time;
    $("now").classList.add("changing");
    setTimeout(writeNow, calm ? 0 : 250);
  } else if (reel.readyState) {
    reel.currentTime = time;
  } else {
    pendingSeek = time;
  }
  keepInView($("track").children[index]);
  updatePlayback();
  movePlayhead();
}

/** Scrolls only the timeline, never the page. */
function keepInView(node) {
  const box = $("timeline");
  const left = node.offsetLeft - box.offsetLeft;
  if (left < box.scrollLeft || left + node.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = left - 10;
}

function writeNow() {
  const project = clips[current];
  if (!project) return;
  $("now-title").textContent = text(project.title);
  $("now-text").textContent = text(project.description);
  $("now").classList.remove("changing");
}

function updatePlayback() {
  const shouldPlay = wantsToPlay && onScreen && !document.hidden && !$("player").open;
  if (shouldPlay) {
    reel.play().catch((error) => {
      // Browsers can refuse to start a video on their own. Loading another clip also lands here.
      if (error.name !== "NotAllowedError") return;
      wantsToPlay = false;
      updatePlayback();
    });
  } else {
    reel.pause();
  }
  $("now-toggle").textContent = ui(wantsToPlay ? "pause" : "play");
}

function movePlayhead() {
  const project = clips[current];
  if (!project) return;
  const duration = reel.duration || project.duration || 1;
  const time = reel.readyState ? reel.currentTime : pendingSeek;
  const button = $("track").children[current];
  button.querySelector(".playhead").style.left = `calc(${Math.min(time / duration, 1) * 100}% - 1px)`;
  $("now-time").textContent = `${formatTime(time)} / ${formatTime(duration)}`;
}

function tick() {
  movePlayhead();
  if (!reel.paused) requestAnimationFrame(tick);
}

reel.addEventListener("loadedmetadata", () => {
  if (pendingSeek) reel.currentTime = Math.min(pendingSeek, reel.duration - 0.1);
  pendingSeek = 0;
  movePlayhead();
});
reel.addEventListener("playing", tick);
reel.addEventListener("seeked", movePlayhead);
reel.addEventListener("ended", () => {
  if (clips.length === 1) showClip(0, 0);
  else showClip((current + 1) % clips.length);
});
$("now-toggle").addEventListener("click", () => {
  wantsToPlay = !wantsToPlay;
  updatePlayback();
});
$("now-watch").addEventListener("click", () => openPlayer(clips[current], reel.currentTime));
document.addEventListener("visibilitychange", updatePlayback);
new IntersectionObserver(([entry]) => {
  onScreen = entry.isIntersecting;
  updatePlayback();
}).observe($("frame"));

/* ---------- Work ---------- */

function buildFilters() {
  const used = content.categories.filter((c) => content.projects.some((p) => !p.hidden && p.category === c.id));
  if (!used.some((c) => c.id === filter)) filter = "";
  $("filters").hidden = used.length < 2;
  $("filters").setAttribute("aria-label", ui("filters"));
  $("filters").replaceChildren(
    ...[{ id: "" }, ...used].map((category) => {
      const button = el("button", { type: "button", textContent: category.id ? text(category.name) : ui("all") });
      button.setAttribute("aria-pressed", String(category.id === filter));
      if (category.id) button.style.setProperty("--label", labelColour(category.id));
      button.addEventListener("click", () => {
        filter = category.id;
        [...$("filters").children].forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
        buildGrid();
      });
      return button;
    }),
  );
}

function shownProjects() {
  return content.projects.filter((p) => !p.hidden && (!filter || p.category === filter));
}

function buildGrid() {
  const projects = shownProjects();
  $("grid").replaceChildren(
    ...projects.map((project) => {
      const image = el("img", { src: media(project.cover), alt: "", loading: "lazy" });
      const time = project.duration ? formatTime(project.duration) : ui("play");
      const card = el("button", { type: "button", className: "card" },
        el("span", { className: "cover" }, image, el("span", { className: "play", textContent: time })),
        el("span", {}, el("strong", { textContent: text(project.title) }), el("small", { textContent: text(project.description) })),
      );
      card.style.setProperty("--label", labelColour(project.category));
      card.addEventListener("click", () => openPlayer(project));
      return card;
    }),
  );
  $("work-message").hidden = projects.length > 0;
  $("work-message").textContent = projects.length ? "" : ui("empty");
  sizeGrid();
}

function sizeGrid() {
  const width = $("grid").clientWidth;
  const narrow = width < 600;
  const gap = 16;
  const ratios = shownProjects().map((p) => p.width / p.height || 16 / 9);
  for (const row of layoutRows(ratios, width, narrow ? 300 : 440, gap)) {
    for (const i of row.items) {
      const card = $("grid").children[i];
      // Rounding down keeps a full row from wrapping.
      const cardWidth = Math.floor(Math.min(row.height * ratios[i], width) * 100) / 100 - 0.05;
      card.style.width = `${cardWidth}px`;
      card.firstElementChild.style.height = `${cardWidth / ratios[i]}px`;
    }
  }
}

/* ---------- Player ---------- */

function openPlayer(project, time = 0) {
  if (!project) return;
  let screen;
  if (project.type === "file") {
    screen = el("video", { controls: true, autoplay: true, playsInline: true, poster: media(project.cover) });
    screen.addEventListener("loadedmetadata", () => { screen.currentTime = time; }, { once: true });
    screen.src = media(project.src);
  } else {
    screen = el("iframe", { allow: "autoplay; fullscreen; picture-in-picture", allowFullscreen: true, title: text(project.title) });
    screen.referrerPolicy = "strict-origin-when-cross-origin";
    screen.src = embedUrl(project);
  }
  $("player-screen").replaceChildren(screen);
  $("player-title").textContent = text(project.title);
  $("player-text").textContent = text(project.description);
  $("player").showModal();
  updatePlayback();
}

$("player-close").addEventListener("click", () => $("player").close());
$("player").addEventListener("close", () => {
  const video = $("player-screen").querySelector("video");
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
  $("player-screen").replaceChildren();
  updatePlayback();
});

/* ---------- Text sections ---------- */

function buildText() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.title = [text(content.site.name), text(content.site.role)].filter(Boolean).join(" | ");

  $("name").textContent = text(content.site.name);
  $("role").textContent = text(content.site.role);
  $("work-heading").textContent = text(content.work.heading);
  $("about-heading").textContent = text(content.about.heading);
  $("about-body").textContent = text(content.about.body);
  $("services-heading").textContent = text(content.services.heading);
  $("services-list").replaceChildren(
    ...content.services.items.map((item) =>
      el("div", {}, el("dt", { textContent: text(item.title) }), el("dd", { textContent: text(item.text) }))),
  );
  $("contact-heading").textContent = text(content.contact.heading);
  $("contact-text").textContent = text(content.contact.text);

  const links = CONTACT_FIELDS.map((field) => ({ field, href: contactLink(field, content.contact[field]) })).filter((l) => l.href);
  $("contact-list").replaceChildren(
    ...links.map(({ field, href }) => {
      const value = content.contact[field].trim();
      const link = el("a", { href }, SOCIAL_NAMES[field] || ui(field));
      if (!/^https?:/i.test(value)) link.append(el("span", { dir: "ltr", textContent: value }));
      if (href.startsWith("http")) Object.assign(link, { target: "_blank", rel: "noopener" });
      return el("li", {}, link);
    }),
  );

  // A section with nothing in it is left out, together with its link in the header.
  $("about").hidden = !text(content.about.body);
  $("services").hidden = !content.services.items.length;
  $("contact").hidden = !links.length;
  $("nav").replaceChildren(
    ...["work", "about", "services", "contact"]
      .filter((id) => !$(id).hidden)
      .map((id) => el("a", { href: `#${id}`, textContent: ui(id) })),
  );

  document.querySelectorAll("[data-ui]").forEach((node) => { node.textContent = ui(node.dataset.ui); });
  $("now-watch").textContent = ui("watch");
  $("player-close").textContent = ui("close");
  $("language").textContent = ui("other");
  $("language").lang = ui("otherLang");
}

function render() {
  buildText();
  buildTimeline();
  buildFilters();
  buildGrid();
  if (clips.length) {
    const keep = Math.min(Math.max(current, 0), clips.length - 1);
    current = -1;
    showClip(keep);
    writeNow();
  } else {
    current = -1;
    reel.pause();
  }
}

function readSavedLanguage() {
  try {
    return localStorage.getItem("language");
  } catch {
    return null;
  }
}

$("language").addEventListener("click", () => {
  lang = ui("otherLang");
  try {
    localStorage.setItem("language", lang);
  } catch {
    // Private browsing can refuse storage. The switch still works for this visit.
  }
  const time = reel.currentTime;
  buildText();
  buildTimeline();
  buildFilters();
  buildGrid();
  const index = current;
  if (clips[index]) {
    $("track").children[index].setAttribute("aria-current", "true");
    writeNow();
    updatePlayback();
    movePlayhead();
    pendingSeek = reel.readyState ? 0 : time;
  }
});

let lastWidth = 0;
new ResizeObserver(() => {
  const width = $("grid").clientWidth;
  if (!content || width === lastWidth) return;
  lastWidth = width;
  sizeGrid();
  drawFrames();
}).observe(document.body);

function start(data) {
  content = data;
  const saved = readSavedLanguage();
  lang = UI[saved] ? saved : UI[content.site.defaultLanguage] ? content.site.defaultLanguage : "en";
  render();
}

if (window.parent !== window && location.hash === "#preview") {
  // The admin panel shows unpublished changes by sending them here.
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== "preview") return;
    draftFiles = event.data.files;
    start(event.data.content);
  });
  window.parent.postMessage({ type: "preview-ready" }, location.origin);
} else {
  fetch("content/content.json", { cache: "no-cache" })
    .then((response) => {
      if (!response.ok) throw new Error(`content.json: ${response.status}`);
      return response.json();
    })
    .then(start)
    .catch((error) => {
      console.error(error);
      $("work-message").hidden = false;
      $("work-message").textContent = UI.en.failed;
      $("language").hidden = true;
    });
}
