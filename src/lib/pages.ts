import { z } from "zod";
import { readerBookMetadata } from "./books";

export const maxPageBytes = 1024 * 1024;

const title = z.string().trim().min(1).max(200);
export const pageHtml = z
  .string()
  .min(1)
  .max(maxPageBytes)
  .refine((value) => /\S/.test(value), "Enter HTML for this page.")
  .refine(
    (value) => new TextEncoder().encode(value).byteLength <= maxPageBytes,
    "Page source must be 1 MiB or smaller.",
  );

export const readerPageMetadata = readerBookMetadata.extend({
  originalFilename: z.string().min(1).max(240),
  author: z.string().max(240),
  tags: z.array(z.string().min(1).max(100)).max(100),
  collections: z.array(z.string().min(1).max(100)).max(100),
  favorite: z.boolean(),
});
export type ReaderPageMetadata = z.infer<typeof readerPageMetadata>;

const pageSourceInput = z.object({ title, html: pageHtml }).strict();
export const createPageInput = pageSourceInput.extend({
  readerMetadata: readerPageMetadata.optional(),
});
export const updatePageInput = pageSourceInput
  .partial()
  .extend({ revision: z.number().int().positive() })
  .strict()
  .refine(
    (input) => input.title !== undefined || input.html !== undefined,
    "Provide a title or HTML to update.",
  );
export const pagesQuery = z.object({
  q: z.string().max(200).default(""),
  readerSourceId: z.string().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(1000000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});
export const pageSourceQuery = z.object({ source: z.literal("1").optional() });
export const pageSummary = z.object({
  id: z.string().uuid(),
  title: z.string(),
  revision: z.number().int().positive(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  url: z.string().url(),
});
export const pagePublication = z.object({
  url: z.string().url(),
  revision: z.number().int().positive(),
  publishedAt: z.number().int(),
});
export const pageDetail = pageSummary.extend({
  html: z.string().optional(),
  readerMetadata: readerPageMetadata.nullable().optional(),
  publication: pagePublication.nullable(),
});
export const pagesResult = z.object({
  items: z.array(pageSummary),
  total: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(),
});

export type PageSummary = z.infer<typeof pageSummary>;
export type PageDetail = z.infer<typeof pageDetail>;
export type PagesResult = z.infer<typeof pagesResult>;

export function pagePath(id: string) {
  return `/pages?page=${encodeURIComponent(id)}`;
}

export const pageAuthoringGuide =
  "Create one self-contained UTF-8 HTML document with inline CSS and JavaScript, inline SVG, or embedded data assets. Use a viewport meta tag and a fluid 320px-first layout. Do not hide core diagrams on mobile: scale SVGs with viewBox or put wide diagrams and tables in a labeled, keyboard-scrollable region with a visible pan hint. Provide accessible headings, visible keyboard focus, touch-sized controls, light and dark themes, and reduced-motion support. Check 320, 390, 768, and 1440px, verify interactions, and avoid page-wide horizontal overflow. Do not include credentials or rely on external resources, network calls, persistence, or a build step. Return the private Page URL to the user.";
