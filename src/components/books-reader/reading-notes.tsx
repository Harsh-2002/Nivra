"use client";

import { Trash2 } from "lucide-react";
import { useState, type FormEvent, type RefObject } from "react";
import type { BookAnnotation } from "@/lib/books";
import { api } from "@/lib/client";
import { useConfirm } from "../confirm-provider";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";

export type BookNoteDraft = { location: string; quote: string };

export function ReadingNotes({
  draft,
  notes,
  notesError,
  retry,
  path,
  onClose,
  onChange,
  onJump,
  returnFocus,
}: {
  draft: BookNoteDraft;
  notes: BookAnnotation[] | null;
  notesError: string;
  retry: () => void;
  path: string;
  onClose: () => void;
  onChange: (change: (items: BookAnnotation[]) => BookAnnotation[]) => void;
  onJump: (note: BookAnnotation) => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(true);
  const [quote, setQuote] = useState(draft.quote);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const confirm = useConfirm();
  const close = () => setOpen(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || (!quote && !note.trim())) return;
    setSaving(true);
    setError("");
    try {
      const annotation = await api<BookAnnotation>(`${path}/annotations`, {
        method: "POST",
        body: JSON.stringify({
          location: draft.location,
          quote,
          note: note.trim(),
        }),
      });
      onChange((items) => [annotation, ...items]);
      setQuote("");
      setNote("");
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "The note was not saved.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function remove(annotation: BookAnnotation) {
    if (
      saving ||
      !(await confirm({
        title: "Delete this annotation?",
        description: "The saved quote and note will be permanently deleted.",
        action: "Delete",
      }))
    )
      return;
    setSaving(true);
    setError("");
    try {
      await api(`${path}/annotations/${encodeURIComponent(annotation.id)}`, {
        method: "DELETE",
      });
      onChange((items) => items.filter((item) => item.id !== annotation.id));
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "The note was not deleted.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="book-reader-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current?.focus({ preventScroll: true });
          onClose();
        }}
      >
        <DialogHeader>
          <DialogTitle>Notes and highlights</DialogTitle>
          <DialogDescription>
            Save a thought or highlight text from the book.
          </DialogDescription>
        </DialogHeader>
        <form className="book-reader-note-form" onSubmit={save}>
          {quote && (
            <div className="book-reader-quote">
              <blockquote>{quote}</blockquote>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setQuote("")}
              >
                Remove quote
              </Button>
            </div>
          )}
          <Label htmlFor="book-reader-note">Note{quote && " (optional)"}</Label>
          <Textarea
            id="book-reader-note"
            value={note}
            maxLength={10_000}
            onChange={(event) => setNote(event.target.value)}
          />
          {error && <p role="alert">{error}</p>}
          <Button type="submit" disabled={saving || (!quote && !note.trim())}>
            {saving
              ? "Working…"
              : quote && !note.trim()
                ? "Save highlight"
                : "Save note"}
          </Button>
        </form>
        <div className="book-reader-note-list">
          {notesError ? (
            <div role="alert">
              <p>{notesError}</p>
              <Button variant="outline" onClick={retry}>
                Retry
              </Button>
            </div>
          ) : notes === null ? (
            <p role="status">Loading notes…</p>
          ) : notes.length === 0 ? (
            <p>No saved notes yet.</p>
          ) : (
            <ul aria-label="Saved annotations">
              {notes.map((annotation) => (
                <li key={annotation.id}>
                  <button
                    className="book-reader-note-jump"
                    type="button"
                    onClick={() => {
                      onJump(annotation);
                      close();
                    }}
                  >
                    {annotation.quote && (
                      <blockquote>{annotation.quote}</blockquote>
                    )}
                    {annotation.note && <p>{annotation.note}</p>}
                    <span>Go to passage</span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Delete annotation"
                    disabled={saving}
                    onClick={() => void remove(annotation)}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
