import type {
  BookReadingManifest,
  BookReadingSection,
} from "@/lib/book-reading";
import { readBookOriginal } from "./books";
import { HttpError } from "./http";
import { BookArchive, UnreadableBook } from "./books-reading/archive";
import {
  documentMarkup,
  openDocx,
  openEpub,
  plainBookMarkup,
  rasterExtension,
} from "./books-reading/documents";
import { readingText, safeBookImage } from "./books-reading/markup";

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy":
    "default-src 'none'; frame-ancestors 'none'; sandbox",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const maxPdfPixels = 16_000_000;
const maxPassageText = 200_000;
const maxEpubPassageBytes = 24 * 1024 * 1024;
const rasterSort = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});
let activeRenders = 0;

const json = <T>(data: T, status = 200) =>
  Response.json(data, { status, headers: privateHeaders });
const missing = () =>
  json({ error: "This part of the book could not be found." }, 404);

function image(bytes: Uint8Array, type: string) {
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...privateHeaders,
      "Content-Type": type,
      "Content-Length": String(bytes.byteLength),
    },
  });
}

function archiveImage(archive: BookArchive, name: string) {
  const bytes = archive.read(name);
  const info = safeBookImage(bytes);
  return info
    ? image(bytes, info.mime)
    : json({ error: "This image cannot be displayed." }, 422);
}

function numberParam(value: string | null) {
  if (value === null || !/^\d{1,8}$/.test(value)) return null;
  return Number(value);
}

async function openPdf(bytes: Buffer) {
  const pdf = await import("unpdf");
  await pdf.createIsomorphicCanvasFactory(() => import("@napi-rs/canvas"));
  const document = await pdf.getDocumentProxy(new Uint8Array(bytes), {
    enableXfa: false,
    useWorkerFetch: false,
    maxImageSize: maxPdfPixels,
  });
  return { document, render: pdf.renderPageAsImage };
}

async function pdfContent(bytes: Buffer, query: URLSearchParams) {
  const { document, render } = await openPdf(bytes);
  try {
    if (!query.has("page"))
      return json<BookReadingManifest>({
        kind: "pages",
        pageCount: document.numPages,
      });
    const pageNumber = numberParam(query.get("page"));
    if (pageNumber === null || pageNumber < 1 || pageNumber > document.numPages)
      return missing();
    const page = await document.getPage(pageNumber);
    if (query.get("text") === "1") {
      const { items } = await page.getTextContent();
      const text = items
        .map((item) =>
          "str" in item ? `${item.str}${item.hasEOL ? "\n" : " "}` : "",
        )
        .join("");
      return json<BookReadingSection>({ html: plainBookMarkup(text) });
    }
    const viewport = page.getViewport({ scale: 1 });
    const dimension = Math.max(viewport.width, viewport.height);
    if (!Number.isFinite(dimension) || dimension <= 0)
      throw new UnreadableBook("This PDF page has invalid dimensions.");
    const bytes = await render(document, pageNumber, {
      scale: Math.min(3, 1_800 / dimension),
      canvasImport: () => import("@napi-rs/canvas"),
    });
    return image(new Uint8Array(bytes), "image/png");
  } finally {
    await document.loadingTask.destroy();
  }
}

function bookError(error: unknown) {
  if (error instanceof UnreadableBook) return new HttpError(422, error.message);
  if (error instanceof Error && error.name === "PasswordException") {
    return new HttpError(422, "This PDF requires a password to open.");
  }
  return new HttpError(
    422,
    "This book is damaged or uses an unsupported format.",
  );
}

