import { randomUUID } from "node:crypto";
import { and, count, desc, eq, sql } from "drizzle-orm";
import {
  createPageInput,
  pagePath,
  pagesQuery,
  pageSourceQuery,
  updatePageInput,
} from "@/lib/pages";
import { idSchema, revisionInput } from "./api-schemas";
import type { ContentCommand, ContentResult } from "./content-service";
import { db } from "./db";
import { HttpError } from "./http";
import { installationExists } from "./installation";
import { completionEvent } from "./jobs";
import { pagePublications, pages } from "./schema";

const fields = {
  id: pages.id,
  title: pages.title,
  revision: pages.revision,
  createdAt: pages.createdAt,
  updatedAt: pages.updatedAt,
};

type PageFields = Pick<typeof pages.$inferSelect, keyof typeof fields>;

function withUrl(
  { id, title, revision, createdAt, updatedAt }: PageFields,
  origin: string,
) {
  return {
    id,
    title,
    revision,
    createdAt,
    updatedAt,
    url: new URL(pagePath(id), origin).href,
  };
}

const escapes: Record<string, string> = {
  "&": "&amp;",
  '"': "&quot;",
  "<": "&lt;",
  ">": "&gt;",
};

const publicPageToken = /^page-[0-9a-f-]{36}$/;
const publicPath = (token: string) => `/share/${token}`;
const safeMarkup = (text: string) =>
  text.replace(/[&"<>]/g, (character) => escapes[character]);

export function isPagePublication(token: string) {
  return publicPageToken.test(token);
}

export function publicPage(token: string) {
  if (!isPagePublication(token) || !installationExists()) return undefined;
  return db()
    .select({ title: pagePublications.title, html: pagePublications.html })
    .from(pagePublications)
    .where(eq(pagePublications.token, token))
    .get();
}

export function publicPageResponse(token: string, title: string) {
  const safeTitle = safeMarkup(title);
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>
  <style>
    html { color-scheme: light dark; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      flex-direction: column;
      font: 16px system-ui;
      background: Canvas;
      color: CanvasText;
    }
    header {
      padding: 12px clamp(16px, 4vw, 36px);
      border-bottom: 1px solid color-mix(in srgb, CanvasText 18%, transparent);
    }
    h1 { font-size: 1rem; margin: 0; overflow-wrap: anywhere; }
    main { display: flex; flex: 1; min-height: 70vh; }
    iframe { width: 100%; border: 0; min-height: 70vh; }
  </style>
</head>
<body>
  <header><h1>${safeTitle}</h1></header>
  <main>
    <iframe title="${safeTitle}" src="${publicPath(token)}/frame"
      sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
  </main>
</body>
</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );
}

export function assertPageFrameRequest(request: Request | undefined) {
  if (
    request?.headers.get("sec-fetch-dest") !== "iframe" ||
    request.headers.get("sec-fetch-site") !== "same-origin"
  )
    throw new HttpError(404, "This page opens inside Nivra.");
}

export function frameResponse(request: Request | undefined, html: string) {
  assertPageFrameRequest(request);
  const document = safeMarkup(html);
  // The trusted wrapper's frame policy also applies to navigation in its srcdoc child.
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Page preview</title>
  <style>
    html, body { margin: 0; height: 100%; color-scheme: light dark; }
    iframe { display: block; width: 100%; height: 100%; border: 0; }
  </style>
</head>
<body>
  <iframe title="Page content" sandbox="allow-scripts" referrerpolicy="no-referrer"
    srcdoc="${document}"></iframe>
</body>
</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        // Firefox checks CORP against the sandbox's opaque origin. Fetch
        // Metadata and frame-ancestors still restrict who can embed this.
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Security-Policy": [
          "sandbox allow-scripts",
          "default-src 'none'",
          "script-src 'unsafe-inline'",
          "style-src 'unsafe-inline'",
          "img-src data: blob:",
          "font-src data:",
          "media-src data: blob:",
          "connect-src 'none'",
          "frame-src 'none'",
          "object-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'self'",
        ].join("; "),
        "Permissions-Policy":
          "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(), clipboard-write=()",
      },
    },
  );
}

export function createPrivatePage(
  ownerId: string,
  origin: string,
  input: unknown,
) {
  const values = createPageInput.parse(input);
  const now = Date.now();
  return db().transaction(
    (tx) => {
      if (
        values.readerMetadata &&
        tx
          .select({ id: pages.id })
          .from(pages)
          .where(
            and(
              eq(pages.ownerId, ownerId),
              sql`${pages.readerMetadata} IS NOT NULL`,
              sql`json_extract(${pages.readerMetadata}, '$.sourceId') = ${values.readerMetadata.sourceId}`,
            ),
          )
          .get()
      )
        throw new HttpError(409, "This Reader Page has already been imported.");

      const page = tx
        .insert(pages)
        .values({
          ...values,
          id: randomUUID(),
          ownerId,
          createdAt: values.readerMetadata?.createdAt ?? now,
          updatedAt: values.readerMetadata?.updatedAt ?? now,
        })
        .returning(fields)
        .get();
      completionEvent(ownerId, "content", page.id, "pages");
      return withUrl(page, origin);
    },
    { behavior: "immediate" },
  );
}

