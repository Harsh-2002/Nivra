"use client";

import { api } from "@/lib/client";
import { maxPageBytes, type PageSummary } from "@/lib/pages";

const htmlExtension = /\.(?:html?|xhtml)$/i;

export function isPageFile(file: File): boolean {
  return (
    htmlExtension.test(file.name) ||
    /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(file.type)
  );
}

export async function uploadPageFile(file: File): Promise<PageSummary> {
  if (!isPageFile(file)) throw new Error("Choose an HTML file.");
  if (file.size > maxPageBytes)
    throw new Error("Page files must be 1 MiB or smaller.");

  const bytes = await file.arrayBuffer();
  let html: string;
  try {
    html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Save this HTML file as UTF-8 and try again.");
  }
  if (!/\S/.test(html)) throw new Error("This HTML file is empty.");

  const title =
    file.name.replace(htmlExtension, "").trim().slice(0, 200) ||
    "Untitled page";
  return api<PageSummary>("pages", {
    method: "POST",
    body: JSON.stringify({ title, html }),
  });
}
