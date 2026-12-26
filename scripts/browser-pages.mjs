import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, request, webkit } from "playwright";

const base = process.env.NIVRA_BROWSER_TEST_URL ?? "http://localhost:3015";
const url = new URL(base);
assert.equal(url.port, "3015", "Use the disposable Pages test server");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
const storageState = process.env.NIVRA_BROWSER_SESSION;
assert.ok(storageState, "A synthetic browser session is required");
const engine = process.env.NIVRA_AUDIT_ENGINE ?? "chromium";
const browserType = { chromium, firefox, webkit }[engine];
assert.ok(browserType, "Supported browser engine required");
const widths = (process.env.NIVRA_AUDIT_WIDTHS ?? "320,390,768,1440")
  .split(",")
  .map(Number);
assert.ok(widths.every((width) => Number.isInteger(width) && width >= 320));

const owner = await request.newContext({
  baseURL: base,
  storageState,
  extraHTTPHeaders: { origin: url.origin },
});
let browser;
let fixture;
let droppedPage;
try {
  const status = await owner.get("/api/v1/status");
  assert.equal(status.status(), 200);
  assert.match(
    (await status.json()).owner?.name ?? "",
    /audit|review|test/i,
    "Refusing to modify a personal workspace",
  );
  browser = await browserType.launch();
  const context = await browser.newContext({ storageState });
  const page = await context.newPage();
  const title = `Pages check ${randomUUID().slice(0, 8)}`;
  const source = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html { color-scheme: light dark; }
  body { font: 1rem system-ui; margin: 1rem; }
  svg { display: block; width: min(100%, 28rem); height: auto; }
  button { min-height: 44px; }
</style>
<h1>Seed library</h1>
<svg role="img" aria-label="Seed diagram" viewBox="0 0 300 75">
  <text fill="currentColor" x="8" y="40">Seeds → Grow → Swap</text>
</svg>
<button id="show">Show detail</button><p id="result"></p><p id="isolation"></p>
<script>
  document.querySelector("#show").onclick = () => {
    document.querySelector("#result").textContent = "Detail shown";
  };
  let parentBlocked = false;
  let storageBlocked = false;
  try { parent.document.title; } catch { parentBlocked = true; }
  try { localStorage.getItem("fixture"); } catch { storageBlocked = true; }
  fetch("https://pages-fixture.invalid/probe").catch(() => {
    document.querySelector("#isolation").textContent =
      parentBlocked && storageBlocked ? "Isolated" : "Isolation failed";
  });
</script>
</html>`;
  let requests = 0;
  await context.route("https://pages-fixture.invalid/**", async (route) => {
    requests++;
    await route.abort();
  });

  const preview = (tab) =>
    tab
      .frameLocator("iframe[sandbox]")
      .frameLocator('iframe[title="Page content"]');
  await page.goto(`${base}/pages`);
  const dropTitle = `HTML drop ${randomUUID().slice(0, 8)}`;
  const transfer = await page.evaluateHandle(
    ({ title, source }) => {
      const data = new DataTransfer();
      data.items.add(
        new File([source], `${title}.html`, { type: "text/html" }),
      );
      return data;
    },
    { title: dropTitle, source },
  );
  await page
    .getByText("Drop self-contained HTML files here to create private Pages.", {
      exact: true,
    })
    .dispatchEvent("drop", { dataTransfer: transfer });
  await transfer.dispose();
  await page.waitForURL((value) => value.searchParams.has("page"));
  droppedPage = new URL(page.url()).searchParams.get("page");
  await preview(page).getByText("Isolated", { exact: true }).waitFor();
  await page.getByRole("button", { name: "All pages", exact: true }).click();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill(title);
  const editor = page.getByRole("textbox", {
    name: "HTML source",
    exact: true,
  });
  await editor.fill(source);
  await page.locator(".cm-line .tok-typeName").first().waitFor();
  await page.getByRole("button", { name: "Run preview", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  await preview(page).getByText("Isolated", { exact: true }).waitFor();
  assert.equal(
    (
      await (
        await owner.get(`/api/v1/pages?q=${encodeURIComponent(title)}`)
      ).json()
    ).total,
    0,
  );
  assert.equal(new URL(page.url()).searchParams.has("page"), false);
  await page.setViewportSize({ width: 320, height: 740 });
  const switcher = page.getByRole("group", { name: "Page editor view" });
  await switcher.getByRole("button", { name: "Preview", exact: true }).click();
  await preview(page).getByRole("button", { name: "Show detail" }).click();
  await switcher.getByRole("button", { name: "Code", exact: true }).click();
  const plain = page.getByRole("button", { name: "Plain text", exact: true });
  await plain.click();
  assert.equal(await editor.inputValue(), source);
  await plain.click();
  await page.locator(".cm-line .tok-typeName").first().waitFor();
  await switcher.getByRole("button", { name: "Preview", exact: true }).click();
  await preview(page).getByText("Detail shown").waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.getByRole("button", { name: "Save page", exact: true }).click();
  await page.waitForURL((value) => value.searchParams.has("page"));
  fixture = new URL(page.url()).searchParams.get("page");
  await page.setViewportSize({ width: 1440, height: 900 });
  const widthSelector = page.getByRole("combobox", { name: "Preview width" });
  await widthSelector.click();
  await page.getByRole("option", { name: "Phone", exact: true }).click();
  assert.ok(
    Math.abs(
      (await page.locator(".pages-stage > iframe").boundingBox()).width - 390,
    ) < 2,
  );
  await widthSelector.click();
  await page.getByRole("option", { name: "Full width", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.activeElement?.getAttribute("aria-label") === "Preview width",
  );
  const open = page.getByRole("button", { name: "Full screen", exact: true });
  const immersive = page.getByRole("dialog", {
    name: "Full screen page preview",
  });
  await preview(page).getByText("Isolated", { exact: true }).waitFor();
  await preview(page)
    .getByRole("button", { name: "Show detail" })
    .press("Enter");
  await preview(page).getByText("Detail shown").waitFor();
  await open.click();
  await immersive.waitFor();
  assert.ok(
    await page
      .locator('nav[aria-label="Workspace navigation"]')
      .first()
      .evaluate((nav) => nav.closest("[inert]") !== null),
  );
  await preview(page).getByText("Detail shown").waitFor();
  await immersive.getByRole("button", { name: "Exit full screen" }).click();
  await immersive.waitFor({ state: "hidden" });
  await preview(page).getByText("Detail shown").waitFor();
  await page.waitForFunction(
    () => document.activeElement?.textContent.trim() === "Full screen",
  );
  await page.setViewportSize({ width: 390, height: 740 });
  await page.locator(".pages-stage").evaluate((stage) => {
    Object.defineProperty(stage, "requestFullscreen", { value: undefined });
  });
  await open.click();
  await immersive.waitFor();
  assert.ok(
    await immersive.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return (
        Math.abs(rect.width - innerWidth) < 2 &&
        Math.abs(rect.height - innerHeight) < 2
      );
    }),
  );
  await page.keyboard.press("Escape");
  await immersive.waitFor({ state: "hidden" });
  await preview(page).getByText("Detail shown").waitFor();

  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 840 });
      await preview(page).getByRole("img", { name: "Seed diagram" }).waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      assert.ok(
        await preview(page)
          .locator("html")
          .evaluate((html) => html.scrollWidth <= html.clientWidth + 1),
      );
    }
  }

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Publish page", exact: true })
    .click();
  const published = await page
    .getByRole("link", { name: "Open public page" })
    .getAttribute("href");
  assert.ok(published?.startsWith(`${url.origin}/share/page-`));
  const guest = await browser.newContext();
  await guest.route("https://pages-fixture.invalid/**", async (route) => {
    requests++;
    await route.abort();
  });
  const visitor = await guest.newPage();
  await visitor.goto(published);
  await preview(visitor).getByText("Isolated", { exact: true }).waitFor();
  assert.equal(
    (
      await guest.request.get(`${base}/api/v1/pages/${fixture}?source=1`)
    ).status(),
    401,
  );
  await page.getByRole("button", { name: "Edit HTML", exact: true }).click();
  await page
    .getByLabel("HTML source")
    .fill(source.replace("Seed library", "Private revision"));
  await page.getByRole("button", { name: "Run preview", exact: true }).click();
  await preview(page)
    .getByRole("heading", { name: "Private revision" })
    .waitFor();
  const beforeSave = await (
    await owner.get(`/api/v1/pages/${fixture}?source=1`)
  ).json();
  assert.equal(
    beforeSave.html,
    source,
    "Running a draft saved source without consent",
  );
  await page.getByRole("button", { name: "Save page", exact: true }).click();
  await page
    .getByText("This preview has newer edits than the public page.")
    .waitFor();
  await preview(page)
    .getByRole("heading", { name: "Private revision" })
    .waitFor();
  await visitor.reload();
  await preview(visitor)
    .getByRole("heading", { name: "Seed library" })
    .waitFor();
  await page.getByRole("button", { name: "Unpublish", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Unpublish page", exact: true })
    .click();
  await page.getByText("Public link revoked.").waitFor();
  assert.equal((await guest.request.get(published)).status(), 404);
  assert.equal(requests, 0, "The rendered page made an external request");
  await guest.close();
  console.log(
    `Pages: ${engine} passed at ${widths.join(", ")}px in both themes, including fullscreen and public snapshots.`,
  );
} finally {
  try {
    for (const id of [fixture, droppedPage].filter(Boolean)) {
      const saved = await owner.get(`/api/v1/pages/${id}`);
      if (saved.ok()) {
        const { revision } = await saved.json();
        const removed = await owner.delete(`/api/v1/pages/${id}`, {
          data: { revision },
        });
        assert.equal(
          removed.status(),
          200,
          "The synthetic Page was not deleted",
        );
      } else assert.equal(saved.status(), 404);
    }
  } finally {
    await browser?.close();
    await owner.dispose();
  }
}