export function executePages(command: ContentCommand): ContentResult {
  const { input, method, origin, ownerId, path, query, transport } = command;
  const [, rawId, action] = path;
  const owner = eq(pages.ownerId, ownerId);
  const database = db();
  if (!rawId && method === "GET") {
    const { q, limit, offset, readerSourceId } = pagesQuery.parse(
      Object.fromEntries(query ?? []),
    );
    const where = and(
      owner,
      q.trim()
        ? sql`instr(lower(${pages.title}), lower(${q.trim()})) > 0`
        : undefined,
      readerSourceId
        ? and(
            sql`${pages.readerMetadata} IS NOT NULL`,
            sql`json_extract(${pages.readerMetadata}, '$.sourceId') = ${readerSourceId}`,
          )
        : undefined,
    );
    const items = database
      .select(fields)
      .from(pages)
      .where(where)
      .orderBy(desc(pages.updatedAt), pages.id)
      .limit(limit)
      .offset(offset)
      .all();
    const { total } = database
      .select({ total: count() })
      .from(pages)
      .where(where)
      .get()!;
    const next = offset + items.length;
    return {
      status: 200,
      data: {
        items: items.map((page) => withUrl(page, origin)),
        total,
        nextOffset: next < total ? next : null,
      },
    };
  }
  if (!rawId && method === "POST")
    return { status: 201, data: createPrivatePage(ownerId, origin, input) };
  const id = idSchema.parse(rawId);
  const target = and(owner, eq(pages.id, id));
  const publicationTarget = eq(pagePublications.pageId, id);
  const publication = () => {
    const published = database
      .select({
        token: pagePublications.token,
        revision: pagePublications.revision,
        publishedAt: pagePublications.publishedAt,
      })
      .from(pagePublications)
      .where(publicationTarget)
      .get();
    return published
      ? {
          url: new URL(publicPath(published.token), origin).href,
          revision: published.revision,
          publishedAt: published.publishedAt,
        }
      : null;
  };
  if (method === "GET") {
    const { source } = pageSourceQuery.parse(Object.fromEntries(query ?? []));
    const detail = { ...fields, readerMetadata: pages.readerMetadata };
    const page = database
      .select(
        action === "frame" || source ? { ...detail, html: pages.html } : detail,
      )
      .from(pages)
      .where(target)
      .get();
    if (!page) throw new HttpError(404, "This page was not found.");
    if (action === "frame" && "html" in page && typeof page.html === "string")
      return { response: frameResponse(transport, page.html) };
    return {
      status: 200,
      data: {
        ...withUrl(page, origin),
        ...(source && "html" in page ? { html: page.html } : {}),
        readerMetadata: page.readerMetadata,
        publication: publication(),
      },
    };
  }
  const changes = method === "PATCH" ? updatePageInput.parse(input) : undefined;
  const { revision } = changes ?? revisionInput.parse(input);
  const current = and(target, eq(pages.revision, revision));
  if (action === "publication") {
    return database.transaction(() => {
      const saved = database.select().from(pages).where(target).get();
      if (!saved) throw new HttpError(404, "This page was not found.");
      if (saved.revision !== revision)
        throw new HttpError(
          409,
          "This page changed. Reload it before publishing.",
        );
      if (method === "DELETE") {
        database.delete(pagePublications).where(publicationTarget).run();
      } else {
        const snapshot = {
          title: saved.title,
          html: saved.html,
          revision: saved.revision,
          publishedAt: Date.now(),
        };
        database
          .insert(pagePublications)
          .values({ pageId: id, token: `page-${randomUUID()}`, ...snapshot })
          .onConflictDoUpdate({
            target: pagePublications.pageId,
            set: snapshot,
          })
          .run();
      }
      completionEvent(ownerId, "content", id, "pages");
      return {
        status: 200,
        data: { ...withUrl(saved, origin), publication: publication() },
      };
    });
  }
  return database.transaction(() => {
    if (changes) {
      const { title, html } = changes;
      const page = database
        .update(pages)
        .set({ title, html, updatedAt: Date.now(), revision: revision + 1 })
        .where(current)
        .returning(fields)
        .get();
      if (page) {
        completionEvent(ownerId, "content", id, "pages");
        return { status: 200, data: withUrl(page, origin) };
      }
    } else if (
      method === "DELETE" &&
      database.delete(pages).where(current).run().changes
    ) {
      completionEvent(ownerId, "content", id, "pages");
      return { status: 200, data: { ok: true } };
    }
    if (!database.select({ id: pages.id }).from(pages).where(target).get())
      throw new HttpError(404, "This page was not found.");
    throw new HttpError(
      409,
      "This page changed. Reload it before saving again.",
    );
  });
}
