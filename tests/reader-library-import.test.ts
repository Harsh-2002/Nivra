import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const script = fileURLToPath(
  new URL("../scripts/import-reader-library.mjs", import.meta.url),
);
const bookBytes = Buffer.from("Synthetic Reader example: café\n");
const html = "<!doctype html><title>Synthetic page</title><h1>Example</h1>";
const key = "synthetic-reader-import-test";
const locator = '{"kind":"text","offset":12}';
const title = "Reader café";
const author = "Test Author";

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fixture(t: TestContext, backend: "local" | "sqlite" | "s3") {
  const directory = await mkdtemp(join(tmpdir(), "nivra-reader-import-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, "reader.db");
  const db = new DatabaseSync(dbPath);
  // A CI fixture mirrors only the Reader columns used by the importer.
  const migrations = process.env.READER_TEST_MIGRATIONS_DIR;
  if (migrations) {
    const files = (await readdir(migrations))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    assert(files.length > 0);
    for (const name of files) {
      await readFile(join(migrations, name), "utf8").then((sql) =>
        db.exec(sql),
      );
    }
  } else {
    db.exec(`
      CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT, email TEXT);
      CREATE TABLE storage_state (id INTEGER, active_backend TEXT, generation INTEGER, phase TEXT, updated_at INTEGER);
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, owner_id TEXT REFERENCES user(id), s3_key TEXT,
        sha256 TEXT, format TEXT, original_filename TEXT, title TEXT, author TEXT,
        size_bytes INTEGER, favorite INTEGER, language TEXT, added_at INTEGER,
        updated_at INTEGER, last_opened_at INTEGER, reading_status TEXT
      );
      CREATE TABLE tags (id TEXT, owner_id TEXT, name TEXT, created_at INTEGER);
      CREATE TABLE document_tags (document_id TEXT, tag_id TEXT);
      CREATE TABLE collections (id TEXT, owner_id TEXT, name TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE collection_documents (collection_id TEXT, document_id TEXT, added_at INTEGER);
      CREATE TABLE progress (
        document_id TEXT, owner_id TEXT, locator_json TEXT, percent REAL, updated_at INTEGER, device_updated_at INTEGER
      );
      CREATE TABLE annotations (
        id TEXT, owner_id TEXT, document_id TEXT, kind TEXT, locator_json TEXT,
        quote TEXT, note TEXT, color TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER
      );
      CREATE TABLE document_blobs (
        object_key TEXT, generation INTEGER, size_bytes INTEGER, sha256 TEXT,
        chunk_size INTEGER, chunk_count INTEGER, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE document_blob_chunks (
        object_key TEXT, generation INTEGER, chunk_index INTEGER, byte_length INTEGER, data BLOB
      );
    `);
  }
  db.exec(`
    INSERT INTO user (id, name, email) VALUES ('reader-owner', 'Reader', 'reader@example.invalid');
    INSERT INTO tags (id, owner_id, name, created_at) VALUES ('tag', 'reader-owner', 'Fiction', 123);
    INSERT INTO collections (id, owner_id, name, created_at, updated_at) VALUES ('collection', 'reader-owner', 'Shelf', 123, 124);
  `);
  db.prepare(
    "INSERT INTO storage_state (id, active_backend, generation, phase, updated_at) VALUES (1, ?, 7, 'stable', 125)",
  ).run(backend);

  const root =
    backend === "s3"
      ? join(directory, "staged")
      : join(directory, "originals/gen-7");
  const bookPath = join(root, "private/library/book.txt");
  const pagePath = join(root, "private/library/page.artifact");
  const originals = [
    {
      id: "01-book",
      path: bookPath,
      objectKey: "private/library/book.txt",
      bytes: bookBytes,
      format: "txt",
      filename: "Original café.txt",
      title,
      author,
    },
    {
      id: "02-page",
      path: pagePath,
      objectKey: "private/library/page.artifact",
      bytes: Buffer.from(html),
      format: "artifact",
      filename: "page.artifact",
      title: "Page #1",
      author: null,
    },
  ];
  for (const original of originals) {
    const digest = sha256(original.bytes);
    db.prepare(
      `
      INSERT INTO documents (id, owner_id, s3_key, sha256, format, original_filename,
        title, author, size_bytes, favorite, language, added_at, updated_at,
        last_opened_at, reading_status)
      VALUES (?, 'reader-owner', ?, ?, ?, ?, ?, ?, ?, 1, 'en', 123, 456, 321, 'reading')
    `,
    ).run(
      original.id,
      original.objectKey,
      backend === "sqlite" ? null : digest,
      original.format,
      original.filename,
      original.title,
      original.author,
      original.bytes.length,
    );
    if (backend === "sqlite") {
      db.prepare(
        `
        INSERT INTO document_blobs
          (object_key, generation, size_bytes, sha256, chunk_size, chunk_count, created_at, updated_at)
        VALUES (?, 7, ?, ?, 18, 2, 123, 456)
      `,
      ).run(original.objectKey, original.bytes.length, digest);
      for (const [index, bytes] of [
        original.bytes.subarray(0, 18),
        original.bytes.subarray(18),
      ].entries()) {
        db.prepare(
          `
          INSERT INTO document_blob_chunks (object_key, generation, chunk_index, byte_length, data)
          VALUES (?, 7, ?, ?, ?)
        `,
        ).run(original.objectKey, index, bytes.length, bytes);
      }
    } else {
      await mkdir(dirname(original.path), { recursive: true });
      await writeFile(original.path, original.bytes);
    }
  }
  db.exec(`
    INSERT INTO document_tags (document_id, tag_id) VALUES ('01-book', 'tag'), ('02-page', 'tag');
    INSERT INTO collection_documents (collection_id, document_id, added_at) VALUES ('collection', '01-book', 123);
  `);
  db.prepare(
    `
    INSERT INTO progress (document_id, owner_id, locator_json, percent, updated_at, device_updated_at)
    VALUES ('01-book', 'reader-owner', ?, .25, 123, 120)
  `,
  ).run(locator);
  const annotation = db.prepare(`
    INSERT INTO annotations (id, owner_id, document_id, kind, locator_json, quote, note, color, created_at, updated_at, deleted_at)
    VALUES (?, 'reader-owner', '01-book', 'highlight', ?, 'A quote', 'A note', 'ochre', 123, 124, ?)
  `);
  annotation.run("annotation-a", locator, null);
  annotation.run("annotation-b", locator, null);
  annotation.run("annotation-deleted", locator, 125);
  db.close();
  return { directory, dbPath, root, bookPath, pagePath };
}

function importLibrary(directory: string, ...options: string[]) {
  return execute(
    process.execPath,
    [script, "--reader-dir", directory, ...options],
    {
      env: { NODE_ENV: "test", NIVRA_API_KEY: key },
    },
  );
}

type Annotation = {
  id: string;
  location: string;
  quote: string;
  note: string;
  readerMetadata: {
    sourceId: string;
    kind: string;
    color: string;
    createdAt: number;
    updatedAt: number;
  };
};
type Book = {
  id: string;
  title: string;
  author: string;
  filename: string;
  format: string;
  revision: number;
  sha256: string;
  sizeBytes: number;
  readerMetadata: unknown;
  progress: { location: string; percent: number } | null;
  tags: string[];
  collections: string[];
  favorite: boolean;
};
type Page = {
  id: string;
  title: string;
  html: string;
  publication: null;
  readerMetadata: { sourceId: string; tags: string[]; favorite: boolean };
};

async function requestBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function destination(
  t: TestContext,
  options: {
    corruptOriginal?: boolean;
    redirect?: boolean;
    rotateKey?: boolean;
    existingBook?: boolean;
  } = {},
) {
  const pages: Page[] = [];
  const annotations: Annotation[] = [];
  const requests: Array<{ method?: string; path: string; key?: string }> = [];
  let book: Book | undefined;
  let stored = Buffer.alloc(0);
  let failedResponse = false;
  let redirected = false;
  let failure: unknown;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    const path = url.pathname;
    const method = request.method;
    const operationKey = request.headers["idempotency-key"];
    assert(typeof operationKey === "string" || operationKey === undefined);
    requests.push({ method, path, key: operationKey });
    const json = (value: unknown, status = 200) =>
      response
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(value));
    try {
      if (path === "/redirected") redirected = true;
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      if (options.rotateKey) return json({}, 401);
      if (options.redirect)
        return response.writeHead(307, { location: "/redirected" }).end();
      if (method === "POST" && path === "/api/v1/books") {
        assert.equal(operationKey, undefined);
        const form = await new Response(
          new Uint8Array(await requestBody(request)),
          {
            headers: { "content-type": request.headers["content-type"]! },
          },
        ).formData();
        const file = form.get("file");
        assert(file instanceof File);
        stored = Buffer.from(await file.arrayBuffer());
        if (book) return json(book);
        book = {
          id: randomUUID(),
          title: String(form.get("title")),
          author: String(form.get("author")),
          filename: file.name,
          format: "txt",
          revision: 1,
          sha256: sha256(stored),
          sizeBytes: stored.length,
          readerMetadata: options.existingBook
            ? null
            : JSON.parse(String(form.get("readerMetadata"))),
          progress: null,
          tags: [],
          collections: [],
          favorite: false,
        };
        if (
          !options.corruptOriginal &&
          !options.existingBook &&
          !failedResponse
        ) {
          failedResponse = true;
          return json({}, 503);
        }
        return json(book, 201);
      }
      if (book && path === `/api/v1/books/${book.id}`) {
        if (method === "GET") return json(book);
        assert.equal(method, "PATCH");
        assert(operationKey);
        const { revision, ...metadata } = JSON.parse(
          (await requestBody(request)).toString(),
        );
        assert.equal(revision, book.revision);
        book = { ...book, ...metadata, revision: revision + 1 };
        return json(book);
      }
      if (book && path === `/api/v1/books/${book.id}/file` && method === "GET")
        return response.end(
          options.corruptOriginal ? Buffer.alloc(stored.length) : stored,
        );
      if (
        book &&
        path === `/api/v1/books/${book.id}/progress` &&
        method === "PUT"
      ) {
        assert(operationKey);
        book.progress = JSON.parse((await requestBody(request)).toString());
        return json(book);
      }
      if (book && path === `/api/v1/books/${book.id}/annotations`) {
        if (method === "GET") return json({ items: annotations });
        assert.equal(method, "POST");
        assert(operationKey);
        const annotation: Annotation = {
          ...JSON.parse((await requestBody(request)).toString()),
          id: randomUUID(),
        };
        annotations.push(annotation);
        return json(annotation, 201);
      }
      if (path === "/api/v1/pages") {
        if (method === "GET") {
          const sourceId = url.searchParams.get("readerSourceId");
          const items = pages.filter(
            (page) => page.readerMetadata.sourceId === sourceId,
          );
          return json({ items, total: items.length, nextOffset: null });
        }
        assert.equal(method, "POST");
        assert(operationKey);
        const draft = JSON.parse((await requestBody(request)).toString());
        const page = { ...draft, id: randomUUID(), publication: null };
        pages.push(page);
        return json(page, 201);
      }
      const page = pages.find((item) => path === `/api/v1/pages/${item.id}`);
      if (page && method === "GET") {
        assert.equal(url.searchParams.get("source"), "1");
        return json(page);
      }
      assert.fail(`Unexpected request: ${method} ${path}`);
    } catch (error) {
      failure = error;
      return json({}, 400);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (failure) throw failure;
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}`,
    pages,
    annotations,
    requests,
    get book() {
      return book;
    },
    get redirected() {
      return redirected;
    },
  };
}

test("imports a restored local library and safely repeats after a lost upload response", async (t) => {
  const source = await fixture(t, "local");
  const before = await readFile(source.dbPath);
  const nivra = await destination(t);
  const apply = ["--apply", "--nivra-url", nivra.url];
  const first = await importLibrary(source.directory, ...apply);
  assert.deepEqual(JSON.parse(first.stdout).verified, { books: 1, pages: 1 });
  assert.deepEqual(nivra.book?.readerMetadata, {
    sourceId: "01-book",
    language: "en",
    createdAt: 123,
    updatedAt: 456,
    lastOpenedAt: 321,
    readingStatus: "reading",
  });
  assert.equal(nivra.book?.filename, "Original café.txt");
  assert.equal(nivra.book?.title, title);
  assert.equal(nivra.book?.author, author);
  assert.deepEqual(nivra.book?.tags, ["Fiction"]);
  assert.deepEqual(nivra.book?.collections, ["Shelf"]);
  assert.equal(nivra.book?.favorite, true);
  assert.deepEqual(nivra.book?.progress, { location: locator, percent: 25 });
  assert.equal(nivra.annotations.length, 2);
  assert(
    nivra.annotations.every(
      (annotation) =>
        annotation.location === locator &&
        annotation.quote === "A quote" &&
        annotation.note === "A note" &&
        annotation.readerMetadata.kind === "highlight" &&
        annotation.readerMetadata.color === "ochre" &&
        annotation.readerMetadata.createdAt === 123 &&
        annotation.readerMetadata.updatedAt === 124,
    ),
  );
  assert.equal(nivra.pages[0].html, html);
  assert.equal(nivra.pages[0].publication, null);
  assert.equal(nivra.pages[0].readerMetadata.sourceId, "02-page");
  assert.deepEqual(nivra.pages[0].readerMetadata.tags, ["Fiction"]);
  assert.equal(nivra.pages[0].readerMetadata.favorite, true);
  assert.equal(
    nivra.requests.filter(
      (request) =>
        request.method === "POST" && request.path === "/api/v1/books",
    ).length,
    2,
  );
  const keys = nivra.requests.flatMap((request) => request.key ?? []);
  assert.equal(keys.length, 5);
  assert.equal(new Set(keys).size, keys.length);

  const initialRequests = nivra.requests.length;
  const repeated = await importLibrary(source.directory, ...apply);
  assert.deepEqual(JSON.parse(repeated.stdout).verified, {
    books: 1,
    pages: 1,
  });
  assert(!nivra.requests.slice(initialRequests).some((request) => request.key));
  assert.equal(nivra.annotations.length, 2);
  assert.equal(nivra.pages.length, 1);
  assert.deepEqual(await readFile(source.dbPath), before);
  assert.deepEqual((await readdir(source.directory)).sort(), [
    "originals",
    "reader.db",
  ]);
  assert.deepEqual(await readFile(source.bookPath), bookBytes);

  nivra.pages[0].title = "Renamed after import";
  await assert.rejects(
    importLibrary(source.directory, ...apply),
    /matching Page has changed/,
  );
  assert.equal(nivra.pages.length, 1);
  assert.equal(nivra.pages[0].title, "Renamed after import");
  nivra.pages[0].title = "Page #1";

  assert(nivra.book);
  const current = nivra.book;
  assert(current.progress);
  const previousProgress = current.progress;
  current.progress = { location: '{"kind":"text","offset":99}', percent: 90 };
  const beforeProgressCheck = nivra.requests.length;
  await assert.rejects(
    importLibrary(source.directory, ...apply),
    /different reading progress/,
  );
  assert.equal(current.progress.percent, 90);
  assert(
    !nivra.requests.slice(beforeProgressCheck).some((request) => request.key),
  );

  current.progress = previousProgress;
  current.tags = [];
  current.collections = [];
  current.favorite = false;
  current.revision++;
  const beforeMetadataCheck = nivra.requests.length;
  await assert.rejects(
    importLibrary(source.directory, ...apply),
    /different metadata/,
  );
  assert(
    !nivra.requests.slice(beforeMetadataCheck).some((request) => request.key),
  );
});

test("verifies embedded chunks and requires explicitly staged S3 originals", async (t) => {
  const embedded = await fixture(t, "sqlite");
  const s3 = await fixture(t, "s3");
  const dry = await importLibrary(embedded.directory);
  assert.deepEqual(JSON.parse(dry.stdout).source, {
    backend: "sqlite",
    books: 1,
    pages: 1,
    bookProgress: 1,
    bookAnnotations: 2,
    pagesWithUnmappedMetadata: 0,
  });
  await assert.rejects(
    importLibrary(s3.directory),
    /require --staged-originals-root/,
  );
  const staged = await importLibrary(
    s3.directory,
    "--staged-originals-root",
    s3.root,
  );
  assert.equal(JSON.parse(staged.stdout).source.backend, "s3");
  for (const [source, extra] of [
    [embedded, []],
    [s3, ["--staged-originals-root", s3.root]],
  ] as const) {
    const nivra = await destination(t);
    const applied = await importLibrary(
      source.directory,
      "--apply",
      "--nivra-url",
      nivra.url,
      ...extra,
    );
    assert.deepEqual(JSON.parse(applied.stdout).verified, {
      books: 1,
      pages: 1,
    });
  }
  const db = new DatabaseSync(embedded.dbPath);
  db.exec(
    "DELETE FROM document_blob_chunks WHERE object_key LIKE '%book.txt' AND chunk_index = 1",
  );
  db.close();
  await assert.rejects(importLibrary(embedded.directory), /missing chunks/);
});

test("rejects source symlinks, altered bytes, unsupported sizes, and duplicate originals before writes", async (t) => {
  const source = await fixture(t, "local");
  const nivra = await destination(t);
  const apply = ["--apply", "--nivra-url", nivra.url];
  await assert.rejects(
    importLibrary(source.directory, ...apply, "--max-book-bytes", "1"),
    /exceeds --max-book-bytes/,
  );
  await writeFile(source.bookPath, Buffer.alloc(bookBytes.length));
  await assert.rejects(
    importLibrary(source.directory, ...apply),
    /catalog checksum/,
  );
  const outside = join(source.directory, "outside.txt");
  await writeFile(outside, bookBytes);
  await rm(source.bookPath);
  await symlink(outside, source.bookPath);
  await assert.rejects(
    importLibrary(source.directory, ...apply),
    /contains a symlink/,
  );
  await rm(source.bookPath);
  await writeFile(source.bookPath, bookBytes);
  const db = new DatabaseSync(source.dbPath);
  db.exec(
    "UPDATE documents SET s3_key = '../outside.txt' WHERE id = '01-book'",
  );
  await assert.rejects(
    importLibrary(source.directory, ...apply),
    /unsafe object key/,
  );
  db.exec(
    "UPDATE documents SET s3_key = 'private/library/book.txt' WHERE id = '01-book'",
  );
  db.prepare(
    `
    UPDATE documents SET format = 'txt', original_filename = 'copied.txt', sha256 = ?, size_bytes = ?
    WHERE id = '02-page'
  `,
  ).run(sha256(bookBytes), bookBytes.length);
  db.close();
  await writeFile(source.pagePath, bookBytes);
  await assert.rejects(
    importLibrary(source.directory, ...apply),
    /same original bytes/,
  );
  assert.deepEqual(nivra.requests, []);
});

test("refuses redirects and never credits a conflicting or corrupt destination record", async (t) => {
  const source = await fixture(t, "local");
  const redirect = await destination(t, { redirect: true });
  const expired = await destination(t, { rotateKey: true });
  const existing = await destination(t, { existingBook: true });
  const corrupt = await destination(t, { corruptOriginal: true });
  await assert.rejects(
    importLibrary(source.directory, "--apply", "--nivra-url", redirect.url),
    /no redirect was followed/,
  );
  assert.equal(redirect.redirected, false);
  await assert.rejects(
    importLibrary(source.directory, "--apply", "--nivra-url", expired.url),
    /HTTP 401/,
  );
  for (const [nivra, message] of [
    [existing, /conflicting Book/],
    [corrupt, /did not match the Reader bytes/],
  ] as const) {
    await assert.rejects(
      importLibrary(source.directory, "--apply", "--nivra-url", nivra.url),
      (error: unknown) => {
        const result = error as { stdout: string; stderr: string };
        assert.match(result.stderr, message);
        assert.deepEqual(JSON.parse(result.stdout).verified, {
          books: 0,
          pages: 0,
        });
        assert(!result.stdout.includes(key));
        assert(!result.stderr.includes(key));
        return true;
      },
    );
    assert(!nivra.requests.some((request) => request.key));
  }
});
