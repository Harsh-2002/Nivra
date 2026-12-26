"use client";

import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  List,
  Minus,
  Plus,
  StickyNote,
  Type,
  ZoomIn,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type TouchEvent,
} from "react";
import {
  bookContentPath,
  readingLocation,
  readingPosition,
  type BookReadingManifest,
  type BookReadingSection,
  type ReadingPosition,
} from "@/lib/book-reading";
import type { BookAnnotation, BookSummary } from "@/lib/books";
import { api } from "@/lib/client";
import { ReadingNotes, type BookNoteDraft } from "./books-reader/reading-notes";
import { findReadingQuote } from "./books-reader/text-highlights";
import { useReadingProgress } from "./books-reader/use-reading-progress";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

type Target = ReadingPosition & { anchor?: string; quote?: string };
type Content = { url: string; html: string; error?: string };
const top: ReadingPosition = { index: 0, fraction: 0 };

export function BookReader({
  book,
  onBack,
}: {
  book: BookSummary;
  onBack: () => void;
}) {
  return <BookReaderSession key={book.id} book={book} onBack={onBack} />;
}

function BookReaderSession({
  book,
  onBack,
}: {
  book: BookSummary;
  onBack: () => void;
}) {
  const path = `books/${encodeURIComponent(book.id)}`;
  const contentPath = bookContentPath(book.id);
  const headingId = useId();
  const [manifest, setManifest] = useState<BookReadingManifest | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [manifestError, setManifestError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [target, setTarget] = useState<Target>(top);
  const [percent, setPercent] = useState(book.progress?.percent ?? 0);
  const [showPdfText, setShowPdfText] = useState(false);
  const [content, setContent] = useState<Content | null>(null);
  const [renderedImage, setRenderedImage] = useState<{
    url: string;
    failed: boolean;
  } | null>(null);
  const [font, setFont] = useState(1);
  const [imageZoom, setImageZoom] = useState(0);
  const [contentsOpen, setContentsOpen] = useState(false);
  const [draft, setDraft] = useState<BookNoteDraft | null>(null);
  const [notes, setNotes] = useState<BookAnnotation[] | null>(null);
  const [notesError, setNotesError] = useState("");
  const [notesAttempt, setNotesAttempt] = useState(0);
  const notesChanges = useRef(0);
  const [quote, setQuote] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const prose = useRef<HTMLDivElement>(null);
  const notesButton = useRef<HTMLButtonElement>(null);
  const position = useRef<ReadingPosition>(top);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const restored = useRef<Target | null>(null);
  const { queue, flush, failed } = useReadingProgress(path, book.progress);

  const kind = manifest?.kind;
  const count =
    manifest?.kind === "pages"
      ? manifest.pageCount
      : (manifest?.sections.length ?? 0);
  const viewedAsText =
    kind === "flow" || (book.format === "pdf" && showPdfText);
  const currentUrl =
    kind === "flow"
      ? `${path}/content?section=${target.index}`
      : `${path}/content?page=${target.index + 1}&text=1`;
  const activeContent = content?.url === currentUrl ? content : null;
  const imageUrl = `${contentPath}?page=${target.index + 1}&view=${attempt}`;
  const imageState = renderedImage?.url === imageUrl ? renderedImage : null;
  const hasContents = kind === "pages" || (kind === "flow" && count > 1);

  useEffect(() => {
    scroll.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (manifest) return;
    const controller = new AbortController();
    api<BookReadingManifest>(`${path}/content`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        const initial = book.progress
          ? readingPosition(data, book.progress)
          : top;
        position.current = initial;
        setTarget(initial);
        setManifest(data);
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setManifestError(error.message);
      });
    return () => controller.abort();
  }, [attempt, book.progress, manifest, path]);

  useEffect(() => {
    if (!kind || !viewedAsText) return;
    const controller = new AbortController();
    api<BookReadingSection>(currentUrl, { signal: controller.signal })
      .then(({ html }) => {
        if (!controller.signal.aborted) setContent({ url: currentUrl, html });
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted)
          setContent({ url: currentUrl, html: "", error: error.message });
      });
    return () => controller.abort();
  }, [attempt, currentUrl, kind, viewedAsText]);

  useEffect(() => {
    const controller = new AbortController();
    const version = notesChanges.current;
    api<{ items: BookAnnotation[] }>(`${path}/annotations`, {
      signal: controller.signal,
    })
      .then(({ items }) => {
        if (!controller.signal.aborted && version === notesChanges.current)
          setNotes(items);
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setNotesError(error.message);
      });
    return () => controller.abort();
  }, [notesAttempt, path]);

  useLayoutEffect(() => {
    if (!scroll.current || !manifest) return;
    if (viewedAsText && !activeContent) return;
    if (restored.current === target) return;
    restored.current = target;
    const surface = scroll.current;
    surface.scrollTop =
      (surface.scrollHeight - surface.clientHeight) * target.fraction;
    if (!prose.current) return;

    if (target.anchor) {
      const anchor = document.getElementById(target.anchor);
      if (anchor && prose.current.contains(anchor))
        anchor.scrollIntoView({ block: "start" });
    }
    if (target.quote) {
      const range = findReadingQuote(
        prose.current,
        target.quote,
        target.fraction,
      );
      if (!range) return;
      const box = range.getBoundingClientRect();
      surface.scrollTop += box.top - surface.getBoundingClientRect().top - 36;
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }, [activeContent, manifest, target, viewedAsText]);

  useEffect(() => {
    if (
      !prose.current ||
      !activeContent?.html ||
      !manifest ||
      !("highlights" in CSS) ||
      typeof Highlight === "undefined"
    )
      return;
    const ranges = (notes ?? []).slice(0, 250).flatMap((note) => {
      const saved = readingPosition(manifest, {
        location: note.location,
        percent: 0,
      });
      if (!prose.current || saved.index !== target.index) return [];
      return findReadingQuote(prose.current, note.quote, saved.fraction) ?? [];
    });
    CSS.highlights.set("nivra-book-highlight", new Highlight(...ranges));
    return () => {
      CSS.highlights.delete("nivra-book-highlight");
    };
  }, [activeContent, manifest, notes, target.index]);

  function record(next: ReadingPosition, immediate = false) {
    if (!kind || count < 1) return;
    position.current = next;
    const progress =
      100 *
      Math.min(
        1,
        (next.index + (kind === "pages" ? 1 : next.fraction)) / count,
      );
    setPercent(progress);
    queue(
      { location: readingLocation(kind, next), percent: progress },
      immediate,
    );
  }

  function navigate(next: Target, openText?: boolean) {
    if (!kind || next.index < 0 || next.index >= count) return;
    setQuote("");
    window.getSelection()?.removeAllRanges();
    if (openText !== undefined) setShowPdfText(openText);
    setTarget(next);
    record(next, true);
  }

  function move(step: number) {
    navigate({ index: target.index + step, fraction: 0 });
  }

  function onScroll() {
    const element = scroll.current;
    if (
      !element ||
      kind !== "flow" ||
      !activeContent?.html ||
      restored.current !== target
    )
      return;
    const travel = element.scrollHeight - element.clientHeight;
    if (travel < 1) return;
    const fraction = Math.max(0, Math.min(1, element.scrollTop / travel));
    const next = fraction > 0.995 ? 1 : fraction;
    if (Math.abs(next - position.current.fraction) < 0.0005) return;
    record({ index: target.index, fraction: next });
  }

  function navigateKey(event: KeyboardEvent<HTMLElement>) {
    const node = event.target;
    if (
      !(node instanceof Element) ||
      !event.currentTarget.contains(node) ||
      node.closest("input, textarea, select, [contenteditable]") ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      window.getSelection()?.isCollapsed === false
    )
      return;
    if (
      event.key === "ArrowLeft" ||
      (kind === "pages" && event.key === "PageUp")
    ) {
      if (target.index > 0) {
        event.preventDefault();
        move(-1);
      }
    }
    if (
      event.key === "ArrowRight" ||
      (kind === "pages" && event.key === "PageDown")
    ) {
      if (target.index + 1 < count) {
        event.preventDefault();
        move(1);
      }
    }
  }

  function beginSwipe(event: TouchEvent<HTMLDivElement>) {
    const point = event.touches[0];
    touch.current =
      event.touches.length === 1 &&
      (viewedAsText || imageZoom === 0) &&
      !(
        event.target instanceof Element &&
        event.target.closest("a, button, summary")
      )
        ? { x: point.clientX, y: point.clientY }
        : null;
  }

  function endSwipe(event: TouchEvent<HTMLDivElement>) {
    const start = touch.current;
    touch.current = null;
    const end = event.changedTouches[0];
    if (!start || !end || window.getSelection()?.isCollapsed === false) return;
    const x = end.clientX - start.x;
    const y = end.clientY - start.y;
    if (Math.abs(x) > 72 && Math.abs(x) > 2 * Math.abs(y)) move(x < 0 ? 1 : -1);
  }

  function captureQuote() {
    const selection = window.getSelection();
    if (
      selection?.anchorNode &&
      selection.focusNode &&
      prose.current?.contains(selection.anchorNode) &&
      prose.current.contains(selection.focusNode)
    ) {
      setQuote(selection.toString().trim().slice(0, 10_000));
    } else {
      setQuote("");
    }
  }

  function followLink(event: MouseEvent<HTMLDivElement>) {
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>("a[data-book-section]")
        : null;
    if (!link) return;
    event.preventDefault();
    navigate({
      index: Number(link.dataset.bookSection),
      fraction: 0,
      anchor: link.hash.slice(1),
    });
  }

  function retry() {
    setManifestError("");
    setContent(null);
    setAttempt((number) => number + 1);
  }

  async function leaveReader() {
    if (leaving) return;
    setLeaving(true);
    const saved = await flush();
    setLeaving(false);
    if (saved) onBack();
  }

  function openNotes() {
    if (!kind) return;
    setDraft({ location: readingLocation(kind, position.current), quote });
  }

  function jumpToNote(note: BookAnnotation) {
    if (!manifest) return;
    const next = readingPosition(manifest, {
      location: note.location,
      percent: 0,
    });
    navigate(
      { ...next, quote: note.quote },
      book.format === "pdf" && note.quote ? true : undefined,
    );
  }

  const locationLabel =
    kind === "pages"
      ? `Page ${target.index + 1} of ${count}`
      : hasContents
        ? manifest?.kind === "flow"
          ? manifest.sections[target.index]
          : ""
        : "Reading progress";

  return (
    <section
      className="book-reader"
      aria-labelledby={headingId}
      onKeyDown={navigateKey}
    >
      <header className="book-reader-toolbar">
        <Button
          className="book-reader-back"
          size="icon"
          variant="ghost"
          aria-label="Back to Books"
          aria-disabled={leaving}
          onClick={() => void leaveReader()}
        >
          <ArrowLeft />
        </Button>
        <div className="book-reader-title">
          <h1 id={headingId} title={book.title}>
            {book.title}
          </h1>
          {book.author && <p>{book.author}</p>}
        </div>
        <div className="book-reader-tools">
          {hasContents && manifest && (
            <Dialog open={contentsOpen} onOpenChange={setContentsOpen}>
              <DialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={kind === "pages" ? "Go to page" : "Contents"}
                  title={kind === "pages" ? "Go to page" : "Contents"}
                >
                  <List />
                </Button>
              </DialogTrigger>
              <DialogContent className="book-reader-dialog">
                <DialogHeader>
                  <DialogTitle>
                    {kind === "pages" ? "Go to page" : "Contents"}
                  </DialogTitle>
                  <DialogDescription>
                    {kind === "pages"
                      ? `Choose a page from 1 to ${count}.`
                      : "Jump to another chapter."}
                  </DialogDescription>
                </DialogHeader>
                {manifest.kind === "pages" ? (
                  <form
                    className="book-reader-go"
                    onSubmit={(event: FormEvent<HTMLFormElement>) => {
                      event.preventDefault();
                      const page = Number(
                        new FormData(event.currentTarget).get("page"),
                      );
                      if (!Number.isInteger(page) || page < 1 || page > count)
                        return;
                      navigate({ index: page - 1, fraction: 0 });
                      setContentsOpen(false);
                    }}
                  >
                    <Label htmlFor="book-reader-page">Page number</Label>
                    <Input
                      id="book-reader-page"
                      name="page"
                      type="number"
                      required
                      min={1}
                      max={count}
                      defaultValue={target.index + 1}
                    />
                    <Button type="submit">Go</Button>
                  </form>
                ) : (
                  <ol className="book-reader-contents">
                    {manifest.sections.map((label, index) => (
                      <li key={index}>
                        <Button
                          variant="ghost"
                          aria-current={
                            index === target.index ? "location" : undefined
                          }
                          onClick={() => {
                            navigate({ index, fraction: 0 });
                            setContentsOpen(false);
                          }}
                        >
                          {label}
                        </Button>
                      </li>
                    ))}
                  </ol>
                )}
              </DialogContent>
            </Dialog>
          )}
          {book.format === "pdf" && kind && (
            <Button
              variant="ghost"
              size="icon"
              aria-pressed={showPdfText}
              aria-label="PDF text view"
              title={showPdfText ? "Show page image" : "Show selectable text"}
              onClick={() => {
                setQuote("");
                setShowPdfText(!showPdfText);
              }}
            >
              <Type />
            </Button>
          )}
          <Button
            ref={notesButton}
            variant={quote ? "secondary" : "ghost"}
            size="icon"
            disabled={!kind}
            aria-label={quote ? "Highlight selection" : "Notes and highlights"}
            title={quote ? "Highlight selection" : "Notes and highlights"}
            onClick={openNotes}
          >
            <StickyNote />
          </Button>
          <Button variant="ghost" size="icon" asChild>
            <a
              href={`/api/v1/${path}/file?download=1`}
              aria-label="Download original"
              title="Download original"
            >
              <Download />
            </a>
          </Button>
        </div>
      </header>

      <div
        ref={scroll}
        className="book-reader-scroll"
        role="region"
        aria-label="Book content"
        tabIndex={0}
        onScroll={onScroll}
        onTouchStart={beginSwipe}
        onTouchEnd={endSwipe}
        onTouchCancel={() => {
          touch.current = null;
        }}
        data-text-size={font}
        data-image-zoom={viewedAsText ? 0 : imageZoom}
      >
        {manifestError || (viewedAsText && activeContent?.error) ? (
          <div className="book-reader-state" role="alert">
            <h2>Couldn’t open this book</h2>
            <p>{manifestError || activeContent?.error}</p>
            <Button variant="outline" onClick={retry}>
              Try again
            </Button>
          </div>
        ) : !manifest || (viewedAsText && !activeContent) ? (
          <p className="book-reader-state" role="status">
            Opening {manifest ? "this section" : "book"}…
          </p>
        ) : viewedAsText ? (
          activeContent?.html ? (
            <div
              className="book-reader-prose"
              ref={prose}
              onClick={followLink}
              onPointerUp={captureQuote}
              onKeyUp={captureQuote}
              dangerouslySetInnerHTML={{ __html: activeContent.html }}
            />
          ) : (
            <p className="book-reader-state">
              {book.format === "pdf"
                ? "This page has no selectable text. Switch to the page image to read it."
                : "This section is empty."}
            </p>
          )
        ) : (
          <div className="book-reader-image">
            {!imageState && (
              <p className="book-reader-state" role="status">
                Opening page…
              </p>
            )}
            {imageState?.failed ? (
              <div className="book-reader-state" role="alert">
                <p>This page couldn’t be displayed.</p>
                <Button variant="outline" onClick={retry}>
                  Try again
                </Button>
              </div>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={imageUrl}
                src={imageUrl}
                alt={`Page ${target.index + 1}`}
                decoding="async"
                hidden={!imageState}
                onLoad={() =>
                  setRenderedImage({ url: imageUrl, failed: false })
                }
                onError={() =>
                  setRenderedImage({ url: imageUrl, failed: true })
                }
              />
            )}
          </div>
        )}
      </div>

      {kind && (
        <footer className="book-reader-footer">
          <div className="book-reader-control-line">
            <Button
              variant="ghost"
              size="icon"
              aria-label={
                kind === "pages" ? "Previous page" : "Previous chapter"
              }
              disabled={target.index === 0}
              onClick={() => move(-1)}
            >
              <ChevronLeft />
            </Button>
            <div className="book-reader-place">
              <span title={locationLabel} aria-live="polite">
                {locationLabel}
              </span>
              <span aria-label={`${Math.round(percent)}% read`}>
                {Math.round(percent)}%
              </span>
            </div>
            {kind === "flow" && target.index === count - 1 && percent < 100 ? (
              <Button
                variant="ghost"
                disabled={!activeContent || Boolean(activeContent.error)}
                onClick={() =>
                  record({ index: target.index, fraction: 1 }, true)
                }
              >
                Finish
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                aria-label={kind === "pages" ? "Next page" : "Next chapter"}
                disabled={target.index + 1 >= count}
                onClick={() => move(1)}
              >
                <ChevronRight />
              </Button>
            )}
          </div>
          {viewedAsText && (
            <div className="book-reader-font">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Smaller text"
                disabled={font === 0}
                onClick={() => setFont(font - 1)}
              >
                <Minus />
              </Button>
              <Type aria-hidden="true" />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Larger text"
                disabled={font === 4}
                onClick={() => setFont(font + 1)}
              >
                <Plus />
              </Button>
            </div>
          )}
          {!viewedAsText && (
            <div className="book-reader-font">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Zoom out"
                disabled={imageZoom === 0}
                onClick={() => setImageZoom(imageZoom - 1)}
              >
                <Minus />
              </Button>
              <ZoomIn aria-hidden="true" />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Zoom in"
                disabled={imageZoom === 2}
                onClick={() => setImageZoom(imageZoom + 1)}
              >
                <Plus />
              </Button>
            </div>
          )}
          {failed && (
            <div className="book-reader-save-error" role="status">
              Couldn’t save your place.{" "}
              <Button variant="outline" onClick={() => void flush()}>
                Retry
              </Button>
            </div>
          )}
        </footer>
      )}

      {draft && (
        <ReadingNotes
          draft={draft}
          path={path}
          notes={notes}
          notesError={notesError}
          returnFocus={notesButton}
          onClose={() => setDraft(null)}
          onJump={jumpToNote}
          retry={() => {
            setNotesError("");
            setNotesAttempt((number) => number + 1);
          }}
          onChange={(change) => {
            notesChanges.current++;
            setNotes((items) => change(items ?? []));
            setNotesAttempt((number) => number + 1);
          }}
        />
      )}
    </section>
  );
}
