#!/usr/bin/env node
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

const mebibyte = 1024 * 1024;
const formats = {
  pdf: ["application/pdf", ".pdf"],
  epub: ["application/epub+zip", ".epub"],
  md: ["text/markdown", ".md", ".markdown"],
  txt: ["text/plain", ".txt"],
  html: ["text/html", ".html", ".htm"],
  docx: [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".docx",
  ],
  cbz: ["application/vnd.comicbook+zip", ".cbz"],
  artifact: ["text/html", ".artifact"],
};
const usage = `Usage: node scripts/import-reader-library.mjs --reader-dir <restored-directory>
  [--staged-originals-root <directory>] [--max-book-bytes <bytes>]
  [--apply --nivra-url <https-origin>]

Without --apply, verify the snapshot and report counts without contacting Nivra.
For S3 snapshots, stage original files at their exact object keys under the
explicit originals root. The importer never connects to S3.
For --apply, load a scoped Nivra API key into NIVRA_API_KEY before running.
Use the same restored snapshot and destination to resume a partial import.`;

class ImportError extends Error {}

function requireImport(condition, message) {
  if (!condition) throw new ImportError(message);
}

function checksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function operationKey(...identity) {
  return `reader-import-v1-${checksum(JSON.stringify(identity))}`;
}

function targetOrigin(input) {
  let target;
  try {
    target = new URL(input);
  } catch {
    throw new ImportError(
      "Specify the intended Nivra origin with --nivra-url.",
    );
  }
  requireImport(
    (target.protocol === "https:" ||
      (target.protocol === "http:" &&
        ["127.0.0.1", "[::1]"].includes(target.hostname))) &&
      !target.username &&
      !target.password &&
      target.pathname === "/" &&
      !target.search &&
      !target.hash,
    "Use an HTTPS origin with no credentials, path, query, or fragment (HTTP is allowed on loopback).",
  );
  return target.origin;
}

async function restoredSnapshot(directory) {
  const root = await realpath(directory);
  const file = join(root, "reader.db");
  requireImport(
    (await lstat(file)).isFile(),
    "Use a restored directory containing an ordinary reader.db file.",
  );
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = await lstat(`${file}${suffix}`).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    requireImport(
      !sidecar,
      "Use a closed, standalone Reader snapshot without SQLite sidecars.",
    );
  }
  const url = pathToFileURL(file);
  url.searchParams.set("immutable", "1");
  return { root, db: new DatabaseSync(url, { readOnly: true }) };
}

async function originalsRoot(backend, stagedRoot, restoredRoot, generation) {
  if (backend === "s3") {
    requireImport(stagedRoot, "S3 snapshots require --staged-originals-root.");
    const root = await realpath(stagedRoot);
    requireImport(
      (await stat(root)).isDirectory(),
      "The staged root must be a directory.",
    );
    return root;
  }
  requireImport(
    !stagedRoot,
    "--staged-originals-root applies only to an S3 snapshot.",
  );
  if (backend === "sqlite") return undefined;
  return join(restoredRoot, "originals", `gen-${generation}`);
}

function originalKey(key) {
  requireImport(
    typeof key === "string" &&
      key.length <= 1024 &&
      key.trim() === key &&
      !/[\\\x00-\x1f]/u.test(key),
    "An original has an unsafe object key.",
  );
  const parts = key.split("/");
  requireImport(
    parts.every((part) => part && part !== "." && part !== ".."),
    "An original has an unsafe object key.",
  );
  return parts;
}

async function fileChunks(root, parts, expectedSize, consume) {
  const path = join(root, ...parts);
  requireImport(
    (await realpath(path)) === path,
    "An original path contains a symlink.",
  );
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    requireImport(
      info.isFile() && info.size === expectedSize,
      "An original file has the wrong type or size.",
    );
    // Read one extra byte to detect a file growing after the size check.
    const stream = handle.createReadStream({
      end: expectedSize,
      autoClose: false,
    });
    for await (const chunk of stream) consume(chunk);
  } finally {
    await handle.close();
  }
}

