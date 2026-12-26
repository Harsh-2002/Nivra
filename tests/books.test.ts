import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";

test("Books accepts originals, restores progress, and scopes access", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "nivra-books-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const origin = "http://localhost:3015";
  process.env.NIVRA_DATA_DIR = directory;
  process.env.NIVRA_PUBLIC_URL = origin;
  const api = await import("../src/app/api/v1/[...path]/route");
  let cookie = "";
  const call = (
    path: string,
    method = "GET",
    input?: unknown,
    override?: HeadersInit,
  ) =>
    api.GET(
      new Request(`${origin}/api/v1/${path}`, {
        method,
        headers: {
          ...Object.fromEntries(new Headers(override ?? { cookie })),
          origin,
          ...(input === undefined || input instanceof FormData
            ? {}
            : { "content-type": "application/json" }),
        },
        body:
          input === undefined || input instanceof FormData
            ? input
            : JSON.stringify(input),
      }),
      { params: Promise.resolve({ path: path.split("?")[0].split("/") }) },
    );
  const setup = await call("setup", "POST", {
    name: "Books Test Owner",
    username: "books_test",
    password: `Test-${randomUUID()}`,
  });
  assert.equal(setup.status, 200);
  cookie = setup.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  const html =
    "<!doctype html><article><h1>Field notes</h1><p>Open sky</p><script>unsafeFunction()</script></article>";
  const document = "# Field guide\n\nWatch for the orchard.";
  const pdf = await readFile(
    join(process.cwd(), "tests", "fixtures", "sample.pdf"),
  );
  const image = await readFile(
    join(process.cwd(), "tests", "fixtures", "ocr-sample.png"),
  );
  const fixtures = {
    md: strToU8(document),
    txt: strToU8("Plain reading in the orchard"),
    html: strToU8(html),
    pdf,
    epub: zipSync({
      mimetype: [strToU8("application/epub+zip"), { level: 0 }],
      "META-INF/container.xml": strToU8(
        '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml" /></rootfiles></container>',
      ),
      "book.opf": strToU8(
        '<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><manifest><item id="one" href="chapter.xhtml" media-type="application/xhtml+xml" /></manifest><spine><itemref idref="one" /></spine></package>',
      ),
      "chapter.xhtml": strToU8(
        '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Book chapter</h1><p>Across the orchard.</p></body></html>',
      ),
    }),
    docx: zipSync({
      "[Content_Types].xml": strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
      "word/document.xml": strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>The orchard report.</w:t></w:r></w:p></w:body></w:document>',
      ),
    }),
    cbz: zipSync({ "001.png": image }),
  };
  const upload = (extension: string, bytes: Uint8Array) => {
    const body = new FormData();
    body.append(
      "file",
      new File([new Uint8Array(bytes)], `field-guide.${extension}`),
    );
    body.append("title", `Field guide ${extension}`);
    body.append("author", "Test writer");
    return call("books", "POST", body);
  };
  const items: Record<string, { id: string; revision: number }> = {};
  for (const [format, bytes] of Object.entries(fixtures)) {
    const response = await upload(format, bytes);
    assert.equal(
      response.status,
      201,
      `${format}: ${await response.clone().text()}`,
    );
    const item = await response.json();
    assert.equal(item.format, format);
    items[format] = item;
    const file = await call(`books/${item.id}/file?download=1`);
    assert.equal(file.status, 200);
    assert.deepEqual(
      new Uint8Array(await file.arrayBuffer()),
      new Uint8Array(bytes),
    );
    assert.match(file.headers.get("cache-control") ?? "", /no-store/);
  }
  const duplicate = await upload("md", fixtures.md);
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).id, items.md.id);
  const book = `books/${items.md.id}`;
  assert.equal((await call(`${book}/file`, "GET", undefined, {})).status, 401);
  for (const [format, text] of [
    ["md", "Watch for the orchard"],
    ["txt", "Plain reading in the orchard"],
    ["html", "Open sky"],
    ["epub", "Across the orchard"],
    ["docx", "The orchard report"],
  ]) {
    const reading = await call(`books/${items[format].id}/content?section=0`);
    assert.equal(
      reading.status,
      200,
      `${format}: ${await reading.clone().text()}`,
    );
    const parsed = await reading.json();
    assert.ok(parsed.html.includes(text), `Missing readable ${format} content`);
    assert.doesNotMatch(parsed.html, /unsafeFunction|<script/i);
  }
  for (const format of ["pdf", "cbz"]) {
    const reading = await call(`books/${items[format].id}/content?page=1`);
    assert.equal(reading.status, 200, `${format} render failed`);
    assert.match(reading.headers.get("content-type") ?? "", /^image\//);
    assert.ok((await reading.arrayBuffer()).byteLength > 0);
  }
  const range = await call(`books/${items.pdf.id}/file`, "GET", undefined, {
    cookie,
    range: "bytes=0-3",
  });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "%PDF");
  const readKey = await call("ai-connections", "POST", {
    action: "create-key",
    name: "Read Books",
    access: "read",
  });
  assert.equal(readKey.status, 201);
  const agent = { authorization: `Bearer ${(await readKey.json()).key}` };
  assert.equal(
    (await call(book, "PATCH", { revision: 1, title: "Blocked" }, agent))
      .status,
    403,
  );
  const excerpt = await call(`${book}/text?limit=10`, "GET", undefined, agent);
  assert.equal(excerpt.status, 200);
  assert.equal((await excerpt.json()).text.length, 10);
  const cleaned = await call(`books/${items.html.id}/text`);
  assert.equal(cleaned.status, 200);
  assert.match((await cleaned.clone().json()).text, /Open sky/);
  assert.doesNotMatch((await cleaned.json()).text, /unsafeFunction/);
  const update = await call(book, "PATCH", {
    revision: items.md.revision,
    tags: ["Research"],
    collections: ["Fieldwork"],
    favorite: true,
  });
  assert.equal(update.status, 200);
  assert.equal(
    (await call(book, "PATCH", { revision: items.md.revision, title: "Stale" }))
      .status,
    409,
  );
  const list = await call("books?q=Test%20writer&limit=3");
  assert.equal(list.status, 200);
  assert.equal((await list.json()).total, 7);
  const progress = { location: "chapter:1", percent: 43 };
  assert.equal((await call(`${book}/progress`, "PUT", progress)).status, 200);
  assert.deepEqual((await (await call(book)).json()).progress, progress);
  const annotation = await call(`${book}/annotations`, "POST", {
    location: "chapter:1",
    quote: "orchard",
    note: "Return in spring",
  });
  assert.equal(annotation.status, 201);
  const annotations = await call(`${book}/annotations`);
  assert.equal((await annotations.json()).items[0].quote, "orchard");
  const backups = await import("../src/lib/server/backups");
  const backup = await backups.startBackup();
  await backups.verifyBackup(backup.id);
  const restored = join(directory, "restored");
  await backups.restoreBackup(backup.id, restored);
  const { sqlite } = await import("../src/lib/server/db");
  const { createStorage } = await import("../src/lib/server/storage");
  const row = sqlite()
    .prepare("SELECT storage_key FROM books WHERE id=?")
    .get(items.md.id) as { storage_key: string };
  assert.deepEqual(
    new Uint8Array(
      await createStorage({ NIVRA_DATA_DIR: restored }).read(row.storage_key),
    ),
    fixtures.md,
  );
});
