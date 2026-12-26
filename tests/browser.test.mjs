// Drives the real pages in a browser. GitHub itself is replaced by tests/fake-github.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";
import { FakeGitHub } from "./fake-github.mjs";
import { serve } from "./server.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));

let server;
let browser;
let base;

before(async () => {
  server = await serve();
  base = `http://127.0.0.1:${server.address().port}/`;
  // Google Chrome is used because Playwright's own Chromium can lack the H.264 decoder.
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function open(path = "", { width = 1280, height = 800, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...options });
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  page.on("console", (m) => m.type() === "error" && page.errors.push(m.text()));
  if (path !== null) await page.goto(base + path);
  return page;
}

const playing = (page, selector) =>
  page.waitForFunction((s) => {
    const v = document.querySelector(s);
    return v && !v.paused && v.currentTime > 0.2 && v.videoWidth > 0;
  }, selector);

describe("site", { concurrency: 4 }, () => {
  test("the opening plays, and the timeline seeks and moves on", async () => {
    const page = await open();
    await playing(page, "#reel");
    const clip = page.locator(".clip").nth(1);
    const box = await clip.boundingBox();
    await clip.click({ position: { x: box.width / 2, y: 40 } });
    await page.waitForFunction(() => Math.abs(reel.currentTime - 44) < 3);
    assert.equal(await clip.getAttribute("aria-current"), "true");
    await page.waitForFunction(() => document.getElementById("now-title").textContent.includes("basmati"));
    await page.evaluate(() => { reel.currentTime = reel.duration - 0.2; });
    await page.waitForFunction(() => document.querySelectorAll(".clip")[2].getAttribute("aria-current"));
    await page.locator("#now-toggle").click();
    assert.ok(await page.evaluate(() => reel.paused));
    assert.deepEqual(page.errors, []);
    await page.context().close();
  });

  test("every video opens with sound, and closing returns to the page", async () => {
    const page = await open();
    const cards = page.locator(".card");
    assert.equal(await cards.count(), 4);
    for (let i = 0; i < 4; i++) {
      await cards.nth(i).click();
      await playing(page, "#player video");
      assert.equal(await page.evaluate(() => document.querySelector("#player video").muted), false);
      assert.ok(await page.evaluate(() => reel.paused));
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("#player video"));
    }
    assert.deepEqual(page.errors, []);
    await page.context().close();
  });

  test("categories filter the videos", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Weddings", exact: true }).click();
    assert.equal(await page.locator(".card").count(), 1);
    await page.getByRole("button", { name: "All", exact: true }).click();
    assert.equal(await page.locator(".card").count(), 4);
    await page.context().close();
  });

  test("Arabic switches direction and is remembered", async () => {
    const page = await open();
    await page.locator("#language").click();
    assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
    assert.equal(await page.locator("#name").textContent(), "علاء المفتش");
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dir === "rtl");
    await playing(page, "#reel");
    await page.context().close();
  });

  for (const width of [320, 390, 768, 1024, 1920]) {
    test(`nothing overflows at ${width}px`, async () => {
      const page = await open("", { width });
      await page.locator(".card").first().waitFor();
      for (let i = 0; i < 2; i++) {
        const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(extra <= 0, `${extra}px too wide`);
        await page.locator("#language").click();
      }
      await page.context().close();
    });
  }

  test("reduced motion starts paused", async () => {
    const page = await open("", { reducedMotion: "reduce" });
    await page.locator(".clip").first().waitFor();
    await page.waitForTimeout(800);
    assert.ok(await page.evaluate(() => reel.paused));
    assert.equal(await page.locator("#now-toggle").textContent(), "Play");
    await page.context().close();
  });

  test("a failed load says so", async () => {
    const page = await open(null);
    await page.route("**/content/content.json", (route) => route.abort());
    await page.goto(base);
    await page.getByText("The videos didn't load").waitFor();
    await page.context().close();
  });
});