function embeddedChunks(db, generation) {
  const blob = db.prepare(
    `SELECT size_bytes, sha256, chunk_count FROM document_blobs
     WHERE object_key = ? AND generation = ?`,
  );
  const chunks = db.prepare(
    `SELECT chunk_index, byte_length,
       CASE WHEN length(data) <= ${4 * mebibyte} THEN data END AS data
     FROM document_blob_chunks
     WHERE object_key = ? AND generation = ? ORDER BY chunk_index`,
  );
  return (key, expectedSize, expectedHash, consume) => {
    const record = blob.get(key, generation);
    requireImport(
      record &&
        record.size_bytes === expectedSize &&
        /^[a-f0-9]{64}$/i.test(record.sha256) &&
        (!expectedHash || record.sha256.toLowerCase() === expectedHash),
      "An embedded original is missing or its size or checksum does not match.",
    );
    let index = 0;
    for (const chunk of chunks.iterate(key, generation)) {
      requireImport(
        chunk.chunk_index === index++ &&
          chunk.data instanceof Uint8Array &&
          chunk.data.length > 0 &&
          chunk.byte_length === chunk.data.length,
        "An embedded original contains an invalid chunk.",
      );
      consume(chunk.data);
    }
    requireImport(
      index === record.chunk_count,
      "An embedded original is missing chunks.",
    );
    return record.sha256.toLowerCase();
  };
}

async function readOriginal(reader, document, retain) {
  const { root, readEmbedded } = reader;
  const parts = originalKey(document.s3_key);
  const size = document.size_bytes;
  const digest = document.sha256;
  requireImport(
    (digest == null && readEmbedded) ||
      (typeof digest === "string" && /^[a-f0-9]{64}$/i.test(digest)),
    "An original has no valid SHA-256 checksum.",
  );
  let expectedHash = digest?.toLowerCase();
  const hash = createHash("sha256");
  const bytes = retain ? Buffer.allocUnsafe(size) : undefined;
  let offset = 0;
  const consume = (chunk) => {
    requireImport(
      offset + chunk.length <= size,
      "An original exceeds its recorded size.",
    );
    hash.update(chunk);
    bytes?.set(chunk, offset);
    offset += chunk.length;
  };
  if (readEmbedded)
    expectedHash = readEmbedded(document.s3_key, size, expectedHash, consume);
  else await fileChunks(root, parts, size, consume);
  requireImport(
    offset === size && hash.digest("hex") === expectedHash,
    "An original did not match the catalog checksum.",
  );
  return { bytes, digest: expectedHash };
}

function location(json) {
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    throw new ImportError("Reader has an invalid reading location.");
  }
  requireImport(
    value && typeof value === "object" && !Array.isArray(value),
    "Reader has an invalid reading location.",
  );
  return json;
}

function artifactHtml(bytes) {
  let html;
  try {
    html = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new ImportError("A Reader artifact is not valid UTF-8.");
  }
  requireImport(/\S/u.test(html), "A Reader artifact has no HTML source.");
  return html;
}

