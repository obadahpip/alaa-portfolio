import { CONTACT_FIELDS, findProblems, formatTime, mediaPaths, parseVideoLink, pick, writeShareTags } from "../assets/common.js";
import { GitHubError, Repository, guessRepository } from "./github.js";
import { MAX_VIDEO_MB, MediaError, coverFromImage, coverFromVideo, prepareVideo } from "./media.js";

const CONTENT_PATH = "content/content.json";
const SESSION_KEY = "site-admin";

const $ = (id) => document.getElementById(id);

let repository;
let published; // the content as it is on GitHub
let publishedSha;
let draft; // the content being edited
let files = new Map(); // path -> {blob, url, sent}, files added during this visit
let tab = "videos";
let openVideoId = "";
let busy = false;

/* ---------- Small helpers ---------- */

function el(tag, props = {}, ...children) {
  const { data, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  Object.assign(node.dataset, data);
  node.append(...children.filter(Boolean));
  return node;
}

const button = (label, onclick, props = {}) => el("button", { type: "button", textContent: label, onclick, ...props });
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const mediaUrl = (path) => files.get(path)?.url || (path ? `../${path}` : "");

function addFile(path, blob) {
  files.set(path, { blob, url: URL.createObjectURL(blob) });
  return path;
}

/** Forgets files that the draft stopped using before they were ever published. */
function dropUnusedFiles() {
  const used = mediaPaths(draft);
  for (const [path, { url }] of files) {
    if (used.has(path)) continue;
    URL.revokeObjectURL(url);
    files.delete(path);
  }
}

const hasChanges = () => JSON.stringify(draft) !== JSON.stringify(published);

function changed() {
  const dirty = hasChanges();
  $("state").textContent = dirty ? "Unpublished changes" : "Everything is published";
  $("publish").disabled = $("discard").disabled = !dirty || busy;
}

function notify(message, { bad = false, list = [] } = {}) {
  const box = $("notice");
  box.hidden = !message;
  box.classList.toggle("bad", bad);
  box.replaceChildren(message || "");
  if (list.length) box.append(el("ul", {}, ...list.map((item) => el("li", { textContent: item }))));
}

function describe(error) {
  if (error instanceof GitHubError || error instanceof MediaError) return error.message;
  console.error(error);
  return "Something went wrong. Try again.";
}

/** Runs slow work with the buttons locked, and reports what went wrong. */
async function whileBusy(label, work) {
  if (busy) return;
  busy = true;
  notify("");
  document.body.inert = true;
  $("state").textContent = label;
  try {
    await work();
  } catch (error) {
    notify(describe(error), { bad: true });
  } finally {
    busy = false;
    document.body.inert = false;
    changed();
  }
}

/* ---------- Form fields ---------- */

function field(label, object, key, { long = false, ...props } = {}) {
  const input = el(long ? "textarea" : "input", { value: object[key] || "", ...props });
  input.addEventListener("input", () => {
    object[key] = input.value;
    changed();
  });
  return el("label", {}, label, input);
}

/** The same text in English and Arabic, side by side. */
function bilingual(label, text, options) {
  return el("div", { className: "pair" },
    field(`${label} (English)`, text, "en", { dir: "ltr", ...options }),
    field(`${label} (Arabic)`, text, "ar", { dir: "rtl", lang: "ar", ...options }),
  );
}

function check(label, object, key) {
  const input = el("input", { type: "checkbox", checked: Boolean(object[key]) });
  input.addEventListener("change", () => {
    object[key] = input.checked;
    changed();
    if (tab === "videos") refreshVideoLine(object);
  });
  return el("label", { className: "check" }, input, label);
}

/** Deleting takes a second click, in place of a browser pop-up. */
function deleteButton(onDelete) {
  const node = button("Delete", () => {
    if (node.dataset.sure) return onDelete();
    node.dataset.sure = "yes";
    node.textContent = "Click again to delete";
    setTimeout(() => {
      delete node.dataset.sure;
      node.textContent = "Delete";
    }, 4000);
  }, { className: "danger" });
  return node;
}

function moveButtons(list, index, name) {
  const move = (by) => {
    [list[index], list[index + by]] = [list[index + by], list[index]];
    render();
  };
  return [
    button("Up", () => move(-1), { disabled: index === 0, ariaLabel: `Move ${name} up` }),
    button("Down", () => move(1), { disabled: index === list.length - 1, ariaLabel: `Move ${name} down` }),
  ];
}

function filePicker(label, accept, onFile) {
  const input = el("input", { type: "file", accept });
  input.addEventListener("change", () => {
    const [file] = input.files;
    input.value = "";
    if (file) onFile(file);
  });
  return el("label", { className: "file" }, label, input);
}

/* ---------- Videos ---------- */

function videoNote(p) {
  const category = draft.categories.find((c) => c.id === p.category);
  const kind = { youtube: "YouTube", vimeo: "Vimeo" }[p.type] || formatTime(p.duration);
  return [pick(category?.name, "en") || "No category", kind, p.hidden && "Hidden", p.featured && p.type === "file" && "In the opening timeline"].filter(Boolean).join(", ");
}

function refreshVideoLine(p) {
  const line = document.querySelector(`[data-video="${p.id}"]`);
  if (!line) return;
  line.querySelector("img").src = mediaUrl(p.cover);
  line.querySelector("strong").textContent = pick(p.title, "en") || "Untitled video";
  line.querySelector(".video-name span").textContent = videoNote(p);
}

function newProject(values) {
  const project = {
    id: newId(), type: "file", src: "", cover: "", strip: "", width: 16, height: 9, duration: 0,
    category: draft.categories[0]?.id || "", title: { en: "", ar: "" }, description: { en: "", ar: "" },
    featured: false, hidden: false, ...values,
  };
  draft.projects.unshift(project);
  openVideoId = project.id;
  return project;
}

/** Turns a chosen file into published-ready paths. */
async function storeVideo(file) {
  const id = newId();
  const url = URL.createObjectURL(file);
  let ready;
  try {
    ready = await prepareVideo(file, url);
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
  const src = `media/${id}.mp4`;
  files.set(src, { blob: file, url });
  return {
    type: "file", src, width: ready.width, height: ready.height, duration: ready.duration,
    cover: addFile(`media/${id}-cover.jpg`, ready.cover),
    strip: addFile(`media/${id}-strip.jpg`, ready.strip),
  };
}

function uploadVideo(file) {
  return whileBusy("Preparing the video", async () => {
    const values = await storeVideo(file);
    newProject({ ...values, featured: true });
    render();
  });
}

function replaceVideo(project, file) {
  return whileBusy("Preparing the video", async () => {
    Object.assign(project, await storeVideo(file));
    delete project.videoId;
    delete project.hash;
    render();
  });
}

function coverEditor(p) {
  const saveCover = (blob) => {
    p.cover = addFile(`media/${newId()}-cover.jpg`, blob);
    dropUnusedFiles();
  };
  const upload = filePicker("Upload an image", "image/*", (file) =>
    whileBusy("Preparing the cover", async () => {
      const image = await coverFromImage(file);
      saveCover(image.blob);
      if (p.type !== "file") Object.assign(p, { width: image.width, height: image.height });
      render();
    }));

  if (p.type !== "file") {
    return el("div", { className: "cover-edit" },
      p.cover && el("img", { src: mediaUrl(p.cover), alt: "Current cover" }),
      el("div", {}, el("h3", { textContent: "Cover image" }),
        el("p", { className: "hint", textContent: "Use an image with the same shape as the video, so it isn't cropped." }),
        el("div", { className: "row" }, upload)),
    );
  }
  const video = el("video", { src: mediaUrl(p.src), poster: mediaUrl(p.cover), muted: true, playsInline: true, preload: "metadata" });
  const slider = el("input", { type: "range", min: 0, max: p.duration, step: 0.1, value: 0, ariaLabel: "Moment in the video" });
  slider.addEventListener("input", () => { video.currentTime = Number(slider.value); });
  return el("div", { className: "cover-edit" }, video,
    el("div", {}, el("h3", { textContent: "Cover image" }),
      el("p", { className: "hint", textContent: "Slide to the moment you want visitors to see first." }), slider,
      el("div", { className: "row" },
        button("Use this moment", () => whileBusy("Preparing the cover", async () => {
          saveCover(await coverFromVideo(mediaUrl(p.src), Number(slider.value)));
          video.poster = mediaUrl(p.cover);
          refreshVideoLine(p);
          notify("Cover changed.");
        })), upload,
        filePicker("Replace the video", "video/mp4,video/quicktime", (file) => replaceVideo(p, file)))),
  );
}

function videoForm(p) {
  const category = el("select", {}, ...draft.categories.map((c) =>
    el("option", { value: c.id, textContent: pick(c.name, "en"), selected: c.id === p.category })));
  category.addEventListener("change", () => {
    p.category = category.value;
    changed();
    refreshVideoLine(p);
  });
  const form = el("div", { className: "video-form" },
    bilingual("Title", p.title),
    bilingual("Description", p.description, { long: true }),
    el("label", {}, "Category", category),
    el("div", { className: "row" },
      p.type === "file" && check("Show in the opening timeline", p, "featured"),
      check("Hide from the site", p, "hidden")),
    coverEditor(p),
  );
  form.addEventListener("input", () => refreshVideoLine(p));
  return form;
}

function videosTab() {
  const link = el("input", { type: "url", placeholder: "https://", dir: "ltr" });
  const addLink = () => {
    const parsed = parseVideoLink(link.value);
    if (!parsed) return notify("That isn't a YouTube or Vimeo video link. Copy the address of the video's own page.", { bad: true });
    notify("Video added. Upload a cover image for it below.");
    newProject(parsed);
    render();
  };
  return [
    el("section", { className: "add" }, el("h2", { textContent: "Add a video" }),
      el("p", { className: "hint", textContent: `Upload an MP4 of up to ${MAX_VIDEO_MB} MB. For longer videos, put them on YouTube or Vimeo and add the link.` }),
      el("div", { className: "row" }, filePicker("Upload a video", "video/mp4,video/quicktime", uploadVideo)),
      el("div", { className: "link-row" }, el("label", {}, "YouTube or Vimeo link", link), button("Add link", addLink))),
    el("section", { className: "group" }, el("h2", { textContent: "Your videos" }),
      !draft.projects.length && el("p", { className: "hint", textContent: "No videos yet. Add the first one above." }),
      ...draft.projects.map((p, index) => {
        const isOpen = p.id === openVideoId;
        const name = pick(p.title, "en") || "Untitled video";
        const edit = button(isOpen ? "Done" : "Edit", () => {
          openVideoId = isOpen ? "" : p.id;
          render();
        }, { ariaLabel: `${isOpen ? "Finish editing" : "Edit"} ${name}` });
        edit.setAttribute("aria-expanded", String(isOpen));
        return el("article", { className: "video", data: { video: p.id } },
          el("div", { className: "video-line" },
            el("img", { src: mediaUrl(p.cover), alt: "" }),
            el("div", { className: "video-name" }, el("strong", { textContent: name, dir: "auto" }), el("span", { textContent: videoNote(p) })),
            el("div", { className: "row" }, edit, ...moveButtons(draft.projects, index, name),
              deleteButton(() => {
                draft.projects.splice(index, 1);
                dropUnusedFiles();
                render();
              }))),
          isOpen && videoForm(p));
      })),
  ];
}

/* ---------- Text and contact ---------- */

function group(title, ...children) {
  return el("section", { className: "group" }, el("h2", { textContent: title }), ...children);
}

function textTab() {
  const language = el("select", {},
    el("option", { value: "en", textContent: "English", selected: draft.site.defaultLanguage === "en" }),
    el("option", { value: "ar", textContent: "Arabic", selected: draft.site.defaultLanguage === "ar" }));
  language.addEventListener("change", () => {
    draft.site.defaultLanguage = language.value;
    changed();
  });
  const services = draft.services.items;
  return [
    group("Name and role", bilingual("Name", draft.site.name), bilingual("Role", draft.site.role),
      el("label", {}, "Language visitors see first", language),
      el("p", { className: "hint", textContent: "Visitors can switch language themselves. Text left empty in one language shows in the other." })),
    group("Work", bilingual("Heading", draft.work.heading)),
    group("Video categories",
      ...draft.categories.map((c, index) => {
        const count = draft.projects.filter((p) => p.category === c.id).length;
        return el("div", { className: "item" }, bilingual("Category", c.name),
          el("div", { className: "row" }, ...moveButtons(draft.categories, index, pick(c.name, "en")),
            count
              ? el("span", { className: "hint", textContent: `Used by ${count} ${count === 1 ? "video" : "videos"}, so it can't be deleted.` })
              : deleteButton(() => {
                draft.categories.splice(index, 1);
                render();
              })));
      }),
      el("div", {}, button("Add a category", () => {
        draft.categories.push({ id: newId(), name: { en: "", ar: "" } });
        render();
      }))),
    group("About", bilingual("Heading", draft.about.heading), bilingual("Text", draft.about.body, { long: true })),
    group("Services", bilingual("Heading", draft.services.heading),
      ...services.map((item, index) => el("div", { className: "item" },
        bilingual("Service", item.title), bilingual("Description", item.text, { long: true }),
        el("div", { className: "row" }, ...moveButtons(services, index, pick(item.title, "en")),
          deleteButton(() => {
            services.splice(index, 1);
            render();
          })))),
      el("div", {}, button("Add a service", () => {
        services.push({ title: { en: "", ar: "" }, text: { en: "", ar: "" } });
        render();
      }))),
  ];
}

const CONTACT_LABELS = {
  whatsapp: ["WhatsApp number", "tel"], phone: ["Phone number", "tel"], email: ["Email", "email"],
  instagram: ["Instagram name or link", "text"], tiktok: ["TikTok name or link", "text"],
  youtube: ["YouTube name or link", "text"], facebook: ["Facebook name or link", "text"],
};

function contactTab() {
  return [
    group("Contact section", bilingual("Heading", draft.contact.heading), bilingual("Text", draft.contact.text, { long: true })),
    group("Ways to reach you",
      el("p", { className: "hint", textContent: "Only the ones you fill in are shown. With all of them empty, the contact section is hidden." }),
      ...CONTACT_FIELDS.map((key) => field(CONTACT_LABELS[key][0], draft.contact, key, { type: CONTACT_LABELS[key][1], dir: "ltr" }))),
  ];
}

const TABS = { videos: videosTab, text: textTab, contact: contactTab };

function render() {
  for (const node of $("tabs").children) {
    if (node.dataset.tab === tab) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  }
  $("panel").replaceChildren(...TABS[tab]().filter(Boolean));
  changed();
}

/* ---------- Publish, preview, discard ---------- */

async function loadContent() {
  const file = await repository.readText(CONTENT_PATH, await repository.head());
  published = JSON.parse(file.text);
  publishedSha = file.sha;
  draft = structuredClone(published);
  files = new Map();
}

function publish() {
  const problems = findProblems(draft);
  if (problems.length) return notify("Fix these before publishing:", { bad: true, list: problems });
  return whileBusy("Publishing", async () => {
    dropUnusedFiles();
    const siteUrl = new URL("../", location.href).href;
    const next = structuredClone(draft);
    const kept = mediaPaths(next);
    publishedSha = await repository.publish({
      files: [
        ...[...files].filter(([, file]) => !file.sent).map(([path, { blob }]) => ({ path, blob })),
        { path: CONTENT_PATH, text: `${JSON.stringify(next, null, 2)}\n` },
        { path: "index.html", update: (html) => writeShareTags(html, next, siteUrl) },
      ],
      remove: [...mediaPaths(published)].filter((path) => !kept.has(path)),
      expect: { path: CONTENT_PATH, sha: publishedSha },
      message: "Update site content",
      onProgress: (step) => { $("state").textContent = step; },
    });
    published = next;
    // Their local copies stay in use, because the live site takes a minute to have the files.
    for (const file of files.values()) file.sent = true;
    notify("Published. The site shows your changes in a minute or two.");
  });
}

function preview() {
  const frame = $("preview-frame");
  frame.src = "about:blank";
  $("preview-dialog").showModal();
  frame.src = "../index.html#preview";
}

window.addEventListener("message", (event) => {
  const frame = $("preview-frame").contentWindow;
  if (event.origin !== location.origin || event.source !== frame || event.data?.type !== "preview-ready") return;
  const urls = Object.fromEntries([...files].map(([path, { url }]) => [path, url]));
  frame.postMessage({ type: "preview", content: draft, files: urls }, location.origin);
});

$("preview-dialog").addEventListener("close", () => { $("preview-frame").src = "about:blank"; });
$("preview-close").addEventListener("click", () => $("preview-dialog").close());
document.querySelectorAll("[data-width]").forEach((node) => {
  node.addEventListener("click", () => { $("preview-frame").style.width = node.dataset.width; });
});

$("preview").addEventListener("click", preview);
$("publish").addEventListener("click", publish);
$("discard").addEventListener("click", () => {
  const node = $("discard");
  if (!node.dataset.sure) {
    node.dataset.sure = "yes";
    node.textContent = "Click again to discard";
    setTimeout(() => {
      delete node.dataset.sure;
      node.textContent = "Discard changes";
    }, 4000);
    return;
  }
  draft = structuredClone(published);
  dropUnusedFiles();
  openVideoId = "";
  notify("Changes discarded.");
  render();
});
$("tabs").addEventListener("click", (event) => {
  if (!event.target.dataset.tab) return;
  tab = event.target.dataset.tab;
  notify("");
  render();
  scrollTo(0, 0);
});
window.addEventListener("beforeunload", (event) => {
  if (draft && hasChanges()) event.preventDefault();
});

/* ---------- Signing in ---------- */

function savedSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY));
  } catch {
    return null;
  }
}

