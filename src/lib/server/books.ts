import { createHash, randomUUID } from "node:crypto";
import { and, count, desc, eq, sql } from "drizzle-orm";
import {
  bookAnnotationInput,
  bookFormats,
  bookProgressInput,
  booksQuery,
  createBookMetadata,
  updateBookInput,
  type BookFormat,
  type BookSummary,
  type ReaderBookMetadata,
} from "../books";
import { idSchema, revisionInput } from "./api-schemas";
import { BookArchive } from "./books-reading/archive";
import { uploadLimit } from "./config";
import type { ContentCommand, ContentResult } from "./content-service";
import { db } from "./db";
import { isPdf } from "./extract";
import { safeName } from "./file-response";
import { HttpError } from "./http";
import { completionEvent } from "./jobs";
import { pinStoredFiles, storage, storedFileResponse } from "./storage";
import { storageOperation } from "./storage-operations";
import { bookAnnotations, bookProgress, books } from "./schema";

const summaryFields = {
  id: books.id,
  title: books.title,
  author: books.author,
  filename: books.filename,
  format: books.format,
  sizeBytes: books.sizeBytes,
  revision: books.revision,
  createdAt: books.createdAt,
  updatedAt: books.updatedAt,
  progress: {
    location: bookProgress.location,
    percent: bookProgress.percent,
  },
  tags: books.tags,
  collections: books.collections,
  favorite: books.favorite,
};
const originalFields = {
  ...summaryFields,
  sha256: books.sha256,
  storageKey: books.storageKey,
  readerMetadata: books.readerMetadata,
};
const annotationFields = {
  id: bookAnnotations.id,
  location: bookAnnotations.location,
  quote: bookAnnotations.quote,
  note: bookAnnotations.note,
  createdAt: bookAnnotations.createdAt,
  readerMetadata: bookAnnotations.readerMetadata,
};
const ownerBook = (owner: string, id: string) =>
  and(eq(books.ownerId, owner), eq(books.id, id));
const annotationForBook = (bookId: string, id: string) =>
  and(eq(bookAnnotations.bookId, bookId), eq(bookAnnotations.id, id));
const bookNotFound = () => new HttpError(404, "This book was not found.");
const revisionConflict = () =>
  new HttpError(409, "This book changed. Reload it before trying again.");

function getOriginal(owner: string, id: string) {
  const row = db()
    .select(originalFields)
    .from(books)
    .leftJoin(bookProgress, eq(bookProgress.bookId, books.id))
    .where(ownerBook(owner, id))
    .get();
  if (!row) throw bookNotFound();
  const { storageKey, sha256, readerMetadata, ...book } = row;
  return { book, storageKey, sha256, readerMetadata };
}

export function getBook(owner: string, id: string) {
  const { book, sha256, readerMetadata } = getOriginal(owner, id);
  return { ...book, sha256, readerMetadata };
}

function bookWithHash(owner: string, sha256: string) {
  return db()
    .select(summaryFields)
    .from(books)
    .leftJoin(bookProgress, eq(bookProgress.bookId, books.id))
    .where(and(eq(books.ownerId, owner), eq(books.sha256, sha256)))
    .get();
}

function listBooks(owner: string, query: URLSearchParams | undefined) {
  const { q, offset, limit, format, favorite } = booksQuery.parse(
    Object.fromEntries(query ?? []),
  );
  const where = and(
    eq(books.ownerId, owner),
    format === undefined ? undefined : eq(books.format, format),
    favorite === undefined
      ? undefined
      : eq(books.favorite, favorite === "1" || favorite === "true"),
    q
      ? sql`(
          instr(nivra_fold(${books.title}), nivra_fold(${q})) > 0
          OR instr(nivra_fold(${books.author}), nivra_fold(${q})) > 0
          OR instr(nivra_fold(${books.filename}), nivra_fold(${q})) > 0
          OR EXISTS (
            SELECT 1 FROM json_each(${books.tags})
            WHERE instr(nivra_fold(value), nivra_fold(${q})) > 0
          )
          OR EXISTS (
            SELECT 1 FROM json_each(${books.collections})
            WHERE instr(nivra_fold(value), nivra_fold(${q})) > 0
          )
        )`
      : undefined,
  );
  return db().transaction((tx) => {
    const items = tx
      .select(summaryFields)
      .from(books)
      .leftJoin(bookProgress, eq(bookProgress.bookId, books.id))
      .where(where)
      .orderBy(desc(books.updatedAt), books.id)
      .limit(limit)
      .offset(offset)
      .all();
    const total = tx.select({ count: count() }).from(books).where(where).get()!
      .count;
    const next = offset + items.length;
    return { items, total, nextOffset: next < total ? next : null };
  });
}