async function readerLibrary(db, path, stagedRoot) {
  db.exec("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON; BEGIN;");
  requireImport(
    db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok" &&
      !db.prepare("PRAGMA foreign_key_check").get(),
    "The restored Reader catalog failed SQLite integrity checks.",
  );
  const owner = db.prepare('SELECT id FROM "user" LIMIT 2').all();
  requireImport(
    owner.length === 1,
    "Expected a restored Reader catalog with one owner.",
  );
  const source = db
    .prepare(
      "SELECT active_backend AS backend, generation, phase FROM storage_state WHERE id = 1",
    )
    .get();
  requireImport(
    source &&
      ["local", "sqlite", "s3"].includes(source.backend) &&
      Number.isSafeInteger(source.generation) &&
      source.generation >= 1 &&
      source.phase === "stable",
    "The restored source storage backend must be recognized and stable.",
  );
  const ownerId = owner[0].id;
  const tags = db.prepare(
    `SELECT t.name FROM document_tags j JOIN tags t ON t.id = j.tag_id
     WHERE j.document_id = ? AND t.owner_id = ? ORDER BY t.name`,
  );
  const collections = db.prepare(
    `SELECT c.name FROM collection_documents j JOIN collections c ON c.id = j.collection_id
     WHERE j.document_id = ? AND c.owner_id = ? ORDER BY c.name`,
  );
  const progress = db.prepare(
    "SELECT locator_json, percent FROM progress WHERE document_id = ? AND owner_id = ?",
  );
  const annotations = db.prepare(
    `SELECT id, kind, locator_json, quote, note, color, created_at, updated_at FROM annotations
     WHERE document_id = ? AND owner_id = ? AND deleted_at IS NULL ORDER BY id`,
  );
  return {
    backend: source.backend,
    root: await originalsRoot(
      source.backend,
      stagedRoot,
      path,
      source.generation,
    ),
    readEmbedded:
      source.backend === "sqlite"
        ? embeddedChunks(db, source.generation)
        : undefined,
    documents: db
      .prepare(
        `SELECT id, s3_key, sha256, format, original_filename, title, author, size_bytes,
              favorite, language, added_at, updated_at, last_opened_at, reading_status
       FROM documents WHERE owner_id = ? ORDER BY id`,
      )
      .all(ownerId),
    metadata(document) {
      const reading = progress.get(document.id, ownerId);
      if (reading) {
        requireImport(
          Number.isFinite(reading.percent) &&
            reading.percent >= 0 &&
            reading.percent <= 1,
          "Reader has an invalid reading percentage.",
        );
      }
      return {
        identity: operationKey("record", ownerId, document.id),
        readerMetadata: {
          sourceId: document.id,
          language: document.language,
          createdAt: document.added_at,
          updatedAt: document.updated_at,
          lastOpenedAt: document.last_opened_at,
          readingStatus: document.reading_status,
        },
        title:
          document.title?.trim() ||
          document.original_filename.replace(/\.[^.]+$/u, "").trim() ||
          document.original_filename,
        author: document.author?.trim() || "",
        favorite: document.favorite === 1,
        tags: tags.all(document.id, ownerId).map((tag) => tag.name),
        collections: collections
          .all(document.id, ownerId)
          .map((collection) => collection.name),
        progress: reading
          ? {
              location: location(reading.locator_json),
              percent: reading.percent * 100,
            }
          : null,
        annotations: annotations
          .all(document.id, ownerId)
          .map((annotation) => ({
            location: location(annotation.locator_json),
            quote: annotation.quote,
            note: annotation.note,
            readerMetadata: {
              sourceId: annotation.id,
              kind: annotation.kind,
              color: annotation.color,
              createdAt: annotation.created_at,
              updatedAt: annotation.updated_at,
            },
          })),
      };
    },
  };
}

