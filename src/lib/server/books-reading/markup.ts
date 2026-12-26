import { parse, type DefaultTreeAdapterMap } from "parse5";
import { imageInfo } from "../extract";

type Node = DefaultTreeAdapterMap["childNode"];
type Element = DefaultTreeAdapterMap["element"];
const htmlNamespace = "http://www.w3.org/1999/xhtml";
const allowed = new Set(
  "a abbr article aside b blockquote br caption cite code dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li main mark ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td th thead tfoot time tr u ul var wbr".split(
    " ",
  ),
);
const hidden = new Set(
  "audio button canvas embed form head iframe input link math meta noscript object option script select style svg template textarea title video".split(
    " ",
  ),
);
const voidTags = new Set(["br", "hr", "img", "wbr"]);
const textBlocks = new Set(
  "article aside blockquote br caption dd div dl dt figcaption figure h1 h2 h3 h4 h5 h6 hr li main ol p pre section summary table td th tr ul".split(
    " ",
  ),
);
const escaped: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeMarkup(value: string) {
  return value.replace(/[&<>"']/g, (character) => escaped[character]);
}

const attribute = (name: string, value: string) =>
  ` ${name}="${escapeMarkup(value)}"`;
const anchorId = (value: string) =>
  `nivra-book-anchor-${Buffer.from(value).toString("base64url")}`;
const getAttribute = (element: Element, name: string) =>
  element.attrs.find((attr) => attr.name === name && !attr.namespace)?.value;

export function safeBookImage(bytes: Uint8Array) {
  const image = imageInfo(bytes);
  if (
    !image ||
    image.width < 1 ||
    image.height < 1 ||
    image.width * image.height > 36_000_000
  ) {
    return null;
  }
  return image;
}

function inlineImage(value: string) {
  if (value.length > 384 * 1024) return null;
  const match =
    /^data:image\/(jpeg|png|gif|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(value);
  if (!match) return null;
  const image = safeBookImage(Buffer.from(match[2], "base64"));
  return image && image.mime === `image/${match[1].toLowerCase()}`
    ? value
    : null;
}

type MarkupOptions = {
  link?: (reference: string) => { index: number; anchor: string } | null;
  image?: (reference: string) => string | null;
};

export function sanitizeBookMarkup(
  source: string,
  options: MarkupOptions = {},
) {
  const output: string[] = [];
  const anchors = new Set<string>();

  function visit(node: Node, depth: number) {
    if (depth > 120) return;
    if (node.nodeName === "#text" && "value" in node) {
      output.push(escapeMarkup(node.value));
      return;
    }
    if (
      !("tagName" in node) ||
      node.namespaceURI !== htmlNamespace ||
      hidden.has(node.tagName)
    )
      return;

    const { tagName } = node;
    if (!allowed.has(tagName)) {
      for (const child of node.childNodes) visit(child, depth + 1);
      return;
    }

    let attrs = "";
    const id =
      getAttribute(node, "id") ||
      (tagName === "a" ? getAttribute(node, "name") : null);
    if (id && id.length <= 512 && !anchors.has(id)) {
      attrs += attribute("id", anchorId(id));
      anchors.add(id);
    }
    const dir = getAttribute(node, "dir");
    const lang = getAttribute(node, "lang");
    if (dir && /^(ltr|rtl|auto)$/i.test(dir)) attrs += attribute("dir", dir);
    if (lang && /^[a-z0-9-]{1,64}$/i.test(lang))
      attrs += attribute("lang", lang);

    if (tagName === "a") {
      const href = getAttribute(node, "href")?.trim();
      const target =
        href && (options.link ? options.link(href) : localAnchor(href));
      if (target && target.anchor.length <= 512) {
        attrs += attribute(
          "href",
          target.anchor ? `#${anchorId(target.anchor)}` : "#",
        );
        attrs += attribute("data-book-section", String(target.index));
      }
    }

    if (tagName === "img") {
      const src = getAttribute(node, "src")?.trim();
      const alt = getAttribute(node, "alt") ?? "";
      const url = src && (options.image?.(src) ?? inlineImage(src));
      if (!url) {
        if (alt) output.push(escapeMarkup(alt));
        return;
      }
      attrs += attribute("src", url) + attribute("alt", alt);
      attrs += ' decoding="async" referrerpolicy="no-referrer"';
      for (const name of ["width", "height"]) {
        const dimension = getAttribute(node, name);
        if (dimension && /^[1-9]\d{0,3}$/.test(dimension))
          attrs += attribute(name, dimension);
      }
    }

    if (tagName === "th" || tagName === "td") {
      for (const name of ["colspan", "rowspan"]) {
        const value = getAttribute(node, name);
        if (value && /^[1-9]\d?$/.test(value)) attrs += attribute(name, value);
      }
    }

    output.push(`<${tagName}${attrs}>`);
    if (voidTags.has(tagName)) return;
    for (const child of node.childNodes) visit(child, depth + 1);
    output.push(`</${tagName}>`);
  }

  for (const child of parse(source).childNodes) visit(child, 0);
  return output.join("");
}

function localAnchor(href: string) {
  if (!href.startsWith("#")) return null;
  try {
    return { index: 0, anchor: decodeURIComponent(href.slice(1)) };
  } catch {
    return null;
  }
}

export function readingText(html: string): string {
  const parts: string[] = [];
  function visit(node: Node, depth: number) {
    if (depth > 120) return;
    if (node.nodeName === "#text" && "value" in node) parts.push(node.value);
    if (!("tagName" in node) || hidden.has(node.tagName)) return;
    for (const child of node.childNodes) visit(child, depth + 1);
    if (textBlocks.has(node.tagName)) parts.push("\n");
  }
  for (const node of parse(html).childNodes) visit(node, 0);
  return parts
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
