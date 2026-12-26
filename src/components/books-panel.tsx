"use client";

import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type MouseEvent,
} from "react";
import { bookSummary, type BookSummary } from "@/lib/books";
import { api, ApiError } from "@/lib/client";
import {
  bookApiPath,
  bookFileTypes,
  bookPath,
  BookFilterFields,
  booksPageSize,
  countFilters,
  EditBookDialog,
  formatName,
  loadBooks,
  loadFilteredBooks,
  noBookFilters,
  readingStatus,
  type BookFilters,
  type CatalogPage,
} from "./books-library/catalog";
import { BookUploadQueue, useBookUploads } from "./books-library/uploads";
import { useConfirm } from "./confirm-provider";
import { SectionHeading } from "./section-heading";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

const bookRouteEvent = "nivra:books-route";

function subscribe(listener: () => void) {
  window.addEventListener(bookRouteEvent, listener);
  return () => window.removeEventListener(bookRouteEvent, listener);
}

function selectedBook() {
  return new URLSearchParams(window.location.search).get("book") ?? "";
}

function navigate(path: string, fromLibrary: boolean) {
  if (fromLibrary)
    window.history.pushState({ nivraFromBookLibrary: true }, "", path);
  else window.history.replaceState(null, "", path);
  window.dispatchEvent(new Event("nivra:route-updated"));
  window.dispatchEvent(new Event(bookRouteEvent));
}

function failureMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

type CatalogLoad = {
  query: string;
  filters: BookFilters;
  offset: number;
  revision: number;
  result?: CatalogPage;
  error?: string;
};

