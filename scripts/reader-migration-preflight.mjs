import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import Database from "better-sqlite3";

const [restoredDirectory, stagedOriginals, ...extra] = process.argv.slice(2);
const formats = ["pdf", "epub", "md", "txt", "html", "docx", "cbz", "artifact"];

async function verifyFile(root, key, size, expectedHash) {
  if (!root) return "notStaged";
  const parts = key.split("/");
  if (
    parts.some(
      (part) =>
        !part || part === "." || part === ".." || /[\\\x00-\x1f]/.test(part),
    )
  )
    return "unsafeKey";

  let file;
  try {
    file = await realpath(join(root, ...parts));
  } catch (error) {
    if (error.code === "ENOENT") return "missing";
    throw error;
  }
  if (!file.startsWith(`${root}${sep}`)) return "unsafeKey";
  const info = await stat(file);
  if (!info.isFile() || info.size !== size) return "mismatch";
  if (!expectedHash) return "missingDigest";
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex") === expectedHash.toLowerCase()
    ? "verified"
    : "mismatch";
}

async function inspect() {
  const db = new Database(join(restoredDirectory, "reader.db"), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    db.pragma("trusted_schema = OFF");
    if (
      db.pragma("quick_check", { simple: true }) !== "ok" ||
      db.pragma("foreign_key_check").length
    )
      throw new Error(
        "The restored Reader catalog failed SQLite integrity checks.",
      );

    const source = db
      .prepare(
        "SELECT active_backend AS backend, generation, phase FROM storage_state WHERE id = 1",
      )
      .get();
    if (!source || !["local", "sqlite", "s3"].includes(source.backend))
      throw new Error(
        "The restored catalog has no recognized active storage backend.",
      );
    const count = (sql) => db.prepare(sql).pluck().get();
    if (count('SELECT count(*) FROM "user"') !== 1)
      throw new Error("Expected a restored Reader catalog with one owner.");

    const byFormat = {};
    const preparation = {};
    let largePages = 0;
    let unsupportedFormats = 0;
    const originals = {};
    const root = stagedOriginals
      ? await realpath(stagedOriginals)
      : source.backend === "local"
        ? await realpath(
            join(restoredDirectory, "originals", `gen-${source.generation}`),
          )
        : undefined;
    const blob = db.prepare(
      `SELECT size_bytes, sha256, chunk_count FROM document_blobs
       WHERE object_key = ? AND generation = ?`,
    );
    const chunks = db.prepare(
      `SELECT chunk_index, byte_length, data FROM document_blob_chunks
       WHERE object_key = ? AND generation = ? ORDER BY chunk_index`,
    );
    const readEmbedded = (key, expectedSize, expectedHash) => {
      const record = blob.get(key, source.generation);
      if (!record) return "missing";
      const hash = createHash("sha256");
      let size = 0;
      let index = 0;
      for (const chunk of chunks.iterate(key, source.generation)) {
        if (
          chunk.chunk_index !== index++ ||
          chunk.byte_length !== chunk.data.length
        )
          return "mismatch";
        size += chunk.data.length;
        hash.update(chunk.data);
      }
      const digest = hash.digest("hex");
      return index === record.chunk_count &&
        size === expectedSize &&
        size === record.size_bytes &&
        digest === record.sha256 &&
        (!expectedHash || digest === expectedHash.toLowerCase())
        ? "verified"
        : "mismatch";
    };

    const documents = db.prepare(
      "SELECT format, status, s3_key, size_bytes, sha256 FROM documents",
    );
    for (const row of documents.iterate()) {
      if (formats.includes(row.format))
        byFormat[row.format] = (byFormat[row.format] ?? 0) + 1;
      else unsupportedFormats++;
      const status = ["queued", "processing", "ready", "failed"].includes(
        row.status,
      )
        ? row.status
        : "unknown";
      preparation[status] = (preparation[status] ?? 0) + 1;
      if (row.format === "artifact" && row.size_bytes > 1024 * 1024)
        largePages++;
      const result =
        source.backend === "sqlite" && !stagedOriginals
          ? readEmbedded(row.s3_key, row.size_bytes, row.sha256)
          : await verifyFile(root, row.s3_key, row.size_bytes, row.sha256);
      originals[result] = (originals[result] ?? 0) + 1;
    }
    const documentsTotal = count("SELECT count(*) FROM documents");
    const ready =
      source.phase === "stable" &&
      !unsupportedFormats &&
      !largePages &&
      (originals.verified ?? 0) === documentsTotal;
    console.log(
      JSON.stringify(
        {
          sourceBackend: source.backend,
          storageStable: source.phase === "stable",
          destinations: {
            books:
              documentsTotal - (byFormat.artifact ?? 0) - unsupportedFormats,
            pages: byFormat.artifact ?? 0,
          },
          formats: byFormat,
          preparation,
          readingState: {
            progress: count("SELECT count(*) FROM progress"),
            annotations: count(
              "SELECT count(*) FROM annotations WHERE deleted_at IS NULL",
            ),
            tags: count("SELECT count(*) FROM tags"),
            collections: count("SELECT count(*) FROM collections"),
          },
          originals,
          unsupportedFormats,
          oversizedPages: largePages,
          readyForImportRehearsal: ready,
        },
        null,
        2,
      ),
    );
    if (!ready) process.exitCode = 2;
  } finally {
    db.close();
  }
}

if (!restoredDirectory || extra.length) {
  console.error(
    "Usage: node scripts/reader-migration-preflight.mjs <restored-reader-directory> [staged-originals-root]",
  );
  process.exitCode = 1;
} else {
  await inspect().catch((error) => {
    console.error(
      error.code
        ? "Could not inspect the restored catalog or its staged originals."
        : error.message,
    );
    process.exitCode = 1;
  });
}
