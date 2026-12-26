"use client";
import { CalendarDays as ScheduleIcon } from "lucide-react";
import { scheduleItem } from "@/lib/schedule";
import { useCompletion } from "@/lib/completion-client";
import { LoadingState } from "./loading-state";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import dynamic from "next/dynamic";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  Loader2,
  MoreHorizontal,
  Paperclip,
  RotateCcw,
  Star,
  Tag as TagIcon,
  Trash2,
  X,
  AlertCircle,
  Share2,
  History,
  AlignCenter,
  MoveHorizontal,
  CalendarDays,
  Zap,
  ListTodo,
  Info,
  Link2,
  Globe,
} from "lucide-react";
import { FeedbackOutlet } from "./inline-feedback";
import { notify } from "@/lib/feedback";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { remapDocument } from "@/lib/document";
import { api, ApiError, downloadRequest } from "@/lib/client";
import type { Note, Publication, Tag, SearchResult, Task } from "@/lib/types";
import { formatDateTime, localDate } from "@/lib/dates";
import { HistoryDialog } from "./history-dialog";
import { NoteConnections } from "./note-connections";
import type { EditorTools, TaskSelection } from "./editor";
import type { TaskLinkActions } from "./task-link-block";
import { useConfirm } from "./confirm-provider";
import { PublishDialog } from "./publish-dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { JournalReview, noteDateLabel } from "./journal-review";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog";

