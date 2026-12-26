export type BookReadingManifest =
  { kind: "flow"; sections: string[] } | { kind: "pages"; pageCount: number };

export type BookReadingSection = { html: string };

export type ReadingPosition = { index: number; fraction: number };

export const bookContentPath = (id: string) =>
  `/api/v1/books/${encodeURIComponent(id)}/content`;

export function readingLocation(
  kind: BookReadingManifest["kind"],
  position: ReadingPosition,
) {
  return kind === "pages"
    ? `page:${position.index + 1}`
    : `section:${position.index}:${position.fraction.toFixed(4)}`;
}

export function readingPosition(
  manifest: BookReadingManifest,
  progress: { location: string; percent: number },
): ReadingPosition {
  const count =
    manifest.kind === "pages" ? manifest.pageCount : manifest.sections.length;
  const estimated = Math.max(0, Math.min(1, progress.percent / 100)) * count;
  const index = Math.min(count - 1, Math.floor(estimated));
  const fallback = { index, fraction: estimated - index };
  const page = /^page:(\d+)$/.exec(progress.location);
  const section = /^section:(\d+):(\d(?:\.\d+)?)$/.exec(progress.location);

  if (manifest.kind === "pages" && page) {
    return {
      index: Math.min(count - 1, Math.max(0, Number(page[1]) - 1)),
      fraction: 0,
    };
  }
  if (manifest.kind === "flow" && section) {
    return {
      index: Math.min(count - 1, Number(section[1])),
      fraction: Math.min(1, Number(section[2])),
    };
  }
  if (progress.location.startsWith("{")) {
    try {
      const legacy = JSON.parse(progress.location);
      if (manifest.kind === "pages" && Number.isInteger(legacy?.page)) {
        return {
          index: Math.min(count - 1, Math.max(0, legacy.page - 1)),
          fraction: 0,
        };
      }
      if (
        manifest.kind === "flow" &&
        legacy?.type === "flow" &&
        typeof legacy.scroll === "number"
      ) {
        return { index: 0, fraction: Math.max(0, Math.min(1, legacy.scroll)) };
      }
    } catch {
      return fallback;
    }
  }
  return fallback;
}
