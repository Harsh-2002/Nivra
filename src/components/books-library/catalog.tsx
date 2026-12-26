"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import {
  bookFormats,
  bookSummary,
  booksResult,
  updateBookInput,
  type BookSummary,
} from "@/lib/books";
import { api, ApiError } from "@/lib/client";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Textarea } from "../ui/textarea";

export const bookFileTypes = bookFormats
  .map((format) => `.${format}`)
  .concat(".markdown", ".htm")
  .join(",");

export const noBookFilters = {
  format: "all",
  progress: "all",
  favorite: false,
  collection: "",
  tag: "",
};
export type BookFilters = typeof noBookFilters;
export type CatalogPage = {
  items: BookSummary[];
  total: number;
  nextOffset: number | null;
};
export const booksPageSize = 24;

export function bookPath(id: string) {
  return `/books?book=${encodeURIComponent(id)}`;
}

export function bookApiPath(id: string) {
  return `books/${encodeURIComponent(id)}`;
}

export function readingStatus(book: BookSummary) {
  const percent = book.progress?.percent ?? 0;
  if (percent >= 100) return "finished";
  return book.progress ? "reading" : "unread";
}

export function formatName(format: string) {
  if (format === "md" || format === "markdown") return "Markdown";
  return format.toUpperCase();
}

export function countFilters(filters: BookFilters) {
  return [
    filters.format !== "all",
    filters.progress !== "all",
    filters.favorite,
    !!filters.collection,
    !!filters.tag,
  ].filter(Boolean).length;
}

export async function loadBooks(
  query: string,
  filters: BookFilters,
  offset: number,
  signal: AbortSignal,
  limit = booksPageSize,
) {
  const params = new URLSearchParams({
    q: query,
    offset: String(offset),
    limit: String(limit),
  });
  if (filters.format !== "all") params.set("format", filters.format);
  if (filters.favorite) params.set("favorite", "true");
  const result = booksResult.safeParse(
    await api<unknown>(`books?${params}`, { signal }),
  );
  if (!result.success)
    throw new Error("Nivra sent an unexpected list of books.");
  return result.data;
}

export async function loadFilteredBooks(
  query: string,
  filters: BookFilters,
  signal: AbortSignal,
) {
  const matches = new Map<string, BookSummary>();
  const tag = filters.tag.toLowerCase();
  const collection = filters.collection.toLowerCase();
  let offset = 0;
  while (!signal.aborted) {
    const page = await loadBooks(query, filters, offset, signal, 100);
    for (const book of page.items) {
      if (
        (filters.progress === "all" ||
          readingStatus(book) === filters.progress) &&
        (!tag ||
          book.tags.some((label) => label.toLowerCase().includes(tag))) &&
        (!collection ||
          book.collections.some((label) =>
            label.toLowerCase().includes(collection),
          ))
      ) {
        matches.set(book.id, book);
      }
    }
    if (page.nextOffset === null || page.nextOffset <= offset) break;
    offset = page.nextOffset;
  }
  return [...matches.values()];
}

