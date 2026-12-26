import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { ConflictError, Repository, guessRepository } from "../admin/github.js";
import { contactLink, embedUrl, findProblems, formatTime, layoutRows, mediaPaths, parseVideoLink, pick, writeShareTags } from "../assets/common.js";
import { FakeGitHub } from "./fake-github.mjs";

const root = new URL("../", import.meta.url);
const content = JSON.parse(readFileSync(new URL("content/content.json", root), "utf8"));

test("the shipped content is valid and all its files exist", () => {
  assert.deepEqual(findProblems(content), []);
  for (const path of mediaPaths(content)) assert.ok(existsSync(new URL(path, root)), path);
});

test("text falls back to the other language", () => {
  assert.equal(pick({ en: "Hi", ar: "" }, "ar"), "Hi");
  assert.equal(pick({ en: "", ar: "مرحبا" }, "en"), "مرحبا");
  assert.equal(pick(undefined, "en"), "");
});

test("contact links", () => {
  assert.equal(contactLink("whatsapp", "079 123 4567"), "https://wa.me/962791234567");
  assert.equal(contactLink("whatsapp", "+962 79 123 4567"), "https://wa.me/962791234567");
  assert.equal(contactLink("phone", "00962791234567"), "tel:+962791234567");
  assert.equal(contactLink("phone", "123"), "");
  assert.equal(contactLink("email", "a@b.co"), "mailto:a@b.co");
  assert.equal(contactLink("email", "nope"), "");
  assert.equal(contactLink("instagram", "@some.name"), "https://www.instagram.com/some.name");
  assert.equal(contactLink("instagram", "javascript:alert(1)"), "");
  assert.equal(contactLink("facebook", "https://facebook.com/x"), "https://facebook.com/x");
});

test("video links", () => {
  const youtube = { type: "youtube", videoId: "dQw4w9WgXcQ" };
  for (const link of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3", "https://youtu.be/dQw4w9WgXcQ?si=x", "https://youtube.com/shorts/dQw4w9WgXcQ"]) {
    assert.deepEqual(parseVideoLink(link), youtube);
  }
  assert.deepEqual(parseVideoLink("https://vimeo.com/76979871"), { type: "vimeo", videoId: "76979871" });
  assert.deepEqual(parseVideoLink("https://vimeo.com/76979871/abc123"), { type: "vimeo", videoId: "76979871", hash: "abc123" });
  for (const link of ["", "hello", "https://example.com/watch?v=dQw4w9WgXcQ", "https://youtube.com/@name"]) assert.equal(parseVideoLink(link), null);
  assert.match(embedUrl({ type: "vimeo", videoId: "1", hash: "ab" }), /video\/1\?autoplay=1&h=ab$/);
});

test("times", () => {
  assert.equal(formatTime(88.04), "1:28");
  assert.equal(formatTime(5), "0:05");
  assert.equal(formatTime(NaN), "0:00");
});

test("rows fill the width without passing it", () => {
  const ratios = [1.77, 0.56, 0.56, 1.77, 1.77, 0.56];
  const rows = layoutRows(ratios, 1300, 440, 16);
  assert.deepEqual(rows.flatMap((r) => r.items), [0, 1, 2, 3, 4, 5]);
  for (const row of rows) {
    const width = row.items.reduce((sum, i) => sum + ratios[i] * row.height, 16 * (row.items.length - 1));
    assert.ok(width <= 1300.001, String(width));
  }
  assert.deepEqual(layoutRows([], 1300, 440, 16), []);
});

test("problems are found before publishing", () => {
  const bad = structuredClone(content);
  bad.projects[0].title = { en: "", ar: "" };
  bad.projects[1].cover = "";
  bad.projects[2].category = "gone";
  bad.contact.email = "nope";
  assert.equal(findProblems(bad).length, 4);
});

test("share tags are escaped and replaced, not repeated", () => {
  const odd = structuredClone(content);
  odd.site.name.en = `A "b" <script> $& $1`;
  const html = readFileSync(new URL("index.html", root), "utf8");
  const once = writeShareTags(html, odd, "https://x.github.io/site/");
  assert.ok(once.includes("A &quot;b&quot; &lt;script&gt; $&amp; $1"));
  assert.ok(once.includes('content="https://x.github.io/site/media/venue-tour-cover.jpg"'));
  assert.equal(writeShareTags(once, odd, "https://x.github.io/site/"), once);
});

test("the repository is worked out from the address", () => {
  assert.equal(guessRepository({ hostname: "me.github.io", pathname: "/site/admin/" }), "me/site");
  assert.equal(guessRepository({ hostname: "me.github.io", pathname: "/admin/" }), "me/me.github.io");
  assert.equal(guessRepository({ hostname: "example.com", pathname: "/admin/" }), "");
});

/* ---------- Saving to GitHub ---------- */

let github;
let repository;
let current;

globalThis.FileReader = class {
  async readAsDataURL(blob) {
    this.result = `data:;base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}`;
    this.onload();
  }
};

beforeEach(async () => {
  github = new FakeGitHub({ "content/content.json": '{"a":"علاء"}', "index.html": "old", "media/a.mp4": "video" });
  globalThis.fetch = async (url, { method, headers, body }) => {
    const { status, json } = github.handle(method, url, headers, body && JSON.parse(body));
    return new Response(JSON.stringify(json), { status });
  };
  repository = new Repository({ owner: "owner", name: "site", token: "good-key" });
  await repository.connect();
  current = await repository.readText("content/content.json");
});

const save = (extra = {}) =>
  repository.publish({
    files: [
      { path: "media/b.mp4", blob: new Blob(["new video"]) },
      { path: "content/content.json", text: '{"a":"b"}' },
      { path: "index.html", update: (old) => `${old} updated` },
    ],
    remove: ["media/a.mp4", "media/never-existed.jpg"],
    expect: { path: "content/content.json", sha: current.sha },
    message: "Update",
    ...extra,
  });

test("Arabic text is read correctly", () => assert.equal(current.text, '{"a":"علاء"}'));

test("publishing adds, changes and removes files in one commit", async () => {
  const before = github.head;
  const sha = await save();
  assert.deepEqual(Object.keys(github.files).sort(), ["content/content.json", "index.html", "media/b.mp4"]);
  assert.equal(github.read("media/b.mp4"), "new video");
  assert.equal(github.read("index.html"), "old updated");
  assert.deepEqual(github.commits.get(github.head).parents, [before]);
  assert.equal(sha, github.files["content/content.json"]);
});

test("a change made elsewhere stops the publish and is kept", async () => {
  github.change("content/content.json", "theirs");
  await assert.rejects(save(), ConflictError);
  assert.equal(github.read("content/content.json"), "theirs");
  assert.ok(!github.log.some((line) => line.startsWith("POST")));
});

test("an unrelated commit during the publish is kept", async () => {
  github.beforeRefUpdate = () => {
    github.beforeRefUpdate = null;
    github.change("README.md", "readme");
  };
  await save();
  assert.equal(github.read("README.md"), "readme");
  assert.equal(github.read("content/content.json"), '{"a":"b"}');
});

test("wrong, limited and offline access give clear errors", async () => {
  github.writable = false;
  await assert.rejects(save(), /Contents set to Read and write/);
  await assert.rejects(new Repository({ owner: "owner", name: "site", token: "bad" }).connect(), /didn't accept this access key/);
  await assert.rejects(new Repository({ owner: "owner", name: "other", token: "good-key" }).connect(), /wasn't found/);
  globalThis.fetch = async () => { throw new TypeError("network"); };
  await assert.rejects(repository.connect(), /can't be reached/);
});