export function BooksPanel({ onNavigation }: { onNavigation: () => void }) {
  const selected = useSyncExternalStore(subscribe, selectedBook, () => "");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(noBookFilters);
  const [filterDraft, setFilterDraft] = useState(noBookFilters);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState<CatalogLoad>();
  const [editing, setEditing] = useState<BookSummary | null>(null);
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [updating, setUpdating] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const previousReader = useRef("");
  const refreshFocus = useRef("");
  const catalogScroll = useRef(0);
  const dragDepth = useRef(0);
  const pending = useRef(new Set<string>());
  const confirm = useConfirm();
  const filterCount = countFilters(filters);
  const filtered =
    filters.progress !== "all" || !!filters.collection || !!filters.tag;
  const fetchOffset = filtered ? 0 : offset;
  const current =
    catalog?.query === query &&
    catalog.filters === filters &&
    catalog.offset === fetchOffset
      ? catalog
      : undefined;
  const loading = current?.revision !== revision;
  const result = current?.result;
  const total = result?.total ?? 0;
  const pageOffset = filtered
    ? Math.min(
        offset,
        Math.floor(Math.max(0, total - 1) / booksPageSize) * booksPageSize,
      )
    : offset;
  const books = filtered
    ? result?.items.slice(pageOffset, pageOffset + booksPageSize)
    : result?.items;
  const nextOffset = filtered
    ? pageOffset + booksPageSize < total
      ? pageOffset + booksPageSize
      : null
    : (result?.nextOffset ?? null);

  function refresh() {
    setRevision((value) => value + 1);
  }

  const uploads = useBookUploads(refresh);

  useEffect(() => {
    if (selected) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const key = { query, filters, offset: fetchOffset, revision };
      try {
        let result: CatalogPage;
        if (filtered) {
          const items = await loadFilteredBooks(query, filters, signal);
          result = { items, total: items.length, nextOffset: null };
        } else {
          result = await loadBooks(query, filters, fetchOffset, signal);
        }
        if (signal.aborted) return;
        if (!filtered && fetchOffset > 0 && !result.items.length) {
          setOffset(
            Math.max(
              0,
              Math.min(
                fetchOffset - booksPageSize,
                Math.floor(Math.max(0, result.total - 1) / booksPageSize) *
                  booksPageSize,
              ),
            ),
          );
        } else {
          setCatalog({ ...key, result });
        }
      } catch (error) {
        if (!signal.aborted) {
          setCatalog({
            ...key,
            error: failureMessage(error, "Couldn’t load books."),
          });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [fetchOffset, filtered, filters, query, revision, selected]);

  useEffect(() => {
    if (selected) {
      previousReader.current = selected;
      if (panel.current) panel.current.scrollTop = 0;
      reader.current?.focus({ preventScroll: true });
      return;
    }
    const id = previousReader.current;
    if (!id) return;
    previousReader.current = "";
    if (panel.current) panel.current.scrollTop = catalogScroll.current;
    const link = document.getElementById(`book-link-${id}`);
    (link ?? searchField.current)?.focus({ preventScroll: true });
  }, [selected]);

  useEffect(() => {
    if (loading || selected || !refreshFocus.current) return;
    const id = refreshFocus.current;
    refreshFocus.current = "";
    if (document.activeElement !== document.body) return;
    (
      document.getElementById(`book-actions-${id}`) ?? searchField.current
    )?.focus({
      preventScroll: true,
    });
  }, [catalog, loading, selected]);

  function openBook(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (
      event.defaultPrevented ||
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    catalogScroll.current = panel.current?.scrollTop ?? 0;
    setActionError("");
    setActionNotice("");
    navigate(bookPath(id), true);
  }

  function closeReader() {
    if (window.history.state?.nivraFromBookLibrary) window.history.back();
    else navigate("/books", false);
  }

  function applyFilters(value: BookFilters) {
    setFilters({
      ...value,
      tag: value.tag.trim(),
      collection: value.collection.trim(),
    });
    setOffset(0);
  }

  function changePage(value: number) {
    setOffset(value);
    resultsHeading.current?.focus();
  }

  function focusBookAction(id: string) {
    if (window.location.pathname !== "/books" || selectedBook()) return;
    const trigger = document.getElementById(`book-actions-${id}`);
    (trigger ?? searchField.current)?.focus({ preventScroll: true });
  }

  async function mutateBook(book: BookSummary, method: "PATCH" | "DELETE") {
    if (pending.current.has(book.id)) return;
    pending.current.add(book.id);
    if (method === "DELETE") {
      const allowed = await confirm({
        title: "Permanently delete this book?",
        description: `“${book.title}” and its file, reading progress and annotations will be permanently deleted.`,
        action: "Delete book",
      });
      if (!allowed || window.location.pathname !== "/books" || selectedBook()) {
        pending.current.delete(book.id);
        requestAnimationFrame(() => focusBookAction(book.id));
        return;
      }
    }
    setUpdating((previous) => [...previous, book.id]);
    setActionError("");
    setActionNotice("");
    try {
      await api(bookApiPath(book.id), {
        method,
        body: JSON.stringify({
          revision: book.revision,
          ...(method === "PATCH" ? { favorite: !book.favorite } : {}),
        }),
      });
      setActionNotice(
        method === "DELETE"
          ? "Book deleted."
          : book.favorite
            ? "Removed from favorites."
            : "Added to favorites.",
      );
      if (method === "DELETE" || (filters.favorite && book.favorite)) {
        const active = document.activeElement;
        if (
          active === document.body ||
          active?.id === `book-actions-${book.id}`
        ) {
          searchField.current?.focus({ preventScroll: true });
        }
      }
      refreshFocus.current = book.id;
      refresh();
    } catch (error) {
      setActionError(failureMessage(error, "Couldn’t update the book."));
      if (
        error instanceof ApiError &&
        (error.status === 409 || error.status === 404)
      ) {
        refresh();
      }
      if (document.activeElement === document.body) focusBookAction(book.id);
    } finally {
      pending.current.delete(book.id);
      setUpdating((previous) => previous.filter((id) => id !== book.id));
    }
  }

  function fileDrag(event: DragEvent<HTMLElement>) {
    if (selected || !event.dataTransfer.types.includes("Files")) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return (
    <section
      ref={panel}
      className="tasks-panel books-panel"
      onDragEnter={(event) => {
        if (!fileDrag(event)) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (fileDrag(event)) event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (!dragDepth.current) return;
        event.stopPropagation();
        dragDepth.current -= 1;
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(event) => {
        if (!fileDrag(event)) return;
        dragDepth.current = 0;
        setDragging(false);
        uploads.queue(event.dataTransfer.files);
      }}
    >
      {selected && (
        <div className="books-reader-shell" ref={reader} tabIndex={-1}>
          <BookDetail key={selected} id={selected} onBack={closeReader} />
        </div>
      )}
      <div className="section-content books-content" hidden={!!selected}>
        <SectionHeading
          title="Books"
          description="Read and organize your books and documents."
          onNavigation={onNavigation}
        />
        <div className="books-toolbar">
          <form
            className="books-search"
            role="search"
            aria-label="Book library"
            onSubmit={(event) => {
              event.preventDefault();
              setQuery(search.trim());
              setOffset(0);
            }}
          >
            <Label htmlFor="books-search" className="sr-only">
              Search books
            </Label>
            <Input
              ref={searchField}
              id="books-search"
              type="search"
              maxLength={200}
              placeholder="Search books"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                if (!event.target.value) {
                  setQuery("");
                  setOffset(0);
                }
              }}
            />
            <Button
              type="submit"
              variant="outline"
              size="icon"
              aria-label="Search books"
            >
              <Search aria-hidden="true" />
            </Button>
          </form>
          <div className="books-toolbar-actions">
            <Dialog onOpenChange={(open) => open && setFilterDraft(filters)}>
              <DialogTrigger asChild>
                <Button variant="outline">
                  <SlidersHorizontal aria-hidden="true" />
                  Filters
                  {filterCount > 0 && (
                    <span className="books-filter-count">{filterCount}</span>
                  )}
                </Button>
              </DialogTrigger>
              <DialogContent className="books-dialog sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Filter books</DialogTitle>
                  <DialogDescription>
                    Narrow your library by reading status or metadata.
                  </DialogDescription>
                </DialogHeader>
                <BookFilterFields
                  filters={filterDraft}
                  onChange={setFilterDraft}
                />
                <DialogFooter>
                  {countFilters(filterDraft) > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setFilterDraft(noBookFilters)}
                    >
                      Reset filters
                    </Button>
                  )}
                  <DialogClose asChild>
                    <Button
                      type="button"
                      onClick={() => applyFilters(filterDraft)}
                    >
                      Apply filters
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <input
              ref={files}
              type="file"
              accept={bookFileTypes}
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) uploads.queue(event.target.files);
                event.target.value = "";
              }}
            />
            <Button
              ref={addButton}
              type="button"
              onClick={() => files.current?.click()}
            >
              <Plus aria-hidden="true" />
              Add files
            </Button>
          </div>
        </div>
        <p className="sr-only" role="status">
          {uploads.notice}
        </p>
        <BookUploadQueue
          uploads={uploads}
          onClear={() => addButton.current?.focus()}
        />
        {actionError && (
          <p className="books-error" role="alert">
            {actionError}
          </p>
        )}
        {actionNotice && (
          <p className="books-notice" role="status">
            {actionNotice}
          </p>
        )}
        <div className="books-results">
          <div className="books-results-heading">
            <h2 ref={resultsHeading} tabIndex={-1}>
              {query || filtered ? "Results" : "Library"}
            </h2>
            {result && (
              <p className="books-meta" role="status">
                {books?.length && total > booksPageSize
                  ? `${pageOffset + 1}–${pageOffset + books.length} of ${total} books`
                  : `${total} ${total === 1 ? "book" : "books"}`}
              </p>
            )}
          </div>
          {current?.error && !loading && (
            <div className="books-empty">
              <p className="books-error" role="alert">
                {current.error}
              </p>
              <Button type="button" variant="outline" onClick={refresh}>
                Try again
              </Button>
            </div>
          )}
          {!result && loading && (
            <div className="books-empty" role="status">
              Loading books…
            </div>
          )}
          {result && !books?.length && (
            <div className="books-empty">
              <BookOpen aria-hidden="true" />
              <h3>
                {query || filtered ? "No matching books" : "No books yet"}
              </h3>
              <p className="books-meta">
                {query || filtered
                  ? "Try another search or clear your filters."
                  : "Add or drop PDFs, EPUBs, Markdown, text, Word documents, or comics here."}
              </p>
              {(query || filtered) && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSearch("");
                    setQuery("");
                    applyFilters(noBookFilters);
                    searchField.current?.focus();
                  }}
                >
                  Clear search and filters
                </Button>
              )}
            </div>
          )}
          {!!books?.length && (
            <ul className="books-list">
              {books.map((book) => (
                <BookRow
                  book={book}
                  key={book.id}
                  busy={updating.includes(book.id)}
                  onOpen={(event) => openBook(event, book.id)}
                  onEdit={() => setEditing(book)}
                  onFavorite={() => void mutateBook(book, "PATCH")}
                  onDelete={() => void mutateBook(book, "DELETE")}
                />
              ))}
            </ul>
          )}
          {(pageOffset > 0 || nextOffset !== null) && (
            <nav className="books-pagination" aria-label="Book pages">
              <Button
                type="button"
                variant="outline"
                disabled={pageOffset === 0 || loading}
                onClick={() =>
                  changePage(Math.max(0, pageOffset - booksPageSize))
                }
              >
                <ChevronLeft aria-hidden="true" />
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={nextOffset === null || loading}
                onClick={() => nextOffset !== null && changePage(nextOffset)}
              >
                Next
                <ChevronRight aria-hidden="true" />
              </Button>
            </nav>
          )}
        </div>
      </div>
      {!selected && dragging && (
        <div className="books-drop-overlay" aria-hidden="true">
          <div>
            <BookOpen />
            <span>Drop files to add them</span>
          </div>
        </div>
      )}
      {!selected && editing && (
        <EditBookDialog
          key={editing.id}
          book={editing}
          restoreFocus={() => focusBookAction(editing.id)}
          onClose={() => {
            setEditing(null);
            refresh();
          }}
          onSaved={() => {
            setEditing((current) => (current === editing ? null : current));
            setActionNotice("Book details saved.");
            refreshFocus.current = editing.id;
            refresh();
          }}
        />
      )}
    </section>
  );
}

function BookDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [detail, setDetail] = useState<{
    book: BookSummary;
    Reader: typeof import("./book-reader").BookReader;
  }>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api<unknown>(bookApiPath(id), { signal: controller.signal }).then(
        (value) => {
          const result = bookSummary.safeParse(value);
          if (!result.success)
            throw new Error("Nivra sent unexpected book details.");
          return result.data;
        },
      ),
      import("./book-reader"),
    ]).then(
      ([book, { BookReader }]) => {
        if (!controller.signal.aborted) setDetail({ book, Reader: BookReader });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setError(failureMessage(error, "Couldn’t open this book."));
        }
      },
    );
    return () => controller.abort();
  }, [attempt, id]);

  if (detail) return <detail.Reader book={detail.book} onBack={onBack} />;

  return (
    <div className="section-content books-reader-state">
      <Button type="button" variant="ghost" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        Back to books
      </Button>
      {error ? (
        <>
          <p className="books-error" role="alert">
            {error}
          </p>
          <Button
            variant="outline"
            type="button"
            onClick={() => {
              setError("");
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </Button>
        </>
      ) : (
        <p role="status">Opening book…</p>
      )}
    </div>
  );
}

function BookRow({
  book,
  busy,
  onOpen,
  onEdit,
  onFavorite,
  onDelete,
}: {
  book: BookSummary;
  busy: boolean;
  onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
  onEdit: () => void;
  onFavorite: () => void;
  onDelete: () => void;
}) {
  const openingEdit = useRef(false);
  const format = formatName(book.format);
  const status = readingStatus(book);
  const progress = Math.floor(book.progress?.percent ?? 0);
  return (
    <li className="books-row" aria-busy={busy}>
      <div className="books-spine" aria-hidden="true">
        <BookOpen />
      </div>
      <div className="books-row-main">
        <h3>
          <a
            id={`book-link-${book.id}`}
            href={bookPath(book.id)}
            onClick={onOpen}
          >
            {book.title}
          </a>
          {book.favorite && <Star role="img" aria-label="Favorite" />}
        </h3>
        <p className="books-meta books-byline">
          {book.author && <span>{book.author}</span>}
          <span>{format}</span>
        </p>
        <div className="books-reading-progress">
          {status !== "unread" && (
            <progress
              aria-label={`Reading progress for ${book.title}`}
              max={100}
              value={progress}
            />
          )}
          <span>
            {status === "finished"
              ? "Finished"
              : status === "reading"
                ? `${progress}% read`
                : "Not started"}
          </span>
        </div>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            id={`book-actions-${book.id}`}
            variant="ghost"
            size="icon"
            aria-label={`Actions for ${book.title}`}
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="books-action-menu"
          onCloseAutoFocus={(event) => {
            if (openingEdit.current) {
              event.preventDefault();
              openingEdit.current = false;
            }
          }}
        >
          <DropdownMenuItem
            disabled={busy}
            onSelect={() => {
              openingEdit.current = true;
              onEdit();
            }}
          >
            <Pencil aria-hidden="true" />
            Edit details
          </DropdownMenuItem>
          <DropdownMenuItem disabled={busy} onSelect={onFavorite}>
            <Star aria-hidden="true" />
            {book.favorite ? "Remove from favorites" : "Add to favorites"}
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a
              href={`/api/v1/${bookApiPath(book.id)}/file?download=1`}
              download={book.filename}
            >
              <Download aria-hidden="true" />
              Download file
            </a>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={busy}
            variant="destructive"
            onSelect={onDelete}
          >
            <Trash2 aria-hidden="true" />
            Delete book
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