function verifyMetadata(metadata) {
  const source = metadata.readerMetadata;
  requireImport(
    metadata.title.length > 0 &&
      metadata.title.length <= 240 &&
      metadata.author.length <= 240,
    "A Reader title or author exceeds Nivra's limit.",
  );
  requireImport(
    source.sourceId.length > 0 &&
      source.sourceId.length <= 200 &&
      (source.language === null || source.language.length <= 100) &&
      [source.createdAt, source.updatedAt, source.lastOpenedAt ?? 0].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      ) &&
      ["unread", "reading", "finished"].includes(source.readingStatus),
    "A Reader record has invalid or unsupported catalog metadata.",
  );
  for (const labels of [metadata.tags, metadata.collections]) {
    requireImport(
      labels.length <= 100 &&
        labels.every(
          (name) =>
            name === name.trim() && name.length > 0 && name.length <= 100,
        ) &&
        new Set(labels.map((name) => name.toLowerCase())).size ===
          labels.length,
      "A Reader record has labels that would be rejected or merged by Nivra.",
    );
  }
  requireImport(
    (!metadata.progress || metadata.progress.location.length <= 16_384) &&
      metadata.annotations.every(
        ({ location, quote, note, readerMetadata: annotation }) =>
          location.length <= 16_384 &&
          quote.length <= 10_000 &&
          note.length <= 10_000 &&
          annotation.sourceId.length > 0 &&
          annotation.sourceId.length <= 200 &&
          ["highlight", "note"].includes(annotation.kind) &&
          typeof annotation.color === "string" &&
          annotation.color.length <= 100 &&
          [annotation.createdAt, annotation.updatedAt].every(
            (value) => Number.isSafeInteger(value) && value >= 0,
          ) &&
          Boolean(quote.trim() || note.trim()),
      ),
    "Reader progress or annotations are blank or exceed a Nivra limit.",
  );
}

async function verifySource(reader, maxBookBytes) {
  const summary = {
    backend: reader.backend,
    books: 0,
    pages: 0,
    bookProgress: 0,
    bookAnnotations: 0,
    pagesWithUnmappedMetadata: 0,
  };
  const seenBooks = new Set();
  const seenPages = new Set();
  for (const [index, document] of reader.documents.entries()) {
    try {
      requireImport(
        Object.hasOwn(formats, document.format),
        "Unsupported Reader format.",
      );
      const page = document.format === "artifact";
      requireImport(
        Number.isSafeInteger(document.size_bytes) &&
          document.size_bytes > 0 &&
          document.size_bytes <= (page ? mebibyte : maxBookBytes),
        page
          ? "A Reader artifact is empty or exceeds the 1 MiB Nivra Page limit."
          : "A Reader original is empty or exceeds --max-book-bytes.",
      );
      requireImport(
        typeof document.original_filename === "string" &&
          document.original_filename === basename(document.original_filename) &&
          !/[\\\x00-\x1f]/u.test(document.original_filename),
        "An original filename is unsafe.",
      );
      if (!page) {
        requireImport(
          formats[document.format]
            .slice(1)
            .includes(extname(document.original_filename).toLowerCase()),
          "An original filename does not match its Reader format.",
        );
      }
      const metadata = reader.metadata(document);
      verifyMetadata(metadata);
      const original = await readOriginal(reader, document, page);
      if (page) {
        requireImport(
          metadata.title.length <= 200 &&
            document.original_filename.length <= 240,
          "A Reader artifact title or filename exceeds the Nivra Page limit.",
        );
        artifactHtml(original.bytes);
        const identity = JSON.stringify([metadata.title, original.digest]);
        requireImport(
          !seenPages.has(identity),
          "Multiple Reader artifacts have the same title and bytes.",
        );
        seenPages.add(identity);
        summary.pages++;
        if (metadata.progress || metadata.annotations.length)
          summary.pagesWithUnmappedMetadata++;
      } else {
        requireImport(
          !seenBooks.has(original.digest),
          "Multiple Reader records contain the same original bytes.",
        );
        seenBooks.add(original.digest);
        summary.books++;
        summary.bookProgress += Number(Boolean(metadata.progress));
        summary.bookAnnotations += metadata.annotations.length;
      }
    } catch (error) {
      throw documentError(index, "source verification", error);
    }
  }
  return summary;
}

function documentError(index, phase, error) {
  return new ImportError(
    `Reader record ${index + 1}: ${phase} failed. ${
      error instanceof ImportError
        ? error.message
        : "Could not read or process this record."
    }`,
  );
}

