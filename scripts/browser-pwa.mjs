import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { chromium, request } from "playwright";

const base = new URL(
  process.env.NIVRA_BROWSER_TEST_URL ?? "http://localhost:3015",
);
assert.equal(base.port, "3015");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname));
const sessionFile = process.env.NIVRA_BROWSER_SESSION;
assert.ok(sessionFile, "A synthetic owner session is required");
const storageState = await realpath(sessionFile);
assert.match(path.dirname(storageState), /^\/tmp\/nivra-foundations\.[^/]+$/);

const owner = await request.newContext({
  baseURL: base.origin,
  storageState,
  extraHTTPHeaders: { origin: base.origin },
});
let browser;
let note;
try {
  const status = await owner.get("/api/v1/status");
  assert.equal(status.status(), 200);
  assert.equal((await status.json()).owner?.name, "Review Owner");
  const manifestResponse = await owner.get("/manifest.webmanifest");
  assert.equal(manifestResponse.status(), 200);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.share_target.action, "/capture/receive");
  for (const icon of manifest.icons) {
    assert.equal((await owner.get(icon.src)).status(), 200);
  }

  const created = await owner.post("/api/v1/notes", {
    data: { title: `Offline check ${randomUUID().slice(0, 8)}` },
  });
  assert.equal(created.status(), 201);
  note = await created.json();
  browser = await chromium.launch();
  const context = await browser.newContext({
    storageState,
    viewport: { width: 320, height: 640 },
    hasTouch: true,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const noteRoute = `/notes?note=${note.id}`;
  const noteUrl = `${base.origin}${noteRoute}`;
  const noteApi = `/api/v1/notes/${note.id}`;
  await page.goto(noteUrl);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.equal(
    await page.evaluate(async (path) => (await fetch(path)).status, noteApi),
    200,
  );
  await page.reload();
  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    const keys = await Promise.all(
      names
        .filter((name) => name.startsWith("nivra-static-"))
        .map(async (name) =>
          (await (await caches.open(name)).keys()).map(
            (key) => new URL(key.url).pathname,
          ),
        ),
    );
    return keys.flat();
  });
  assert.ok(cached.includes("/offline.html"));
  assert.ok(
    cached.every(
      (path) =>
        path === "/offline.html" ||
        path === "/icon.svg" ||
        path.startsWith("/icons/") ||
        path.startsWith("/_next/static/"),
    ),
    "Private workspace responses were added to Cache Storage",
  );

  await context.setOffline(true);
  await page.reload();
  await page.getByRole("heading", { name: "You’re offline" }).waitFor();
  assert.equal(page.url(), noteUrl);
  const retry = page.getByRole("link", { name: "Try again" });
  assert.equal(await retry.evaluate((element) => element.href), noteUrl);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  assert.equal(
    await page.evaluate(async (path) => {
      try {
        await fetch(path);
        return false;
      } catch {
        return true;
      }
    }, noteApi),
    true,
    "A private API read remained available offline",
  );
  await context.setOffline(false);
  await retry.press("Enter");
  await page
    .getByRole("heading", { name: "You’re offline" })
    .waitFor({ state: "hidden" });
  assert.equal(page.url(), noteUrl);
  assert.equal(
    (await page.request.get(`${base.origin}${noteApi}`)).status(),
    200,
  );
  console.log(
    "PWA: manifest, worker, private-cache exclusion, and same-link offline retry passed.",
  );
} finally {
  await browser?.close();
  if (note) {
    const current = await owner.get(`/api/v1/notes/${note.id}`);
    if (current.ok()) {
      const { revision } = await current.json();
      await owner.delete(`/api/v1/notes/${note.id}`, { data: { revision } });
    }
  }
  await owner.dispose();
}