function forgetSession() {
  sessionStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(SESSION_KEY);
}

async function signIn({ name: fullName, token, remember }) {
  const [owner, name] = fullName.split("/");
  repository = new Repository({ owner, name, token });
  await repository.connect();
  await loadContent();
  forgetSession();
  (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, JSON.stringify({ name: fullName, token, remember }));
  $("sign-in").hidden = true;
  $("app").hidden = false;
  render();
}

function showSignIn(message = "", name = "") {
  $("app").hidden = true;
  $("sign-in").hidden = false;
  $("sign-in-error").textContent = message;
  const form = $("sign-in-form");
  form.elements.repository.value = name || guessRepository(location);
}

$("sign-in-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const { repository: name, token, remember } = event.target.elements;
  const submit = event.target.querySelector(".primary");
  submit.disabled = true;
  $("sign-in-error").textContent = "";
  try {
    await signIn({ name: name.value.trim(), token: token.value.trim(), remember: remember.checked });
    token.value = "";
  } catch (error) {
    $("sign-in-error").textContent = describe(error);
  } finally {
    submit.disabled = false;
  }
});

$("sign-out").addEventListener("click", () => {
  if (hasChanges()) return notify("You have unpublished changes. Publish or discard them before signing out.", { bad: true });
  forgetSession();
  draft = undefined;
  location.reload();
});

const session = savedSession();
if (session) {
  signIn(session).catch((error) => {
    if (error.status === 401) forgetSession();
    showSignIn(describe(error), session.name);
  });
} else {
  showSignIn();
}