function nivraApi(origin, apiKey) {
  return async (path, method = "GET", input, key) => {
    const headers = { authorization: `Bearer ${apiKey}` };
    const multipart = input instanceof FormData;
    if (input !== undefined && !multipart)
      headers["content-type"] = "application/json";
    if (key) headers["idempotency-key"] = key;
    const body =
      multipart || input === undefined ? input : JSON.stringify(input);
    for (let attempt = 0; attempt < 3; attempt++) {
      let response;
      let wait = 300 * 2 ** attempt;
      try {
        response = await fetch(`${origin}/api/v1/${path}`, {
          method,
          headers,
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(120_000),
        });
      } catch {
        if (attempt === 2)
          throw new ImportError(`Nivra did not respond to ${method}.`);
      }
      if (response) {
        if (response.ok) return response;
        await response.body?.cancel().catch(() => {});
        requireImport(
          response.status < 300 || response.status >= 400,
          "Nivra redirected the request; no redirect was followed.",
        );
        if (
          ![408, 429, 500, 502, 503, 504].includes(response.status) ||
          attempt === 2
        )
          throw new ImportError(
            `Nivra rejected ${method} (HTTP ${response.status}).`,
          );
        if (response.status === 429) {
          const hint = response.headers.get("Retry-After");
          const duration =
            hint && /^\d+$/u.test(hint)
              ? Number(hint) * 1000
              : Date.parse(hint ?? "") - Date.now();
          wait = Number.isFinite(duration)
            ? Math.max(wait, Math.min(120_000, duration))
            : 60_000;
        }
      }
      await delay(wait);
    }
  };
}

async function readJson(response) {
  const parts = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    requireImport(
      size <= 16 * mebibyte,
      "Nivra returned an oversized JSON response.",
    );
    parts.push(bytes);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts, size).toString("utf8"));
    requireImport(
      value && typeof value === "object",
      "Nivra returned invalid JSON.",
    );
    return value;
  } catch {
    throw new ImportError("Nivra returned invalid JSON.");
  }
}

function recordId(value) {
  requireImport(
    typeof value?.id === "string" && /^[a-z0-9_-]{1,128}$/i.test(value.id),
    "Nivra returned an invalid record ID.",
  );
  return value.id;
}

async function importPage(api, document, metadata, original) {
  const draft = {
    title: metadata.title,
    html: artifactHtml(original.bytes),
    readerMetadata: {
      ...metadata.readerMetadata,
      originalFilename: document.original_filename,
      author: metadata.author,
      tags: metadata.tags,
      collections: metadata.collections,
      favorite: metadata.favorite,
    },
  };
  const matches = new Set();
  let offset = 0;
  while (offset !== null) {
    const query = new URLSearchParams({
      readerSourceId: draft.readerMetadata.sourceId,
      limit: "100",
      offset: String(offset),
    });
    const list = await readJson(await api(`pages?${query}`));
    requireImport(
      Array.isArray(list.items) &&
        (list.nextOffset === null ||
          (Number.isSafeInteger(list.nextOffset) &&
            list.nextOffset > offset &&
            list.nextOffset <= 1_000_000)),
      "Nivra returned invalid Page pagination.",
    );
    for (const summary of list.items) {
      const candidate = await readJson(
        await api(`pages/${recordId(summary)}?source=1`),
      );
      requireImport(
        candidate.publication === null,
        "A matching Page is already published.",
      );
      requireImport(
        candidate.title === draft.title &&
          candidate.html === draft.html &&
          isDeepStrictEqual(candidate.readerMetadata, draft.readerMetadata),
        "A matching Page has changed; the existing Page was preserved.",
      );
      matches.add(recordId(candidate));
    }
    offset = list.nextOffset;
  }
  requireImport(
    matches.size <= 1,
    "Multiple matching private Pages already exist.",
  );
  const [existing] = matches;
  const id =
    existing ??
    recordId(
      await readJson(
        await api(
          "pages",
          "POST",
          draft,
          operationKey("page", metadata.identity),
        ),
      ),
    );
  const result = await readJson(await api(`pages/${id}?source=1`));
  requireImport(
    result.id === id &&
      result.title === draft.title &&
      result.publication === null &&
      isDeepStrictEqual(result.readerMetadata, draft.readerMetadata) &&
      typeof result.html === "string" &&
      checksum(result.html) === original.digest,
    "Nivra Page source, metadata, or private status did not verify.",
  );
}