const Editor = dynamic(() => import("./editor"), {
  ssr: false,
  loading: () => <LoadingState kind="editor" label="Loading editor" />,
});
type Props = {
  initial: Note;
  writingStart: { trigger: Element | null } | null;
  onWritingStart: () => void;
  focusTerms?: string[];
  onCapture: () => void;
  onCreateTag: (trigger: HTMLButtonElement | null) => void;
  tags: Tag[];
  onSaved: (note: Note) => void;
  onBack: () => void;
  backLabel?: string;
  onOpen: (note: Note) => void;
  onDeleted: () => void;
  registerGuard: (guard: () => Promise<boolean>) => void;
  onNavigateNote: (id: string) => Promise<boolean>;
  onNavigateItem: (item: SearchResult) => Promise<boolean>;
};
export function NotePane({
  initial,
  writingStart,
  onWritingStart,
  focusTerms,
  onCapture,
  onCreateTag,
  tags,
  onSaved,
  onBack,
  backLabel = "Back to notes",
  onOpen,
  onDeleted,
  registerGuard,
  onNavigateNote,
  onNavigateItem,
}: Props) {
  const [note, setNote] = useState(initial);
  const current = useRef(initial);
  const capturePending = useRef(false);
  const createTagPending = useRef(false);
  const [state, setState] = useState<
    "saved" | "saving" | "dirty" | "error" | "conflict"
  >("saved");
  const [savedConfirmation, setSavedConfirmation] = useState(false);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const [history, setHistory] = useState(false);
  const [publication, setPublication] = useState<Publication | null>(null);
  const publicationRequest = useRef<AbortController | null>(null);
  const [notePanel, setNotePanel] = useState<"details" | "connections" | null>(
    null,
  );
  const panelPending = useRef<typeof notePanel>(null);
  const noteActionsRef = useRef<HTMLButtonElement>(null);
  const confirm = useConfirm();
  const version = useRef(0);
  const savedVersion = useRef(0);
  const saving = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const blocked = useRef(false);
  const tools = useRef<EditorTools | null>(null);
  const initialWritingFocus = useRef(writingStart);
  const uploadRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const [taskDraft, setTaskDraft] = useState<{
    selection: TaskSelection;
    title: string;
    idempotencyKey: string;
  } | null>(null);
  const [taskMutationPending, setTaskMutationPending] = useState(false);
  const [taskLinkError, setTaskLinkError] = useState("");
  const taskTitleRef = useRef<HTMLInputElement>(null);
  const taskLinkMutation = useRef(false);
  const [mobileJournalPane, setMobileJournalPane] = useState<
    "writing" | "activity"
  >("writing");
  useLayoutEffect(() => {
    const title = titleRef.current;
    if (!title) return;
    let width = 0;
    let active = true;
    let frame = 0;
    const resize = () => {
      if (!active || title.getBoundingClientRect().width <= 0) return;
      title.style.height = "auto";
      title.style.height = `${title.scrollHeight}px`;
    };
    resize();
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width <= 0 || entry.contentRect.width === width)
        return;
      width = entry.contentRect.width;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe(title);
    void document.fonts.ready.then(resize);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [note.title]);
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  useEffect(() => {
    if (!savedConfirmation) return;
    const timeout = setTimeout(() => setSavedConfirmation(false), 1800);
    return () => clearTimeout(timeout);
  }, [savedConfirmation]);
  useEffect(() => {
    if (note.trashedAt) return;
    const controller = new AbortController();
    publicationRequest.current = controller;
    void api<Publication | null>(`notes/${note.id}/publication`, {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) setPublication(result);
      })
      .catch(() => {
        // The sharing dialog retries the lookup when explicitly opened.
      });
    return () => controller.abort();
  }, [note.id, note.trashedAt]);
  const setTools = useCallback(
    (value: EditorTools) => {
      tools.current = value;
      const pending = initialWritingFocus.current;
      if (!pending) return;
      initialWritingFocus.current = null;
      const focused = document.activeElement;
      if (focused === document.body || focused === pending.trigger)
        value.focusBody();
      onWritingStart();
    },
    [onWritingStart],
  );
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (saving.current) {
      await saving.current;
      if (blocked.current) return false;
      return flushRef.current();
    }
    if (savedVersion.current === version.current) return true;
    if (blocked.current) return false;
    const snapshot = current.current;
    const checkpoint = version.current;
    setSavedConfirmation(false);
    setState("saving");
    const promise = (async () => {
      try {
        const result = await api<Note>(`notes/${snapshot.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            revision: snapshot.revision,
            title: snapshot.title,
            document: snapshot.document,
            favorite: snapshot.favorite,
            editorWidth: snapshot.editorWidth,
            tags: snapshot.tags.map((t) => t.id),
          }),
        });
        savedVersion.current = checkpoint;
        current.current = {
          ...current.current,
          revision: result.revision,
          updatedAt: result.updatedAt,
        };
        if (mounted.current) {
          setNote(current.current);
          const settled = checkpoint === version.current;
          setState(settled ? "saved" : "dirty");
          setSavedConfirmation(settled);
          setError("");
        }
        onSaved(result);
        return true;
      } catch (e) {
        if (mounted.current) {
          const conflict = e instanceof ApiError && e.status === 409;
          setState(conflict ? "conflict" : "error");
          setError((e as Error).message);
          blocked.current = conflict;
        }
        return false;
      } finally {
        saving.current = null;
      }
    })();
    saving.current = promise;
    const success = await promise;
    if (success && savedVersion.current !== version.current)
      return flushRef.current();
    return success;
  }, [onSaved]);
  useEffect(() => {
    flushRef.current = flush;
    registerGuard(flush);
  }, [flush, registerGuard]);
  useEffect(() => {
    mounted.current = true;
    const unload = (e: BeforeUnloadEvent) => {
      if (version.current !== savedVersion.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const reconnect = () => {
      void flushRef.current();
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("online", reconnect);
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("online", reconnect);
    };
  }, []);
  useCompletion("content", (event) => {
    if (taskLinkMutation.current) return;
    if (
      (event.kind && event.kind !== "content") ||
      (event.target && event.target !== current.current.id)
    )
      return;
    const id = current.current.id;
    void api<Note>(`notes/${id}`)
      .then(async (latest) => {
        if (saving.current) await saving.current;
        if (
          !mounted.current ||
          current.current.id !== id ||
          latest.revision <= current.current.revision
        )
          return;
        if (version.current !== savedVersion.current) {
          blocked.current = true;
          setState("conflict");
          setError(
            "This note changed elsewhere. Your edits are kept here; save them as a new note or reload the latest version.",
          );
        } else if (latest.trashedAt) onDeleted();
        else onOpen(latest);
      })
      .catch(() => {});
  });
  function change(update: Partial<Note>) {
    if (
      update.document &&
      tools.current?.matchesDocument(current.current.document)
    )
      return;
    current.current = { ...current.current, ...update };
    setNote(current.current);
    version.current++;
    setState(blocked.current ? "conflict" : "dirty");
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    timer.current = setTimeout(() => {
      void flushRef.current();
    }, 750);
  }
  function applyCanonicalNote(result: Note) {
    current.current = result;
    setNote(result);
    tools.current?.syncDocument(result.document);
    version.current++;
    savedVersion.current = version.current;
    setState("saved");
    setError("");
    onSaved(result);
  }
  async function recoverTaskLinkConflict(): Promise<
    "reloaded" | "deleted" | "conflict" | "failed"
  > {
    const id = current.current.id;
    const expectedVersion = version.current;
    try {
      const latest = await api<Note>(`notes/${id}`);
      if (!mounted.current || current.current.id !== id) return "failed";
      if (
        version.current !== expectedVersion ||
        version.current !== savedVersion.current
      ) {
        blocked.current = true;
        setState("conflict");
        setError(
          "This note changed elsewhere. Your edits are kept here; save them as a new note or reload the latest version.",
        );
        return "conflict";
      }
      if (latest.trashedAt) return "deleted";
      applyCanonicalNote(latest);
      return "reloaded";
    } catch {
      return "failed";
    }
  }
  const beginLinkedTask = useCallback(
    (selection = tools.current?.taskSelection()) => {
      if (!selection) {
        setTaskLinkError(
          "Select text, or place the cursor in a checklist item.",
        );
        return;
      }
      setTaskLinkError("");
      setTaskDraft({
        selection,
        title: selection.title,
        idempotencyKey: crypto.randomUUID(),
      });
      requestAnimationFrame(() => taskTitleRef.current?.focus());
    },
    [],
  );
  async function createLinkedTask(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draft = taskDraft;
    if (!draft || !draft.title.trim() || taskMutationPending) return;
    setTaskMutationPending(true);
    taskLinkMutation.current = true;
    setTaskLinkError("");
    try {
      if (!(await flush())) {
        setTaskLinkError(
          "Resolve the note save before creating a linked task.",
        );
        return;
      }
      const result = await api<{ note: Note; task: Task; created: boolean }>(
        `notes/${current.current.id}/tasks`,
        {
          method: "POST",
          body: JSON.stringify({
            revision: current.current.revision,
            blockId: draft.selection.blockId,
            title: draft.title.trim(),
            ...(draft.selection.selectedText
              ? { selectedText: draft.selection.selectedText }
              : {}),
            idempotencyKey: draft.idempotencyKey,
          }),
        },
      );
      applyCanonicalNote(result.note);
      setTaskDraft(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const recovered = await recoverTaskLinkConflict();
        if (recovered === "deleted") {
          onDeleted();
          return;
        }
        if (recovered === "reloaded") {
          setTaskDraft(null);
          setTaskLinkError(
            "This note changed elsewhere. The latest version is loaded; choose a block again.",
          );
          return;
        }
      }
      setTaskLinkError((error as Error).message);
    } finally {
      taskLinkMutation.current = false;
      setTaskMutationPending(false);
    }
  }
  async function unlinkTask(blockId: string) {
    if (taskMutationPending) return;
    setTaskMutationPending(true);
    taskLinkMutation.current = true;
    setTaskLinkError("");
    try {
      if (!(await flush())) {
        setTaskLinkError("Resolve the note save before unlinking this task.");
        return;
      }
      const result = await api<{ note: Note }>(
        `notes/${current.current.id}/tasks/${blockId}`,
        {
          method: "DELETE",
          body: JSON.stringify({ revision: current.current.revision }),
        },
      );
      applyCanonicalNote(result.note);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const recovered = await recoverTaskLinkConflict();
        if (recovered === "deleted") {
          onDeleted();
          return;
        }
        if (recovered === "reloaded") {
          setTaskLinkError(
            "This note changed elsewhere. The latest version is loaded.",
          );
          return;
        }
      }
      setTaskLinkError((error as Error).message);
    } finally {
      taskLinkMutation.current = false;
      setTaskMutationPending(false);
    }
  }
  const taskLinkActions: TaskLinkActions = {
    onOpen: (id, title, completed) => {
      void onNavigateItem({
        id,
        type: "task",
        title,
        excerpt: "",
        updatedAt: 0,
        completed,
      });
    },
    onUnlink: unlinkTask,
  };
  async function action(run: () => Promise<void>, requireSave = true) {
    try {
      if (requireSave && !(await flush())) return;
      await run();
    } catch (e) {
      notify.error((e as Error).message);
    }
  }
  async function toggleTrash() {
    await action(async () => {
      const result = await api<Note>(`notes/${note.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          revision: current.current.revision,
          trashed: !note.trashedAt,
        }),
      });
      current.current = result;
      setNote(result);
      onSaved(result);
      onDeleted();
    });
  }
  async function permanentDelete() {
    if (
      !(await confirm({
        title: "Delete this note permanently?",
        description:
          "This removes the note and its files. This cannot be undone.",
        action: "Delete permanently",
      }))
    )
      return;
    await action(async () => {
      await api(`notes/${note.id}`, { method: "DELETE" });
      onDeleted();
    });
  }
  async function saveCopy() {
    await action(async () => {
      const result = await api<
        Note & { attachmentMap: Record<string, string> }
      >(`notes/${note.id}/duplicate`, {
        method: "POST",
      });
      const document = remapDocument(
        current.current.document,
        new Map(Object.entries(result.attachmentMap)),
      );
      const updated = await api<Note>(`notes/${result.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          revision: result.revision,
          title: `${current.current.title || "Untitled"} (copy)`,
          document,
        }),
      });
      savedVersion.current = version.current;
      onSaved(updated);
      onOpen(updated);
      notify.success("Your edits were saved as a new note.");
    }, false);
  }
  async function upload(file: File) {
    await action(async () => {
      const form = new FormData();
      form.set("note", note.id);
      form.set("file", file);
      const result = await api<{ url: string; mime: string; name: string }>(
        "files",
        { method: "POST", body: form },
      );
      const type = result.mime.startsWith("image/") ? "image" : "file";
      change({
        document: {
          ...current.current.document,
          blocks: [
            ...current.current.document.blocks,
            {
              type,
              props: { url: result.url, name: result.name, caption: "" },
            },
            { type: "paragraph", content: [] },
          ],
        },
      });
      setEditorKey((n) => n + 1);
      notify.success("File attached.");
    });
  }
  const [editorKey, setEditorKey] = useState(0);
  const journalDate = noteDateLabel(note);
  const tagOptions = tags.length ? (
    tags.map((tag) => {
      const checked = note.tags.some((selected) => selected.id === tag.id);
      return (
        <DropdownMenuCheckboxItem
          key={tag.id}
          checked={checked}
          onSelect={(event) => {
            if (note.tags.length) event.preventDefault();
          }}
          onCheckedChange={(selected) =>
            change({
              tags: selected
                ? [...note.tags, tag]
                : note.tags.filter((item) => item.id !== tag.id),
            })
          }
        >
          <span className="tag-dot" data-color={tag.color} />
          {tag.name}
        </DropdownMenuCheckboxItem>
      );
    })
  ) : (
    <DropdownMenuItem
      onSelect={() => {
        createTagPending.current = true;
      }}
    >
      <TagIcon size={15} />
      Create a tag
    </DropdownMenuItem>
  );
  const restoreActionsFocus = (event: Event) => {
    event.preventDefault();
    noteActionsRef.current?.focus();
  };
  return (
    <section className="note-pane" data-note-id={note.id}>
      {sharing && (
        <PublishDialog
          note={note}
          beforeAction={flush}
          onPublicationChange={setPublication}
          onCloseAutoFocus={restoreActionsFocus}
          onClose={() => setSharing(false)}
        />
      )}
      <Dialog
        open={notePanel !== null}
        onOpenChange={(open) => {
          if (!open) setNotePanel(null);
        }}
      >
        <DialogContent
          className="note-panel-dialog"
          onCloseAutoFocus={restoreActionsFocus}
        >
          <DialogTitle>
            {notePanel === "connections" ? "Related items" : "Note details"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {notePanel === "connections"
              ? "Links, tasks and bookmarks connected to this note."
              : "Dates for this note."}
          </DialogDescription>
          {notePanel === "connections" ? (
            <NoteConnections
              noteId={note.id}
              revision={note.revision}
              onOpenNote={async (id) => {
                const opened = await onNavigateNote(id);
                if (opened) setNotePanel(null);
                return opened;
              }}
              onOpenItem={async (item) => {
                const opened = await onNavigateItem(item);
                if (opened) setNotePanel(null);
                return opened;
              }}
            />
          ) : (
            <dl className="note-details-dates">
              <div>
                <dt>Created</dt>
                <dd>{formatDateTime(note.createdAt)}</dd>
              </div>
              <div>
                <dt>Last edited</dt>
                <dd>{formatDateTime(note.updatedAt)}</dd>
              </div>
            </dl>
          )}
        </DialogContent>
      </Dialog>
      {history && (
        <HistoryDialog
          note={note}
          onClose={() => setHistory(false)}
          onCloseAutoFocus={restoreActionsFocus}
          onRestore={async (id) => {
            if (!(await flush()))
              throw new Error("Save your edits before restoring a version.");
            const restored = await api<Note>(
              `notes/${note.id}/history/${id}/restore`,
              {
                method: "POST",
                body: JSON.stringify({ revision: current.current.revision }),
              },
            );
            onSaved(restored);
            onOpen(restored);
            notify.success(
              "Version restored. Your previous content is kept in history.",
            );
          }}
        />
      )}
      {error && (
        <div className="save-error" role="alert">
          <span>{error} Your edits are still here.</span>
          <div>
            {state !== "conflict" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void flush().then((saved) => {
                    if (!saved) return;
                    requestAnimationFrame(() => {
                      if (document.activeElement === document.body)
                        titleRef.current?.focus({ preventScroll: true });
                    });
                  });
                }}
              >
                Try again
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => void saveCopy()}>
              Save as new note
            </Button>
            {state === "conflict" && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void (async () => {
                    if (
                      await confirm({
                        title: "Discard unsaved edits?",
                        description:
                          "Reloading replaces your local edits with the saved version.",
                        action: "Reload note",
                      })
                    )
                      await action(async () => {
                        savedVersion.current = version.current;
                        onOpen(await api<Note>(`notes/${note.id}`));
                      }, false);
                  })()
                }
              >
                Reload
              </Button>
            )}
          </div>
        </div>
      )}
      {taskLinkError && (
        <div className="writing-inline-error" role="alert">
          <span>{taskLinkError}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Dismiss linked task message"
            onClick={() => {
              setTaskLinkError("");
              noteActionsRef.current?.focus({ preventScroll: true });
            }}
          >
            <X size={15} />
          </Button>
        </div>
      )}
      {note.trashedAt && (
        <div className="trash-banner">
          <span>This note is in trash.</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void toggleTrash()}
          >
            <RotateCcw size={14} />
            Restore
          </Button>
        </div>
      )}
      <div className="note-scroll">
        <div
          className={`writing-layout ${note.journalPeriod && !note.trashedAt ? "is-journal" : ""}`}
          data-mobile-pane={mobileJournalPane}
        >
          <div className="writing-main">
            <div className="writing-surface" data-width={note.editorWidth}>
              <FeedbackOutlet />
              <header className="note-tools">
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="mobile-back"
                    aria-label={backLabel}
                    onClick={onBack}
                  >
                    <ArrowLeft size={18} />
                  </Button>
                </div>
                <div className="flex items-center gap-1">
                  {!note.trashedAt && (
                    <>
                      <span className={`save-status ${state}`} role="status">
                        {state === "saving" ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : state === "saved" && savedConfirmation ? (
                          <Check size={14} aria-hidden="true" />
                        ) : state === "error" || state === "conflict" ? (
                          <AlertCircle size={12} />
                        ) : null}
                        {state === "saved" ? (
                          <span className="sr-only">Saved</span>
                        ) : state === "saving" ? (
                          "Saving…"
                        ) : (
                          "Unsaved"
                        )}
                      </span>
                      {publication && (
                        <span className="note-state-label">
                          <Globe size={14} /> Published
                        </span>
                      )}
                      {note.favorite && (
                        <span className="note-state-label" title="Favorite">
                          <Star
                            size={15}
                            fill="currentColor"
                            aria-hidden="true"
                          />
                          <span className="sr-only">Favorite</span>
                        </span>
                      )}
                    </>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        ref={noteActionsRef}
                        variant="ghost"
                        size="icon"
                        aria-label="Note actions"
                        disabled={taskMutationPending}
                      >
                        <MoreHorizontal size={19} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      onCloseAutoFocus={(event) => {
                        if (createTagPending.current) {
                          event.preventDefault();
                          createTagPending.current = false;
                          onCreateTag(noteActionsRef.current);
                        }
                        if (panelPending.current) {
                          event.preventDefault();
                          setNotePanel(panelPending.current);
                          panelPending.current = null;
                        }
                        if (capturePending.current) {
                          event.preventDefault();
                          capturePending.current = false;
                          noteActionsRef.current?.focus({
                            preventScroll: true,
                          });
                          onCapture();
                        }
                      }}
                    >
                      <DropdownMenuItem
                        onSelect={() => {
                          panelPending.current = "details";
                        }}
                      >
                        <Info size={15} />
                        Note details
                      </DropdownMenuItem>
                      {!note.trashedAt && (
                        <>
                          {!note.tags.length && (
                            <DropdownMenuSub>
                              <DropdownMenuSubTrigger>
                                <TagIcon size={15} />
                                Add tags
                              </DropdownMenuSubTrigger>
                              <DropdownMenuPortal>
                                <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto">
                                  {tagOptions}
                                </DropdownMenuSubContent>
                              </DropdownMenuPortal>
                            </DropdownMenuSub>
                          )}
                          <DropdownMenuItem
                            onSelect={() => {
                              panelPending.current = "connections";
                            }}
                          >
                            <Link2 size={15} />
                            Related items
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              change({ favorite: !note.favorite })
                            }
                          >
                            <Star size={15} />
                            {note.favorite
                              ? "Remove from favorites"
                              : "Add to favorites"}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onSelect={() => uploadRef.current?.click()}
                          >
                            <Paperclip size={15} />
                            Attach a file
                          </DropdownMenuItem>
                          {!journalDate && (
                            <DropdownMenuItem
                              onSelect={() => beginLinkedTask()}
                            >
                              <ListTodo size={15} />
                              Create linked task
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            onSelect={() =>
                              scheduleItem(
                                note.journalPeriod || note.dailyDate
                                  ? "journal"
                                  : "note",
                                note.id,
                                note.title,
                              )
                            }
                          >
                            <ScheduleIcon size={15} />
                            Schedule
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuSub>
                            <DropdownMenuSubTrigger className="note-width-control">
                              <MoveHorizontal size={15} />
                              Page width
                            </DropdownMenuSubTrigger>
                            <DropdownMenuPortal>
                              <DropdownMenuSubContent>
                                <DropdownMenuRadioGroup
                                  value={note.editorWidth}
                                  onValueChange={(value) =>
                                    change({
                                      editorWidth:
                                        value === "wide" ? "wide" : "standard",
                                    })
                                  }
                                >
                                  <DropdownMenuRadioItem value="standard">
                                    <AlignCenter size={15} />
                                    Standard
                                  </DropdownMenuRadioItem>
                                  <DropdownMenuRadioItem value="wide">
                                    <MoveHorizontal size={15} />
                                    Wide
                                  </DropdownMenuRadioItem>
                                </DropdownMenuRadioGroup>
                              </DropdownMenuSubContent>
                            </DropdownMenuPortal>
                          </DropdownMenuSub>
                          <DropdownMenuItem
                            onSelect={() =>
                              void action(async () => setHistory(true))
                            }
                          >
                            <History size={15} />
                            Version history
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onSelect={() =>
                              void action(async () => {
                                publicationRequest.current?.abort();
                                setSharing(true);
                              })
                            }
                          >
                            <Share2 size={15} />
                            Share & publish
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              void action(async () => {
                                const result = await api<Note>(
                                  `notes/${note.id}/duplicate`,
                                  { method: "POST" },
                                );
                                onSaved(result);
                                onOpen(result);
                              })
                            }
                          >
                            <Copy size={15} />
                            Duplicate note
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="note-quick-control"
                            onSelect={() => {
                              capturePending.current = true;
                            }}
                          >
                            <Zap size={15} />
                            Quick capture
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              void action(async () => {
                                if (!tools.current)
                                  throw new Error(
                                    "The editor is still loading.",
                                  );
                                await downloadRequest(
                                  `export/markdown/${note.id}`,
                                  `${note.title || "Untitled"}.zip`,
                                  {
                                    method: "POST",
                                    headers: {
                                      "Content-Type": "application/json",
                                    },
                                    body: JSON.stringify({
                                      markdown: tools.current.markdown(),
                                    }),
                                  },
                                );
                              })
                            }
                          >
                            <Download size={15} />
                            Export Markdown package
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                        </>
                      )}
                      {!note.trashedAt && (
                        <DropdownMenuItem onSelect={() => void toggleTrash()}>
                          <Trash2 size={15} />
                          Move to trash
                        </DropdownMenuItem>
                      )}
                      {note.trashedAt && (
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => void permanentDelete()}
                        >
                          <Trash2 size={15} />
                          Delete permanently
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </header>
              {journalDate && (
                <div className="note-date">
                  <span className="note-kind">
                    <CalendarDays size={14} />
                    Journal · {journalDate}
                  </span>
                </div>
              )}
              <textarea
                ref={titleRef}
                rows={1}
                className="note-title"
                aria-label="Note title"
                value={note.title}
                onChange={(e) =>
                  change({ title: e.target.value.replaceAll("\n", " ") })
                }
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    event.nativeEvent.isComposing ||
                    event.altKey ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.shiftKey ||
                    !tools.current
                  )
                    return;
                  event.preventDefault();
                  tools.current.focusBody();
                }}
                placeholder="Untitled"
                maxLength={300}
                disabled={!!note.trashedAt || taskMutationPending}
              />
              {note.tags.length > 0 && (
                <div className="note-tags">
                  {note.tags.map((tag) => (
                    <span
                      key={tag.id}
                      className="tag-chip"
                      data-color={
                        tags.find((item) => item.id === tag.id)?.color ||
                        tag.color
                      }
                    >
                      <span
                        className="tag-dot"
                        data-color={
                          tags.find((item) => item.id === tag.id)?.color ||
                          tag.color
                        }
                      />
                      <span className="tag-chip-label">{tag.name}</span>
                      {!note.trashedAt && (
                        <button
                          aria-label={`Remove ${tag.name} tag`}
                          disabled={taskMutationPending}
                          onClick={() =>
                            change({
                              tags: note.tags.filter((t) => t.id !== tag.id),
                            })
                          }
                        >
                          <X size={11} />
                        </button>
                      )}
                    </span>
                  ))}
                  {!note.trashedAt && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          className="add-tag"
                          disabled={taskMutationPending}
                        >
                          <TagIcon size={13} />
                          Manage tags
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        {tagOptions}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              )}
              {taskDraft && (
                <form
                  className="writing-task-compose"
                  onSubmit={(event) => void createLinkedTask(event)}
                >
                  <div className="writing-task-compose-field">
                    <Label htmlFor="linked-task-title">Task title</Label>
                    <Input
                      ref={taskTitleRef}
                      id="linked-task-title"
                      value={taskDraft.title}
                      onChange={(event) =>
                        setTaskDraft({
                          ...taskDraft,
                          title: event.target.value,
                          idempotencyKey:
                            taskDraft.title === event.target.value
                              ? taskDraft.idempotencyKey
                              : crypto.randomUUID(),
                        })
                      }
                      maxLength={300}
                      required
                      disabled={taskMutationPending}
                      aria-describedby="linked-task-help"
                    />
                    <p id="linked-task-help">
                      The selected text stays in the note and links to this
                      task.
                    </p>
                  </div>
                  <div className="writing-task-compose-actions">
                    <Button
                      type="submit"
                      disabled={taskMutationPending || !taskDraft.title.trim()}
                    >
                      {taskMutationPending && (
                        <Loader2 size={14} className="animate-spin" />
                      )}
                      Create task
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={taskMutationPending}
                      onClick={() => setTaskDraft(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              )}
              <Editor
                key={editorKey}
                document={note.document}
                focusTerms={focusTerms}
                noteId={note.id}
                onChange={(document) => change({ document })}
                onTools={setTools}
                editable={!note.trashedAt && !taskMutationPending}
                onOpenNote={onNavigateNote}
                taskLinkActions={taskLinkActions}
                onCreateLinkedTask={journalDate ? undefined : beginLinkedTask}
              />
            </div>
          </div>
          {note.journalPeriod && !note.trashedAt && (
            <JournalReview
              noteId={note.id}
              date={note.journalPeriodStart || note.dailyDate || localDate()}
              period={note.journalPeriod}
              onOpenNote={onNavigateNote}
              onOpenItem={onNavigateItem}
              mobilePane={mobileJournalPane}
              onMobilePaneChange={setMobileJournalPane}
            />
          )}
        </div>
      </div>
      <input
        ref={uploadRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void upload(file);
          e.target.value = "";
        }}
      />
    </section>
  );
}
