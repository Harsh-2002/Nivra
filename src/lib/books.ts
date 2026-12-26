import { z } from "zod";

export const bookFormats = [
  "pdf",
  "epub",
  "md",
  "txt",
  "html",
  "docx",
  "cbz",
] as const;
export type BookFormat = (typeof bookFormats)[number];

const bookFormat = z.enum(bookFormats);
const datetime = z.number().int().nonnegative();
const location = z.string().min(1).max(16_384);
const title = z.string().trim().min(1).max(240);
const author = z.string().trim().max(240);
const labels = z.array(z.string().trim().min(1).max(100)).max(100);

export const bookProgressInput = z
  .object({ location, percent: z.number().min(0).max(100) })
  .strict();
export type BookProgress = z.infer<typeof bookProgressInput>;

export const bookSummary = z.object({
  id: z.string().uuid(),
  title: z.string(),
  author: z.string(),
  filename: z.string(),
  format: bookFormat,
  sizeBytes: z.number().int().positive(),
  revision: z.number().int().positive(),
  createdAt: datetime,
  updatedAt: datetime,
  progress: bookProgressInput.nullable(),
  tags: z.array(z.string()),
  collections: z.array(z.string()),
  favorite: z.boolean(),
});
export type BookSummary = z.infer<typeof bookSummary>;

export const booksQuery = z.object({
  q: z.string().trim().max(200).default(""),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  format: bookFormat.optional(),
  favorite: z.enum(["true", "false", "1", "0"]).optional(),
});
export const booksResult = z.object({
  items: z.array(bookSummary),
  total: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(),
});

export const readerBookMetadata = z
  .object({
    sourceId: z.string().min(1).max(200),
    language: z.string().max(100).nullable().optional(),
    createdAt: datetime.optional(),
    updatedAt: datetime.optional(),
    lastOpenedAt: datetime.nullable().optional(),
    readingStatus: z.enum(["unread", "reading", "finished"]).optional(),
  })
  .strict();
export type ReaderBookMetadata = z.infer<typeof readerBookMetadata>;

export const readerAnnotationMetadata = z
  .object({
    sourceId: z.string().min(1).max(200),
    kind: z.enum(["highlight", "note"]),
    color: z.string().max(100),
    createdAt: datetime,
    updatedAt: datetime,
  })
  .strict();
export type ReaderAnnotationMetadata = z.infer<typeof readerAnnotationMetadata>;

export const createBookMetadata = z
  .object({
    title: title.optional(),
    author: author.optional(),
    readerMetadata: readerBookMetadata.optional(),
  })
  .strict();
export const bookDetail = bookSummary.extend({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  readerMetadata: readerBookMetadata.nullable(),
});

export const updateBookInput = z
  .object({
    revision: z.number().int().positive(),
    title: title.optional(),
    author: author.optional(),
    tags: labels.optional(),
    collections: labels.optional(),
    favorite: z.boolean().optional(),
  })
  .strict()
  .refine(
    ({ title, author, tags, collections, favorite }) =>
      [title, author, tags, collections, favorite].some(
        (value) => value !== undefined,
      ),
    "Provide at least one field to change.",
  );

export const bookAnnotationInput = z
  .object({
    location,
    quote: z.string().max(10_000).default(""),
    note: z.string().max(10_000).default(""),
    readerMetadata: readerAnnotationMetadata.optional(),
  })
  .strict()
  .refine(({ quote, note }) => Boolean(quote.trim() || note.trim()), {
    message: "Provide a quote or a note.",
  });
export const bookAnnotation = z.object({
  id: z.string().uuid(),
  location,
  quote: z.string(),
  note: z.string(),
  createdAt: datetime,
  readerMetadata: readerAnnotationMetadata.nullable().optional(),
});
export type BookAnnotation = z.infer<typeof bookAnnotation>;