const bookMime: Record<BookFormat, string> = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
  md: "text/markdown",
  txt: "text/plain",
  html: "text/html",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  cbz: "application/vnd.comicbook+zip",
};

function filenameFormat(filename: string): BookFormat {
  const extension = filename.split(".").pop()?.toLowerCase();
  const canonical =
    extension === "markdown" ? "md" : extension === "htm" ? "html" : extension;
  const format = filename.includes(".")
    ? bookFormats.find((candidate) => candidate === canonical)
    : undefined;
  if (!format)
    throw new HttpError(
      415,
      "Choose a PDF, EPUB, Markdown, text, HTML, DOCX, or CBZ file.",
    );
  return format;
}

function validBookArchive(bytes: Buffer, format: "epub" | "docx" | "cbz") {
  try {
    const archive = new BookArchive(bytes);
    if (format === "epub") {
      const mimetype = Buffer.from("application/epub+zip");
      return (
        archive.has("META-INF/container.xml") &&
        archive.read("mimetype", mimetype.length).equals(mimetype)
      );
    }
    if (format === "docx")
      return (
        archive.has("[Content_Types].xml") && archive.has("word/document.xml")
      );
    return archive
      .files()
      .some(
        (name) =>
          !name.startsWith("__MACOSX/") &&
          /\.(?:jpe?g|png|gif|webp)$/i.test(name),
      );
  } catch {
    return false;
  }
}

function validBookBytes(bytes: Buffer, format: BookFormat) {
  if (format === "pdf")
    return isPdf(bytes) && bytes.subarray(-4096).includes("%%EOF");
  if (format === "epub" || format === "docx" || format === "cbz")
    return validBookArchive(bytes, format);
  if (bytes.includes(0)) return false;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const chunkSize = 1024 * 1024;
    for (let offset = 0; offset < bytes.length; offset += chunkSize)
      decoder.decode(bytes.subarray(offset, offset + chunkSize), {
        stream: true,
      });
    decoder.decode();
    return true;
  } catch {
    return false;
  }
}

async function removeOriginal(key: string) {
  await storage.delete(key).catch(() => {
    console.error(
      "Could not remove an unreferenced book original from storage.",
    );
  });
}

export async function createBook(
  owner: string,
  file: {
    filename: string;
    bytes: Buffer;
    title?: string;
    author?: string;
    readerMetadata?: ReaderBookMetadata;
  },
): Promise<{ book: BookSummary; created: boolean }> {
  const { filename: uploadName, bytes, ...metadata } = file;
  if (!bytes.length) throw new HttpError(400, "This file is empty.");
  if (bytes.length > uploadLimit())
    throw new HttpError(413, "This file exceeds your attachment limit.");
  const format = filenameFormat(uploadName);
  if (!validBookBytes(bytes, format))
    throw new HttpError(415, "The file contents do not match its book format.");
  const { title, author, readerMetadata } = createBookMetadata.parse(metadata);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const existing = bookWithHash(owner, sha256);
  if (existing) return { book: existing, created: false };
  const filename = uploadName.replace(/[\\/\0\r\n]/g, "_");
  const extension = filename.slice(filename.lastIndexOf("."));
  const base = filename
    .slice(0, -extension.length)
    .slice(0, 200 - extension.length);
  return storageOperation(async () => {
    const storageKey = randomUUID();
    const id = randomUUID();
    const now = Date.now();
    let saved: { book: BookSummary; created: boolean };
    await storage.write(storageKey, bytes);
    try {
      saved = db().transaction(
        (tx) => {
          const inserted = tx
            .insert(books)
            .values({
              ownerId: owner,
              id,
              storageKey,
              filename: `${base}${extension}`,
              title: title ?? (base.trim() || filename),
              author,
              format,
              sha256,
              readerMetadata,
              sizeBytes: bytes.length,
              createdAt: readerMetadata?.createdAt ?? now,
              updatedAt: readerMetadata?.updatedAt ?? now,
            })
            .onConflictDoNothing({ target: [books.ownerId, books.sha256] })
            .returning({ id: books.id })
            .get();
          const book = bookWithHash(owner, sha256);
          if (!book) throw new Error("Could not read the saved book.");
          if (inserted) completionEvent(owner, "content", id, "books");
          return { book, created: Boolean(inserted) };
        },
        { behavior: "immediate" },
      );
    } catch (error) {
      await removeOriginal(storageKey);
      throw error;
    }
    if (!saved.created) await removeOriginal(storageKey);
    return saved;
  });
}

