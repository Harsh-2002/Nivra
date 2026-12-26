import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, request, webkit } from "playwright";

const base = process.env.NIVRA_BROWSER_TEST_URL ?? "http://localhost:3015";
const url = new URL(base);
assert.equal(url.port, "3015");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
const storageState = process.env.NIVRA_BROWSER_SESSION;
assert.ok(storageState, "A synthetic owner session is required");
const engine = process.env.NIVRA_AUDIT_ENGINE ?? "chromium";
const browserType = { chromium, firefox, webkit }[engine];
assert.ok(browserType, "Supported browser engine required");
const widths = (process.env.NIVRA_AUDIT_WIDTHS ?? "320,390,768,1440")
  .split(",")
  .map(Number);

const owner = await request.newContext({
  baseURL: base,
  storageState,
  extraHTTPHeaders: { origin: base },
});
let browser;
let item;
let pageFromUpload;
let artifact;
try {
  const status = await owner.get("/api/v1/status");
  assert.equal(status.status(), 200);
  assert.match((await status.json()).owner?.name ?? "", /audit|review|test/i);
  browser = await browserType.launch();
  const context = await browser.newContext({ storageState });
  const page = await context.newPage();
  const suffix = randomUUID().slice(0, 12);
  const title = `Orchard reading ${suffix}`;
  const heading = `Field observations ${suffix}`;
  const upload = await owner.post("/api/v1/books", {
    multipart: {
      title,
      author: "Browser test",
      file: {
        name: `orchard-${suffix}.md`,
        mimeType: "text/markdown",
        buffer: Buffer.from(
          `# ${heading}\n\nNight moths gather in the trees.\n`,
        ),
      },
    },
  });
  assert.equal(upload.status(), 201, await upload.text());
  item = await upload.json();
  await page.goto(`${base}/books`);
  await page.getByText(title, { exact: true }).waitFor();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: `Page from Books ${suffix}.html`,
      mimeType: "text/html",
      buffer: Buffer.from(
        "<!doctype html><h1>Private page from a library upload</h1>",
      ),
    });
  await page.getByText("Destination: Pages", { exact: true }).waitFor();
  const [routed] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/pages" &&
        response.request().method() === "POST",
    ),
    page.getByRole("button", { name: "Upload 1 file", exact: true }).click(),
  ]);
  assert.equal(routed.status(), 201);
  pageFromUpload = await routed.json();
  assert.match(pageFromUpload.url, /\/pages\?page=/);
  assert.equal(
    (
      await (
        await owner.get(
          `/api/v1/books?q=${encodeURIComponent(pageFromUpload.title)}`,
        )
      ).json()
    ).total,
    0,
  );
  if (new URL(page.url()).pathname !== "/books")
    await page.goto(`${base}/books`);
  await page.getByText(title, { exact: true }).click();
  await page.waitForURL((value) => value.searchParams.get("book") === item.id);
  await page.getByRole("heading", { name: heading, exact: true }).waitFor();
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(
        await page.locator(".book-reader-prose").evaluate((prose) => {
          const bounds = prose.getBoundingClientRect();
          return (
            document.documentElement.scrollWidth <= innerWidth + 1 &&
            bounds.left >= -1 &&
            bounds.right <= innerWidth + 1
          );
        }),
        `${engine} reader overflows at ${width}px (${colorScheme})`,
      );
      await page
        .getByText("Night moths gather in the trees.", { exact: true })
        .waitFor();
    }
  }
  await page.reload();
  await page.getByRole("heading", { name: heading, exact: true }).waitFor();
  await page.goto(`${base}/artifacts`);
  const artifactPicker = page
    .getByRole("group", { name: "Add files or text" })
    .locator('input[type="file"][accept]');
  const [kept] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/artifacts" &&
        response.request().method() === "POST",
    ),
    artifactPicker.setInputFiles({
      name: `Kept as artifact ${suffix}.html`,
      mimeType: "text/html",
      buffer: Buffer.from("<!doctype html><h1>Download this original</h1>"),
    }),
  ]);
  assert.equal(kept.status(), 201);
  artifact = await kept.json();
  const original = await owner.get(`/api/v1/artifacts/${artifact.id}/file`);
  assert.equal(original.status(), 200);
  assert.match(original.headers()["content-disposition"] ?? "", /^attachment/);
  const guest = await browser.newContext();
  assert.equal(
    (await guest.request.get(`${base}/api/v1/books/${item.id}/file`)).status(),
    401,
  );
  await guest.close();
  console.log(
    `Books: ${engine} read a private Markdown book at ${widths.join(", ")}px in both themes.`,
  );
} finally {
  try {
    if (item)
      assert.equal(
        (
          await owner.delete(`/api/v1/books/${item.id}`, {
            data: { revision: item.revision },
          })
        ).status(),
        200,
      );
    if (pageFromUpload)
      assert.equal(
        (
          await owner.delete(`/api/v1/pages/${pageFromUpload.id}`, {
            data: { revision: pageFromUpload.revision },
          })
        ).status(),
        200,
      );
    if (artifact)
      assert.ok(
        (
          await owner.delete(`/api/v1/artifacts/${artifact.id}`, {
            data: { revision: artifact.revision },
          })
        ).ok(),
      );
  } finally {
    await browser?.close();
    await owner.dispose();
  }
}
