import { crc32, inflateRawSync } from "node:zlib";

export class UnreadableBook extends Error {}

const MiB = 1024 * 1024;
const maxEntries = 5_000;
const maxExpandedBytes = 512 * MiB;
const maxEntryBytes = 32 * MiB;
const deflate = 8;
const decoder = new TextDecoder("utf-8", { fatal: true });

type ArchiveEntry = {
  compression: number;
  checksum: number;
  size: number;
  start: number;
  end: number;
};

function invalidArchive(): never {
  throw new UnreadableBook(
    "This book has an invalid or unsupported ZIP archive.",
  );
}

function safePath(name: string) {
  return (
    name.length <= 1024 &&
    !/[\\:\p{Cc}]/u.test(name) &&
    name
      .replace(/\/$/, "")
      .split("/")
      .every((part) => part && part !== "." && part !== "..")
  );
}

export class BookArchive {
  private readonly entries = new Map<string, ArchiveEntry>();

  constructor(private readonly bytes: Buffer) {
    const end = this.findDirectory();
    const count = bytes.readUInt16LE(end + 10);
    const directory = bytes.readUInt32LE(end + 16);
    if (
      bytes.readUInt16LE(end + 4) !== 0 ||
      bytes.readUInt16LE(end + 6) !== 0 ||
      bytes.readUInt16LE(end + 8) !== count ||
      count === 0 ||
      count > maxEntries ||
      directory + bytes.readUInt32LE(end + 12) !== end
    )
      invalidArchive();

    let offset = directory;
    let expanded = 0;
    for (let index = 0; index < count; index++) {
      if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50)
        invalidArchive();
      const flags = bytes.readUInt16LE(offset + 8);
      const compression = bytes.readUInt16LE(offset + 10);
      const checksum = bytes.readUInt32LE(offset + 16);
      const compressed = bytes.readUInt32LE(offset + 20);
      const size = bytes.readUInt32LE(offset + 24);
      const nameLength = bytes.readUInt16LE(offset + 28);
      const local = bytes.readUInt32LE(offset + 42);
      const next =
        offset +
        46 +
        nameLength +
        bytes.readUInt16LE(offset + 30) +
        bytes.readUInt16LE(offset + 32);
      const rawName = bytes.subarray(offset + 46, offset + 46 + nameLength);
      const name =
        flags & 0x800 ? decoder.decode(rawName) : rawName.toString("latin1");
      expanded += size;
      if (
        next > end ||
        !safePath(name) ||
        this.entries.has(name) ||
        bytes.readUInt16LE(offset + 34) !== 0 ||
        (flags & ~0x080e) !== 0 ||
        (compression !== 0 && compression !== deflate) ||
        (compression === 0 && compressed !== size) ||
        expanded > maxExpandedBytes ||
        size > maxEntryBytes ||
        (size > MiB && size / Math.max(1, compressed) > 200) ||
        local + 30 + nameLength > directory ||
        bytes.readUInt32LE(local) !== 0x04034b50 ||
        bytes.readUInt16LE(local + 6) !== flags ||
        bytes.readUInt16LE(local + 8) !== compression ||
        bytes.readUInt16LE(local + 26) !== nameLength ||
        !bytes.subarray(local + 30, local + 30 + nameLength).equals(rawName)
      )
        invalidArchive();

      const start = local + 30 + nameLength + bytes.readUInt16LE(local + 28);
      if (start + compressed > directory) invalidArchive();
      this.entries.set(name, {
        compression,
        checksum,
        size,
        start,
        end: start + compressed,
      });
      offset = next;
    }
    if (offset !== end) invalidArchive();
  }

  private findDirectory() {
    const { bytes } = this;
    const earliest = Math.max(0, bytes.length - 22 - 0xffff);
    for (let end = bytes.length - 22; end >= earliest; end--) {
      if (
        bytes.readUInt32LE(end) === 0x06054b50 &&
        end + 22 + bytes.readUInt16LE(end + 20) === bytes.length
      ) {
        return end;
      }
    }
    return invalidArchive();
  }

  files() {
    return [...this.entries.keys()].filter((name) => !name.endsWith("/"));
  }

  has(name: string) {
    return !name.endsWith("/") && this.entries.has(name);
  }

  size(name: string) {
    return this.entries.get(name)?.size ?? 0;
  }

  read(name: string, limit = maxEntryBytes): Buffer {
    const entry = this.entries.get(name);
    if (!entry || name.endsWith("/")) invalidArchive();
    if (entry.size > limit)
      throw new UnreadableBook("A part of this book is too large to read.");
    const compressed = this.bytes.subarray(entry.start, entry.end);
    const data =
      entry.compression === deflate
        ? inflateRawSync(compressed, {
            maxOutputLength: Math.max(1, entry.size),
          })
        : compressed;
    if (data.length !== entry.size || crc32(data) !== entry.checksum)
      invalidArchive();
    return data;
  }
}

export function resolveBookPath(base: string, reference: string) {
  const href = reference.trim();
  const delimiter = href.indexOf("#");
  const encoded = delimiter === -1 ? href : href.slice(0, delimiter);
  const fragment = delimiter === -1 ? "" : href.slice(delimiter + 1);
  try {
    const path = decodeURIComponent(encoded);
    const anchor = decodeURIComponent(fragment);
    if (!path) return { path: base, anchor };
    if (/^[\s/]|[\\:?\p{Cc}]/u.test(path)) return null;

    const parts = base.split("/").slice(0, -1);
    for (const part of path.split("/")) {
      if (part === ".") continue;
      if (!part || (part === ".." && !parts.length)) return null;
      if (part === "..") parts.pop();
      else parts.push(part);
    }

    const resolved = parts.join("/");
    return safePath(resolved) ? { path: resolved, anchor } : null;
  } catch {
    return null;
  }
}
