import { z } from "zod";

export const bookPassageQuery = z
  .object({
    offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
    limit: z.coerce.number().int().min(1).max(24000).default(8000),
  })
  .strict();

export const bookPassage = z.object({
  text: z.string(),
  totalChars: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(),
});