describe("admin", { concurrency: 3 }, () => {
  async function openAdmin({ signIn = true } = {}) {
    const github = new FakeGitHub({ "content/content.json": read("content/content.json"), "index.html": read("index.html"), "media/wedding.mp4": "x", "media/wedding-cover.jpg": "x", "media/wedding-strip.jpg": "x" });
    const page = await open(null);
    await page.route("https://api.github.com/**", async (route) => {
      const request = route.request();
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const { status, json } = github.handle(request.method(), request.url(), request.headers(), request.postDataJSON());
      return route.fulfill({ status, json, headers });
    });
    await page.goto(`${base}admin/`);
    if (signIn) await signInWith(page, "good-key");
    return { page, github };
  }

  async function signInWith(page, key) {
    await page.getByLabel("Repository").fill("owner/site");
    await page.getByLabel("Access key", { exact: true }).fill(key);
    await page.getByRole("button", { name: "Sign in" }).click();
  }

  const published = (page) => page.getByText("Published. The site shows").waitFor({ timeout: 60000 });
  const saved = (github) => JSON.parse(github.read("content/content.json"));

  /** The public site as it would be after the publish. */
  async function visit(github) {
    const page = await open(null);
    await page.route(/\/(content|media)\//, (route) => {
      const path = new URL(route.request().url()).pathname.slice(1);
      return github.files[path] && github.blobs.get(github.files[path]).length > 1
        ? route.fulfill({ body: github.blobs.get(github.files[path]), contentType: path.endsWith("mp4") ? "video/mp4" : undefined })
        : route.continue();
    });
    await page.goto(base);
    await page.locator("#name").filter({ hasText: /./ }).waitFor();
    return page;
  }

  test("a wrong key is refused, and a good one survives a reload", async () => {
    const { page } = await openAdmin({ signIn: false });
    await signInWith(page, "bad-key");
    await page.getByText("didn't accept this access key").waitFor();
    await signInWith(page, "good-key");
    await page.getByRole("heading", { name: "Your videos" }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    await page.reload();
    await page.getByRole("heading", { name: "Your videos" }).waitFor();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Repository").waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.length), 0);
    await page.context().close();
  });

  test("text and contact edits reach the site", async () => {
    const { page, github } = await openAdmin();
    await page.getByRole("button", { name: "Text", exact: true }).click();
    await page.getByLabel("Name (English)").fill("Alaa Test");
    await page.getByRole("button", { name: "Contact", exact: true }).click();
    await page.getByLabel("WhatsApp number").fill("0791234567");
    await page.getByLabel("Email").fill("not an email");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByText("The email entry under Contact isn't a valid address.").waitFor();
    await page.getByLabel("Email").fill("");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await published(page);
    assert.match(github.read("index.html"), /<title>Alaa Test \|/);

    const site = await visit(github);
    assert.equal(await site.locator("#name").textContent(), "Alaa Test");
    assert.equal(await site.locator("#contact-list a").getAttribute("href"), "https://wa.me/962791234567");
    assert.ok(await site.locator("#nav").getByText("Contact").isVisible());
    assert.deepEqual([...page.errors, ...site.errors], []);
    await site.context().close();
    await page.context().close();
  });

  test("an uploaded video is previewed, published once, and plays on the site", async () => {
    const { page, github } = await openAdmin();
    await page.locator('.add input[type="file"]').setInputFiles({ name: "new.mp4", mimeType: "video/mp4", buffer: read("media/clinic.mp4") });
    await page.getByLabel("Title (English)").fill("Brand new", { timeout: 60000 });
    await page.getByLabel("Moment in the video").fill("20");
    await page.getByRole("button", { name: "Use this moment" }).click();
    await page.getByText("Cover changed.").waitFor();

    await page.getByRole("button", { name: "Preview" }).click();
    const frame = page.frameLocator("#preview-frame");
    await frame.locator(".card").first().click();
    assert.equal(await frame.locator("#player-title").textContent(), "Brand new");
    await page.frames()[1].waitForFunction(() => document.querySelector("#player video")?.currentTime > 0.2);
    await page.getByRole("button", { name: "Close" }).first().click();

    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await published(page);
    const [project] = saved(github).projects;
    assert.deepEqual([project.width, project.height, Math.round(project.duration)], [720, 1280, 58]);
    assert.ok(github.blobs.get(github.files[project.src]).equals(read("media/clinic.mp4")));
    const uploads = () => github.log.filter((line) => line.endsWith("/git/blobs")).length;
    assert.equal(uploads(), 3);

    await page.getByLabel("Title (English)").fill("Renamed");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.waitForFunction(() => document.getElementById("state").textContent === "Everything is published");
    assert.equal(saved(github).projects[0].title.en, "Renamed");
    assert.equal(uploads(), 3);

    const site = await visit(github);
    await site.locator(".card").first().click();
    await playing(site, "#player video");
    assert.deepEqual([...page.errors, ...site.errors], []);
    await site.context().close();
    await page.context().close();
  });

  test("oversized, HEVC and broken files are refused", async () => {
    const { page } = await openAdmin();
    const input = page.locator('.add input[type="file"]');
    const choose = (buffer) => input.setInputFiles({ name: "v.mp4", mimeType: "video/mp4", buffer });
    await choose(Buffer.alloc(36 * 1024 * 1024));
    await page.getByText("the limit is 35 MB").waitFor();
    await choose(Buffer.concat([Buffer.from("moovstsd"), Buffer.alloc(12), Buffer.from("hvc1")]));
    await page.getByText("uses HEVC").waitFor();
    await choose(Buffer.from("not a video"));
    await page.getByText("can't play that video").waitFor();
    assert.equal(await page.locator("article.video").count(), 4);
    await page.context().close();
  });

  test("a link needs a cover, then publishes", async () => {
    const { page, github } = await openAdmin();
    await page.getByLabel("YouTube or Vimeo link").fill("https://example.com");
    await page.getByRole("button", { name: "Add link" }).click();
    await page.getByText("isn't a YouTube or Vimeo video link").waitFor();
    await page.getByLabel("YouTube or Vimeo link").fill("https://youtu.be/dQw4w9WgXcQ");
    await page.getByRole("button", { name: "Add link" }).click();
    await page.getByLabel("Title (English)").fill("Linked");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByText('"Linked" needs a cover image.').waitFor();
    await page.locator('.cover-edit input[type="file"]').setInputFiles({ name: "c.jpg", mimeType: "image/jpeg", buffer: read("media/venue-tour-cover.jpg") });
    await page.getByAltText("Current cover").waitFor();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await published(page);
    const site = await visit(github);
    await site.locator(".card").first().click();
    assert.match(await site.locator("#player iframe").getAttribute("src"), /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
    await site.context().close();
    await page.context().close();
  });

  test("videos can be reordered, hidden and deleted", async () => {
    const { page, github } = await openAdmin();
    await page.getByRole("button", { name: "Move Bint Al Ezz basmati rice up" }).click();
    await page.getByRole("button", { name: "Edit Dr. Nadin Tamimi" }).click();
    await page.getByLabel("Hide from the site").check();
    const wedding = page.locator('[data-video="wedding"]');
    await wedding.getByRole("button", { name: "Delete" }).click();
    await wedding.getByRole("button", { name: "Click again to delete" }).click();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await published(page);
    assert.deepEqual(saved(github).projects.map((p) => p.id), ["basmati-rice", "venue-tour", "clinic"]);
    assert.ok(!Object.keys(github.files).some((path) => path.includes("wedding")));
    const site = await visit(github);
    assert.equal(await site.locator(".card").count(), 2);
    await site.context().close();
    await page.context().close();
  });

  test("a change made elsewhere is not overwritten, and discard restores", async () => {
    const { page, github } = await openAdmin();
    await page.getByRole("button", { name: "Text", exact: true }).click();
    await page.getByLabel("Name (English)").fill("Mine");
    const theirs = { ...saved(github), note: "theirs" };
    github.change("content/content.json", JSON.stringify(theirs));
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByText("changed somewhere else").waitFor();
    assert.equal(saved(github).note, "theirs");
    await page.getByRole("button", { name: "Discard changes" }).click();
    await page.getByRole("button", { name: "Click again to discard" }).click();
    assert.equal(await page.getByLabel("Name (English)").inputValue(), "Alaa Almufatesh");
    await page.context().close();
  });
});