function multipartBook(input: unknown) {
  if (!(input instanceof FormData))
    throw new HttpError(400, "Upload a book as multipart form data.");
  const file = input.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "Choose a book file.");
  if (file.size > uploadLimit())
    throw new HttpError(413, "This file exceeds your attachment limit.");
  const readerMetadata = input.get("readerMetadata");
  if (
    readerMetadata !== null &&
    (typeof readerMetadata !== "string" || readerMetadata.length > 16_384)
  )
    throw new HttpError(400, "Invalid Reader migration metadata.");
  return {
    file,
    ...createBookMetadata.parse({
      title: input.get("title") ?? undefined,
      author: input.get("author") ?? undefined,
      readerMetadata: readerMetadata ? JSON.parse(readerMetadata) : undefined,
    }),
  };
}

function uniqueLabels(labels: string[] | undefined) {
  if (!labels) return undefined;
  const seen = new Set<string>();
  return labels.filter((label) => {
    const key = label.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function updateBook(owner: string, id: string, input: unknown): BookSummary {
  const { revision, ...values } = updateBookInput.parse(input);
  return db().transaction(
    (tx) => {
      const target = ownerBook(owner, id);
      const current = tx
        .select({ revision: books.revision })
        .from(books)
        .where(target)
        .get();
      if (!current) throw bookNotFound();
      if (current.revision !== revision) throw revisionConflict();
      tx.update(books)
        .set({
          ...values,
          tags: uniqueLabels(values.tags),
          collections: uniqueLabels(values.collections),
          revision: revision + 1,
          updatedAt: Date.now(),
        })
        .where(target)
        .run();
      completionEvent(owner, "content", id, "books");
      return getOriginal(owner, id).book;
    },
    { behavior: "immediate" },
  );
}

async function deleteBook(owner: string, id: string, input: unknown) {
  const { revision } = revisionInput.parse(input);
  return storageOperation(async () => {
    const key = db().transaction(
      (tx) => {
        const target = ownerBook(owner, id);
        const current = tx
          .select({ revision: books.revision, storageKey: books.storageKey })
          .from(books)
          .where(target)
          .get();
        if (!current) throw bookNotFound();
        if (current.revision !== revision) throw revisionConflict();
        tx.delete(books).where(target).run();
        completionEvent(owner, "content", id, "books");
        return current.storageKey;
      },
      { behavior: "immediate" },
    );
    await removeOriginal(key);
    return { ok: true };
  });
}

function putProgress(owner: string, id: string, input: unknown) {
  const progress = bookProgressInput.parse(input);
  return db().transaction(
    (tx) => {
      getOriginal(owner, id);
      const values = { ...progress, updatedAt: Date.now() };
      tx.insert(bookProgress)
        .values({ bookId: id, ...values })
        .onConflictDoUpdate({ target: bookProgress.bookId, set: values })
        .run();
      return progress;
    },
    { behavior: "immediate" },
  );
}

function listAnnotations(owner: string, id: string) {
  return db().transaction((tx) => {
    getOriginal(owner, id);
    return {
      items: tx
        .select(annotationFields)
        .from(bookAnnotations)
        .where(eq(bookAnnotations.bookId, id))
        .orderBy(bookAnnotations.createdAt, bookAnnotations.id)
        .all(),
    };
  });
}

function createAnnotation(owner: string, id: string, input: unknown) {
  const values = bookAnnotationInput.parse(input);
  const annotation = {
    ...values,
    id: randomUUID(),
    createdAt: values.readerMetadata?.createdAt ?? Date.now(),
    readerMetadata: values.readerMetadata ?? null,
  };
  return db().transaction(
    (tx) => {
      getOriginal(owner, id);
      tx.insert(bookAnnotations)
        .values({ ...annotation, bookId: id })
        .run();
      return annotation;
    },
    { behavior: "immediate" },
  );
}

function deleteAnnotation(owner: string, id: string, annotationId: string) {
  return db().transaction(
    (tx) => {
      getOriginal(owner, id);
      const deleted = tx
        .delete(bookAnnotations)
        .where(annotationForBook(id, annotationId))
        .run();
      if (!deleted.changes)
        throw new HttpError(404, "This annotation was not found.");
      return { ok: true };
    },
    { behavior: "immediate" },
  );
}

export async function readBookOriginal(
  owner: string,
  id: string,
): Promise<{ book: BookSummary; bytes: Buffer }> {
  const { book, storageKey } = getOriginal(owner, id);
  const unpin = pinStoredFiles([storageKey]);
  try {
    return { book, bytes: await storage.read(storageKey) };
  } finally {
    await unpin().catch(() => {
      console.error("Deferred book cleanup failed; retained data needs retry.");
    });
  }
}

export async function bookFile(owner: string, id: string, request: Request) {
  const { book, storageKey } = getOriginal(owner, id);
  const file = await storedFileResponse(request, storageKey, {
    mime: bookMime[book.format],
    name: book.filename,
  });
  const download = new URL(request.url).searchParams.get("download") === "1";
  const inline = !download && (book.format === "txt" || book.format === "md");
  const escapedName = encodeURIComponent(book.filename.toWellFormed()).replace(
    /['()*]/g,
    (symbol) => `%${symbol.charCodeAt(0).toString(16)}`,
  );
  file.headers.set(
    "Content-Disposition",
    `${inline ? "inline" : "attachment"}; filename="${safeName(book.filename)}"; filename*=UTF-8''${escapedName}`,
  );
  if (inline) file.headers.set("Content-Type", "text/plain; charset=utf-8");
  return file;
}

export async function executeBooks(
  command: ContentCommand,
): Promise<ContentResult> {
  const { ownerId, input, method, path, query, transport } = command;
  const [, rawId, action, annotationId] = path;
  if (path.length === 1) {
    if (method === "GET")
      return { data: listBooks(ownerId, query), status: 200 };
    if (method === "POST") {
      const { file, ...metadata } = multipartBook(input);
      const { book, created } = await createBook(ownerId, {
        ...metadata,
        filename: file.name,
        bytes: Buffer.from(await file.arrayBuffer()),
      });
      return { data: book, status: created ? 201 : 200 };
    }
  }
  if (rawId && path.length <= 4) {
    const id = idSchema.parse(rawId);
    if (!action) {
      if (method === "GET") return { data: getBook(ownerId, id), status: 200 };
      if (method === "PATCH")
        return { data: updateBook(ownerId, id, input), status: 200 };
      if (method === "DELETE")
        return { data: await deleteBook(ownerId, id, input), status: 200 };
    }
    if (!annotationId && action === "file" && method === "GET" && transport)
      return { response: await bookFile(ownerId, id, transport) };
    if (!annotationId && action === "progress" && method === "PUT")
      return { data: putProgress(ownerId, id, input), status: 200 };
    if (action === "annotations") {
      if (!annotationId && method === "GET")
        return { data: listAnnotations(ownerId, id), status: 200 };
      if (!annotationId && method === "POST")
        return { data: createAnnotation(ownerId, id, input), status: 201 };
      if (annotationId && method === "DELETE")
        return {
          data: deleteAnnotation(ownerId, id, idSchema.parse(annotationId)),
          status: 200,
        };
    }
  }
  throw new HttpError(404, "This book operation was not found.");
}