export async function bookReadingContent(
  ownerId: string,
  id: string,
  request: Request,
): Promise<Response> {
  if (activeRenders >= 3)
    return json({ error: "The reader is busy. Try again in a moment." }, 429);
  activeRenders++;
  try {
    const { book, bytes } = await readBookOriginal(ownerId, id);
    const query = new URL(request.url).searchParams;
    const asset = query.get("asset");
    const section = numberParam(query.get("section"));
    const page = numberParam(query.get("page"));
    try {
      if (book.format === "pdf") return await pdfContent(bytes, query);

      if (
        book.format === "epub" ||
        book.format === "docx" ||
        book.format === "cbz"
      ) {
        const archive = new BookArchive(bytes);
        if (book.format === "cbz") {
          const pages = archive
            .files()
            .filter(
              (name) =>
                rasterExtension.test(name) &&
                !name.startsWith("__MACOSX/") &&
                !name.split("/").some((part) => part.startsWith(".")),
            )
            .sort(
              (left, right) =>
                rasterSort.compare(left, right) || (left < right ? -1 : 1),
            );
          if (!pages.length)
            throw new UnreadableBook(
              "This comic has no supported image pages.",
            );
          if (!query.has("page"))
            return json<BookReadingManifest>({
              kind: "pages",
              pageCount: pages.length,
            });
          return page && pages[page - 1]
            ? archiveImage(archive, pages[page - 1])
            : missing();
        }
        if (book.format === "epub") {
          const epub = openEpub(archive);
          if (asset !== null)
            return epub.images.has(asset)
              ? archiveImage(archive, asset)
              : missing();
          if (!query.has("section"))
            return json<BookReadingManifest>({
              kind: "flow",
              sections: epub.sections,
            });
          const html = section !== null ? epub.section(section, id) : null;
          return html !== null ? json<BookReadingSection>({ html }) : missing();
        }
        const docx = openDocx(archive);
        if (asset !== null)
          return docx.images.has(asset)
            ? archiveImage(archive, asset)
            : missing();
        if (!query.has("section"))
          return json<BookReadingManifest>({
            kind: "flow",
            sections: [book.title],
          });
        return section === 0
          ? json<BookReadingSection>({ html: docx.markup(id) })
          : missing();
      }
      if (asset !== null || query.has("page")) return missing();
      if (!query.has("section"))
        return json<BookReadingManifest>({
          kind: "flow",
          sections: [book.title],
        });
      return section === 0
        ? json<BookReadingSection>({
            html: await documentMarkup(book.format, bytes),
          })
        : missing();
    } catch (error) {
      const { status, message } = bookError(error);
      return json({ error: message }, status);
    }
  } finally {
    activeRenders--;
  }
}

export async function readBookPassage(
  ownerId: string,
  id: string,
  offset: number,
  limit: number,
): Promise<{ text: string; totalChars: number; nextOffset: number | null }> {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 24_000
  ) {
    throw new HttpError(400, "Choose a valid text offset and length.");
  }
  if (activeRenders >= 3)
    throw new HttpError(429, "The reader is busy. Try again in a moment.");
  activeRenders++;
  try {
    const { book, bytes } = await readBookOriginal(ownerId, id);
    let text = "";
    try {
      if (book.format === "pdf") {
        if (bytes.length > 40 * 1024 * 1024)
          throw new UnreadableBook("This PDF is too large to extract text.");
        const { document } = await openPdf(bytes);
        try {
          if (document.numPages > 400)
            throw new UnreadableBook(
              "This PDF has too many pages to extract text.",
            );
          for (
            let number = 1;
            number <= document.numPages && text.length < maxPassageText;
            number++
          ) {
            const page = await document.getPage(number);
            const { items } = await page.getTextContent();
            for (const item of items) {
              if ("str" in item)
                text += `${item.str}${item.hasEOL ? "\n" : " "}`;
              if (text.length >= maxPassageText) break;
            }
            text += "\n\n";
            page.cleanup();
          }
        } finally {
          await document.loadingTask.destroy();
        }
      } else if (book.format === "epub") {
        const epub = openEpub(new BookArchive(bytes));
        let remaining = maxEpubPassageBytes;
        for (
          let index = 0;
          index < epub.sections.length && text.length < maxPassageText;
          index++
        ) {
          remaining -= epub.sectionBytes(index);
          if (remaining < 0) break;
          text += `${readingText(epub.section(index, id) ?? "")}\n\n`;
        }
      } else if (book.format === "docx") {
        text = readingText(openDocx(new BookArchive(bytes)).markup(id));
      } else if (book.format !== "cbz") {
        text = readingText(await documentMarkup(book.format, bytes));
      }
    } catch (error) {
      throw bookError(error);
    }
    text = text.trim().slice(0, maxPassageText);
    if (!text) throw new HttpError(422, "This book has no readable text.");
    const end = Math.min(text.length, offset + limit);
    return {
      text: text.slice(offset, end),
      totalChars: text.length,
      nextOffset: end < text.length ? end : null,
    };
  } finally {
    activeRenders--;
  }
}