async function verifyDestinationOriginal(
  api,
  path,
  expectedSize,
  expectedHash,
) {
  const response = await api(path);
  const hash = createHash("sha256");
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    requireImport(
      size <= expectedSize,
      "Nivra original exceeds the source size.",
    );
    hash.update(bytes);
  }
  requireImport(
    size === expectedSize && hash.digest("hex") === expectedHash,
    "Nivra original did not match the Reader bytes.",
  );
}

function sameNames(left, right) {
  return (
    Array.isArray(left) &&
    isDeepStrictEqual(left.slice().sort(), right.slice().sort())
  );
}

function progressMatches(value, expected) {
  return (
    value?.percent === expected.percent && value.location === expected.location
  );
}

function annotationMatches(value, expected) {
  return (
    value.quote === expected.quote &&
    value.note === expected.note &&
    value.location === expected.location &&
    isDeepStrictEqual(value.readerMetadata, expected.readerMetadata)
  );
}

async function importBook(api, document, metadata, original) {
  const form = new FormData();
  form.set(
    "file",
    new Blob([original.bytes], { type: formats[document.format][0] }),
    document.original_filename,
  );
  form.set("title", metadata.title);
  form.set("author", metadata.author);
  form.set("readerMetadata", JSON.stringify(metadata.readerMetadata));
  const uploaded = await readJson(await api("books", "POST", form));
  const id = recordId(uploaded);
  const path = `books/${id}`;
  const book = await readJson(await api(path));
  const bookMatches = (value) =>
    value.id === id &&
    value.sha256 === original.digest &&
    value.sizeBytes === document.size_bytes &&
    value.format === document.format &&
    isDeepStrictEqual(value.readerMetadata, metadata.readerMetadata) &&
    value.title === metadata.title &&
    value.author === metadata.author;
  requireImport(
    bookMatches(book),
    "Nivra returned a conflicting Book or the Reader title and author did not verify.",
  );
  await verifyDestinationOriginal(
    api,
    `${path}/file`,
    document.size_bytes,
    original.digest,
  );

  const metadataMatches = (value) =>
    sameNames(value.tags, metadata.tags) &&
    sameNames(value.collections, metadata.collections) &&
    value.favorite === metadata.favorite;
  if (!metadataMatches(book)) {
    requireImport(
      sameNames(book.tags, []) &&
        sameNames(book.collections, []) &&
        book.favorite === false &&
        book.revision === 1,
      "The matching Book has different metadata; existing Nivra changes were preserved.",
    );
    const response = await api(
      path,
      "PATCH",
      {
        tags: metadata.tags,
        collections: metadata.collections,
        favorite: metadata.favorite,
        revision: book.revision,
      },
      operationKey("metadata", metadata.identity),
    );
    await response.body?.cancel();
  }
  if (metadata.progress) {
    const current = await readJson(await api(path));
    if (!progressMatches(current.progress, metadata.progress)) {
      requireImport(
        current.progress === null,
        "The matching Book has different reading progress; existing Nivra progress was preserved.",
      );
      const response = await api(
        `${path}/progress`,
        "PUT",
        metadata.progress,
        operationKey("progress", metadata.identity),
      );
      await response.body?.cancel();
    }
  }

  const annotationsPath = `${path}/annotations`;
  const existing = await readJson(await api(annotationsPath));
  requireImport(
    Array.isArray(existing.items),
    "Nivra did not return Book annotations.",
  );
  const bySource = new Map(
    existing.items
      .filter((annotation) => annotation.readerMetadata)
      .map((annotation) => [annotation.readerMetadata.sourceId, annotation]),
  );
  const verifiedAnnotations = new Map();
  for (const annotation of metadata.annotations) {
    const { sourceId } = annotation.readerMetadata;
    const current = bySource.get(sourceId);
    requireImport(
      !current || annotationMatches(current, annotation),
      "The matching Book has a different annotation; existing Nivra changes were preserved.",
    );
    const stored =
      current ??
      (await readJson(
        await api(
          annotationsPath,
          "POST",
          annotation,
          operationKey("annotation", metadata.identity, sourceId),
        ),
      ));
    const annotationId = recordId(stored);
    requireImport(
      !verifiedAnnotations.has(annotationId),
      "Nivra reused an annotation ID.",
    );
    verifiedAnnotations.set(annotationId, annotation);
  }

  const [result, annotations] = await Promise.all([
    api(path).then(readJson),
    api(annotationsPath).then(readJson),
  ]);
  requireImport(
    bookMatches(result) &&
      metadataMatches(result) &&
      (!metadata.progress ||
        progressMatches(result.progress, metadata.progress)) &&
      Array.isArray(annotations.items) &&
      [...verifiedAnnotations].every(([annotationId, annotation]) =>
        annotations.items.some(
          (item) =>
            item.id === annotationId && annotationMatches(item, annotation),
        ),
      ),
    "Nivra Book metadata, progress, or annotations did not verify.",
  );
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        help: { type: "boolean", short: "h" },
        "reader-dir": { type: "string" },
        "staged-originals-root": { type: "string" },
        "max-book-bytes": { type: "string", default: String(25 * mebibyte) },
        "nivra-url": { type: "string" },
        apply: { type: "boolean" },
      },
    }));
  } catch {
    throw new ImportError(usage);
  }
  if (values.help) {
    console.log(usage);
    return;
  }
  requireImport(values["reader-dir"], usage);
  const maxBookBytes = Number(values["max-book-bytes"]);
  requireImport(
    /^\d+$/u.test(values["max-book-bytes"]) &&
      maxBookBytes > 0 &&
      maxBookBytes <= 250 * mebibyte,
    "--max-book-bytes must be a positive integer no larger than 262144000.",
  );
  let api;
  if (values.apply) {
    const origin = targetOrigin(values["nivra-url"]);
    const apiKey = process.env.NIVRA_API_KEY;
    requireImport(
      /^[\x21-\x7e]+$/u.test(apiKey ?? ""),
      "Load the scoped Nivra key into NIVRA_API_KEY.",
    );
    api = nivraApi(origin, apiKey);
  }
  const { db, root } = await restoredSnapshot(values["reader-dir"]);
  try {
    const reader = await readerLibrary(
      db,
      root,
      values["staged-originals-root"],
    );
    const source = await verifySource(reader, maxBookBytes);
    if (!api) {
      console.log(JSON.stringify({ mode: "verify", source }, null, 2));
      return;
    }
    const verified = { books: 0, pages: 0 };
    try {
      for (const [index, document] of reader.documents.entries()) {
        try {
          const original = await readOriginal(reader, document, true);
          const metadata = reader.metadata(document);
          if (document.format === "artifact") {
            await importPage(api, document, metadata, original);
            verified.pages++;
          } else {
            await importBook(api, document, metadata, original);
            verified.books++;
          }
        } catch (error) {
          throw documentError(index, "destination import", error);
        }
      }
    } finally {
      console.log(JSON.stringify({ mode: "apply", source, verified }, null, 2));
    }
  } finally {
    db.close();
  }
}

await main().catch((error) => {
  console.error(
    error instanceof ImportError
      ? error.message
      : "Could not read the restored Reader catalog or its staged originals.",
  );
  process.exitCode = 1;
});
