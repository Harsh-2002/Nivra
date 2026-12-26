import { JSDOM } from "jsdom";
import { bookContentPath } from "@/lib/book-reading";
import { BookArchive, resolveBookPath, UnreadableBook } from "./archive";
import { escapeMarkup, sanitizeBookMarkup } from "./markup";

export const maxMarkupBytes = 5 * 1024 * 1024;
export const rasterExtension = /\.(?:jpe?g|png|gif|webp)$/i;

export function decodeBookText(bytes: Buffer) {
  if (bytes.length > maxMarkupBytes)
    throw new UnreadableBook("This document is too large to reflow.");
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder("utf-16be", { fatal: true }).decode(bytes);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export const plainBookMarkup = (text: string) =>
  text.trim()
    ? `<pre class="book-reader-plain">${escapeMarkup(text)}</pre>`
    : "";

export async function documentMarkup(
  format: "html" | "md" | "txt",
  bytes: Buffer,
) {
  const text = decodeBookText(bytes);
  if (format === "txt") return plainBookMarkup(text);
  if (format === "md") {
    const { parse } = await import("marked");
    return sanitizeBookMarkup(parse(text, { async: false }));
  }
  return sanitizeBookMarkup(text);
}

function xml<T>(bytes: Buffer, read: (document: Document) => T): T {
  const source = decodeBookText(bytes);
  if (/<!DOCTYPE/i.test(source))
    throw new UnreadableBook("Document types are not supported in book XML.");
  const dom = new JSDOM(source, { contentType: "application/xml" });
  try {
    return read(dom.window.document);
  } finally {
    dom.window.close();
  }
}

function xmlPart<T>(
  archive: BookArchive,
  name: string,
  read: (document: Document) => T,
) {
  return xml(archive.read(name, maxMarkupBytes), read);
}

const children = (node: Element, name: string) =>
  Array.from(node.children).filter((element) => element.localName === name);
const child = (node: Element, name: string) => children(node, name)[0];
const attr = (node: Element | undefined, name: string) =>
  Array.from(node?.attributes ?? []).find((item) => item.localName === name)
    ?.value;
const elements = (node: Document | Element, name: string) =>
  Array.from(node.getElementsByTagNameNS("*", name));
const tableTags: Record<string, string> = { tbl: "table", tr: "tr", tc: "td" };

function assetUrl(id: string, name: string) {
  return `${bookContentPath(id)}?asset=${encodeURIComponent(name)}`;
}

export function openEpub(archive: BookArchive) {
  if (archive.has("META-INF/encryption.xml")) {
    const encryptedText = xmlPart(
      archive,
      "META-INF/encryption.xml",
      (document) =>
        elements(document, "EncryptionMethod").some(
          (item) =>
            ![
              "http://www.idpf.org/2008/embedding",
              "http://ns.adobe.com/pdf/enc#RC",
            ].includes(item.getAttribute("Algorithm") ?? ""),
        ),
    );
    if (encryptedText)
      throw new UnreadableBook("This EPUB has unsupported encryption.");
  }
  const packagePath = xmlPart(archive, "META-INF/container.xml", (document) => {
    const rootfiles = elements(document, "rootfile");
    const root =
      rootfiles.find(
        (item) =>
          item.getAttribute("media-type") === "application/oebps-package+xml",
      ) ?? rootfiles[0];
    return root?.getAttribute("full-path");
  });
  if (!packagePath || !archive.has(packagePath))
    throw new UnreadableBook("This EPUB has no package document.");
  const { spine, manifest, toc } = xmlPart(archive, packagePath, (document) => {
    const manifest = new Map<
      string,
      { path: string; type: string; properties: string[] }
    >();
    for (const item of elements(document, "item")) {
      const id = item.getAttribute("id");
      const path = resolveBookPath(
        packagePath,
        item.getAttribute("href") ?? "",
      )?.path;
      if (!id || !path || !archive.has(path)) continue;
      manifest.set(id, {
        path,
        type: item.getAttribute("media-type") ?? "",
        properties: item.getAttribute("properties")?.split(/\s+/) ?? [],
      });
    }
    const spine = elements(document, "itemref")
      .map((item) => manifest.get(item.getAttribute("idref") ?? ""))
      .filter(
        (item) =>
          item && ["application/xhtml+xml", "text/html"].includes(item.type),
      )
      .map((item) => item!.path);
    return {
      spine,
      manifest,
      toc: elements(document, "spine")[0]?.getAttribute("toc"),
    };
  });
  if (!spine.length || spine.length > 1_500) {
    throw new UnreadableBook(
      "This EPUB does not have a supported reading order.",
    );
  }

  const images = new Set(
    [...manifest.values()]
      .filter((item) => /^image\/(?:jpeg|png|gif|webp)$/.test(item.type))
      .map((item) => item.path),
  );
  const labels = new Map<string, string>();
  const nav = [...manifest.values()].find((item) =>
    item.properties.includes("nav"),
  );
  const ncx =
    (toc && manifest.get(toc)) ||
    [...manifest.values()].find(
      (item) => item.type === "application/x-dtbncx+xml",
    );
  if (nav || ncx) {
    const path = (nav || ncx)!.path;
    try {
      xmlPart(archive, path, (document) => {
        if (nav) {
          const menus = elements(document, "nav");
          const menu =
            menus.find((element) =>
              attr(element, "type")?.split(/\s+/).includes("toc"),
            ) ?? menus[0];
          for (const link of menu ? elements(menu, "a") : []) {
            addLabel(path, link.getAttribute("href"), link.textContent);
          }
        } else {
          for (const point of elements(document, "navPoint")) {
            addLabel(
              path,
              child(point, "content")?.getAttribute("src"),
              child(point, "navLabel")?.textContent,
            );
          }
        }
      });
    } catch {
      // The package spine remains usable when an optional TOC is malformed.
    }
  }

  function addLabel(
    path: string,
    href: string | null | undefined,
    text: string | null | undefined,
  ) {
    const target = href && resolveBookPath(path, href);
    const label = text?.replace(/\s+/g, " ").trim().slice(0, 180);
    if (target && label && !labels.has(target.path))
      labels.set(target.path, label);
  }

  return {
    sections: spine.map(
      (path, index) => labels.get(path) ?? `Chapter ${index + 1}`,
    ),
    images,
    sectionBytes: (index: number) => archive.size(spine[index]),
    section(index: number, id: string) {
      const path = spine[index];
      if (!path) return null;
      return sanitizeBookMarkup(
        decodeBookText(archive.read(path, maxMarkupBytes)),
        {
          link(reference) {
            const target = resolveBookPath(path, reference);
            if (!target) return null;
            const targetIndex =
              target.path === path ? index : spine.indexOf(target.path);
            return targetIndex < 0
              ? null
              : { index: targetIndex, anchor: target.anchor };
          },
          image(reference) {
            const target = resolveBookPath(path, reference);
            return target && images.has(target.path)
              ? assetUrl(id, target.path)
              : null;
          },
        },
      );
    },
  };
}

export function openDocx(archive: BookArchive) {
  if (!archive.has("word/document.xml"))
    throw new UnreadableBook("This DOCX does not have a main document.");
  const images = new Map<string, string>();
  if (archive.has("word/_rels/document.xml.rels")) {
    xmlPart(archive, "word/_rels/document.xml.rels", (document) => {
      for (const entry of elements(document, "Relationship")) {
        const id = entry.getAttribute("Id");
        if (
          !id ||
          entry.getAttribute("TargetMode") === "External" ||
          !entry.getAttribute("Type")?.endsWith("/image")
        )
          continue;
        const path = resolveBookPath(
          "word/document.xml",
          entry.getAttribute("Target") ?? "",
        )?.path;
        if (
          path &&
          path.startsWith("word/") &&
          rasterExtension.test(path) &&
          archive.has(path)
        ) {
          images.set(id, path);
        }
      }
    });
  }

  return {
    images: new Set(images.values()),
    markup(id: string) {
      return xmlPart(archive, "word/document.xml", (document) => {
        const body = elements(document, "body")[0];
        if (!body)
          throw new UnreadableBook("This DOCX has no readable document body.");
        return sanitizeBookMarkup(convert(body, 0), {
          image: (reference) =>
            images.has(reference) ? assetUrl(id, images.get(reference)!) : null,
        });
      });
    },
  };

  function convert(node: Element, depth: number): string {
    if (depth > 100) return "";
    if (
      [
        "del",
        "instrText",
        "pPr",
        "rPr",
        "tblPr",
        "tcPr",
        "trPr",
        "sdtPr",
      ].includes(node.localName)
    )
      return "";
    if (node.localName === "t") return escapeMarkup(node.textContent ?? "");
    if (node.localName === "tab") return "&#160;&#160;&#160;&#160;";
    if (node.localName === "br" || node.localName === "cr") return "<br>";
    if (node.localName === "drawing") {
      const reference = attr(elements(node, "blip")[0], "embed");
      const description = attr(elements(node, "docPr")[0], "descr") ?? "";
      return reference
        ? `<img src="${escapeMarkup(reference)}" alt="${escapeMarkup(description)}">`
        : escapeMarkup(description);
    }

    let content = Array.from(node.children, (entry) =>
      convert(entry, depth + 1),
    ).join("");
    if (node.localName === "p") {
      const style =
        attr(child(child(node, "pPr") ?? node, "pStyle"), "val") ?? "";
      const heading = /^heading\s*([1-6])$/i.exec(style)?.[1];
      const tag = heading
        ? `h${heading}`
        : /^(Title|Subtitle)$/i.test(style)
          ? "h1"
          : "p";
      return `<${tag}>${content || "<br>"}</${tag}>`;
    }
    const tableTag = tableTags[node.localName];
    if (tableTag) return `<${tableTag}>${content}</${tableTag}>`;
    if (node.localName === "r") {
      const properties = child(node, "rPr");
      for (const [property, tag] of [
        ["b", "strong"],
        ["i", "em"],
        ["strike", "s"],
        ["u", "u"],
      ]) {
        const setting = properties && child(properties, property);
        if (
          setting &&
          !/^(?:0|false|off|none)$/i.test(attr(setting, "val") ?? "")
        ) {
          content = `<${tag}>${content}</${tag}>`;
        }
      }
    }
    return content;
  }
}