export function BookFilterFields({
  filters,
  onChange,
}: {
  filters: BookFilters;
  onChange: (filters: BookFilters) => void;
}) {
  const id = useId();
  return (
    <div className="books-filter-fields">
      <div className="books-field">
        <Label htmlFor={`${id}-format`}>Format</Label>
        <Select
          value={filters.format}
          onValueChange={(format) => onChange({ ...filters, format })}
        >
          <SelectTrigger id={`${id}-format`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            <SelectItem value="all">Any format</SelectItem>
            {bookFormats.map((format) => (
              <SelectItem key={format} value={format}>
                {formatName(format)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="books-field">
        <Label htmlFor={`${id}-progress`}>Reading status</Label>
        <Select
          value={filters.progress}
          onValueChange={(progress) => onChange({ ...filters, progress })}
        >
          <SelectTrigger id={`${id}-progress`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            <SelectItem value="all">Any status</SelectItem>
            <SelectItem value="unread">Not started</SelectItem>
            <SelectItem value="reading">In progress</SelectItem>
            <SelectItem value="finished">Finished</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="books-field">
        <Label htmlFor={`${id}-collection`}>Collection</Label>
        <Input
          id={`${id}-collection`}
          value={filters.collection}
          onChange={(event) =>
            onChange({ ...filters, collection: event.target.value })
          }
        />
      </div>
      <div className="books-field">
        <Label htmlFor={`${id}-tag`}>Tag</Label>
        <Input
          id={`${id}-tag`}
          value={filters.tag}
          onChange={(event) =>
            onChange({ ...filters, tag: event.target.value })
          }
        />
      </div>
      <label className="books-checkbox">
        <Checkbox
          checked={filters.favorite}
          onCheckedChange={(favorite) =>
            onChange({ ...filters, favorite: favorite === true })
          }
        />
        <span>Favorites only</span>
      </label>
    </div>
  );
}

function splitLabels(value: string) {
  return [
    ...new Set(
      value
        .split("\n")
        .map((label) => label.trim())
        .filter(Boolean),
    ),
  ];
}

function metadataFields(book: BookSummary) {
  return {
    title: book.title,
    author: book.author,
    tags: book.tags.join("\n"),
    collections: book.collections.join("\n"),
  };
}

const metadataLabels = {
  title: "Title",
  author: "Author",
  tags: "Tags",
  collections: "Collections",
} as const;

export function EditBookDialog({
  book,
  onClose,
  onSaved,
  restoreFocus,
}: {
  book: BookSummary;
  onClose: () => void;
  onSaved: () => void;
  restoreFocus: () => void;
}) {
  const id = useId();
  const [base, setBase] = useState(book);
  const [draft, setDraft] = useState(() => metadataFields(book));
  const [conflict, setConflict] = useState(false);
  const [overlap, setOverlap] = useState<(keyof typeof metadataLabels)[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const currentValues = metadataFields(base);

  function update(field: keyof typeof metadataLabels, value: string) {
    setDraft((previous) => ({ ...previous, [field]: value }));
  }

  async function reviewLatest() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const current = bookSummary.parse(
        await api<unknown>(bookApiPath(book.id)),
      );
      const latest = metadataFields(current);
      const previous = currentValues;
      const fields = Object.keys(
        metadataLabels,
      ) as (keyof typeof metadataLabels)[];
      setDraft((draft) => {
        const next = { ...draft };
        for (const field of fields) {
          if (draft[field] === previous[field]) next[field] = latest[field];
        }
        return next;
      });
      setOverlap(
        fields.filter(
          (field) =>
            draft[field] !== previous[field] &&
            draft[field] !== latest[field] &&
            previous[field] !== latest[field],
        ),
      );
      setBase(current);
      setConflict(false);
      setError("");
    } catch (error) {
      setError(
        error instanceof ApiError
          ? error.message
          : "Couldn’t load the latest book details.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending.current || conflict) return;
    const { title, author, tags, collections } = draft;
    if (!title.trim()) {
      setError("Enter a title for this book.");
      return;
    }
    const previous = metadataFields(base);
    const patch = {
      ...(title.trim() !== previous.title ? { title: title.trim() } : {}),
      ...(author.trim() !== previous.author ? { author: author.trim() } : {}),
      ...(tags !== previous.tags ? { tags: splitLabels(tags) } : {}),
      ...(collections !== previous.collections
        ? { collections: splitLabels(collections) }
        : {}),
    };
    if (!Object.keys(patch).length) {
      onClose();
      return;
    }
    const input = updateBookInput.safeParse({
      ...patch,
      revision: base.revision,
    });
    if (!input.success) {
      setError(input.error.issues[0].message);
      return;
    }
    setError("");
    pending.current = true;
    setBusy(true);
    try {
      await api(bookApiPath(book.id), {
        method: "PATCH",
        body: JSON.stringify(input.data),
      });
      onSaved();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setConflict(true);
      setError(
        error instanceof ApiError && error.status === 409
          ? "This book changed while you were editing. Review the latest details before saving."
          : error instanceof Error
            ? error.message
            : "Couldn’t save the book’s details.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="books-dialog sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Edit book details</DialogTitle>
          <DialogDescription>{book.filename}</DialogDescription>
        </DialogHeader>
        <form className="books-edit-form" aria-busy={busy} onSubmit={save}>
          <div className="books-field">
            <Label htmlFor={`${id}-title`}>Title</Label>
            <Input
              required
              maxLength={240}
              id={`${id}-title`}
              value={draft.title}
              readOnly={busy}
              onChange={(event) => update("title", event.target.value)}
            />
          </div>
          <div className="books-field">
            <Label htmlFor={`${id}-author`}>Author</Label>
            <Input
              id={`${id}-author`}
              maxLength={240}
              value={draft.author}
              readOnly={busy}
              onChange={(event) => update("author", event.target.value)}
            />
          </div>
          <div className="books-field">
            <Label htmlFor={`${id}-collections`}>Collections</Label>
            <Textarea
              id={`${id}-collections`}
              aria-describedby={`${id}-labels-hint`}
              value={draft.collections}
              readOnly={busy}
              onChange={(event) => update("collections", event.target.value)}
            />
          </div>
          <div className="books-field">
            <Label htmlFor={`${id}-tags`}>Tags</Label>
            <Textarea
              id={`${id}-tags`}
              aria-describedby={`${id}-labels-hint`}
              value={draft.tags}
              readOnly={busy}
              onChange={(event) => update("tags", event.target.value)}
            />
          </div>
          <p className="books-meta" id={`${id}-labels-hint`}>
            Enter one collection or tag per line. Remove a line to unlink it.
          </p>
          {error && (
            <p className="books-error" role="alert">
              {error}
            </p>
          )}
          {!!overlap.length && !conflict && (
            <div className="books-conflict" role="status">
              <p>
                Your draft is intact. These fields also changed in the library:
              </p>
              <dl>
                {overlap.map((field) => (
                  <div key={field}>
                    <dt>{metadataLabels[field]}</dt>
                    <dd>{currentValues[field] || "Empty"}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Close
              </Button>
            </DialogClose>
            {conflict ? (
              <Button
                aria-disabled={busy}
                type="button"
                onClick={() => void reviewLatest()}
              >
                {busy ? "Loading…" : "Review latest details"}
              </Button>
            ) : (
              <Button aria-disabled={busy} type="submit">
                {busy
                  ? "Saving…"
                  : overlap.length
                    ? "Save my edits"
                    : "Save details"}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
