"use client";

import {
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Code2,
  Link2,
  Maximize,
  Minimize,
  Play,
  Plus,
  RotateCw,
  Upload,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { api } from "@/lib/client";
import { useCompletion } from "@/lib/completion-client";
import { formatDay } from "@/lib/dates";
import {
  isPageUpload,
  uploadArtifactFile,
  uploadConfirmationUnknown,
} from "@/lib/artifacts-client";
import {
  createPageInput,
  maxPageBytes,
  pageHtml,
  pagePath,
  type PageDetail,
  type PageSummary,
  type PagesResult,
} from "@/lib/pages";
import dynamic from "next/dynamic";
import { useConfirm } from "./confirm-provider";
import { LoadingState } from "./loading-state";
import { SectionHeading } from "./section-heading";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Textarea } from "./ui/textarea";

const openPageEvent = "nivra:pages-route";
const SourceEditor = dynamic(
  () => import("./page-source").then((module) => module.PageSource),
  {
    ssr: false,
    loading: ({ error }) => (
      <p className="pages-source" role={error ? "alert" : "status"}>
        {error
          ? "The code editor couldn’t load. Switch to Plain text to keep editing."
          : "Loading editor…"}
      </p>
    ),
  },
);
const newPage = { title: "", html: "" };
type Draft = { title: string; html: string; id?: string; revision?: number };

function subscribe(listener: () => void) {
  window.addEventListener(openPageEvent, listener);
  return () => window.removeEventListener(openPageEvent, listener);
}
function pageId() {
  return new URLSearchParams(window.location.search).get("page") ?? "";
}
function navigate(path: string, replace = false) {
  if (replace) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
  window.dispatchEvent(new Event("nivra:route-updated"));
  window.dispatchEvent(new Event(openPageEvent));
}

export function PagesPanel({
  onNavigation,
  registerGuard,
}: {
  onNavigation: () => void;
  registerGuard: (guard: () => Promise<boolean>) => void;
}) {
  const selectedId = useSyncExternalStore(subscribe, pageId, () => "");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [initial, setInitial] = useState<Draft>(newPage);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(0);
  const pending = useRef(false);
  const titleField = useRef<HTMLInputElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const catalogScroll = useRef(0);
  const restoreFocus = useRef<string | null>(null);
  const takeReturnFocus = useCallback(() => {
    const id = restoreFocus.current;
    restoreFocus.current = null;
    return id;
  }, []);
  const createButton = useRef<HTMLButtonElement>(null);
  const confirm = useConfirm();
  const dirty =
    draft !== null &&
    (draft.title !== initial.title || draft.html !== initial.html);
  const hasDraft = draft !== null;

  async function guard() {
    if (pending.current) return false;
    return (
      !dirty ||
      (await confirm({
        title: "Discard page edits?",
        description: "Your changes to this page haven’t been saved.",
        action: "Discard edits",
      }))
    );
  }
  useEffect(() => {
    registerGuard(async () => {
      const allowed = await guard();
      if (allowed) setDraft(null);
      return allowed;
    });
    return () => registerGuard(async () => true);
  });
  useEffect(() => {
    if (!dirty && !saving) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saving]);
  useEffect(() => {
    if (panel.current)
      panel.current.scrollTop =
        selectedId || hasDraft ? 0 : catalogScroll.current;
    if (selectedId) restoreFocus.current = selectedId;
    if (hasDraft) titleField.current?.focus({ preventScroll: true });
    else if (selectedId) backButton.current?.focus({ preventScroll: true });
  }, [selectedId, hasDraft]);

  function start() {
    if (pending.current) return;
    catalogScroll.current = panel.current?.scrollTop ?? 0;
    setInitial(newPage);
    setDraft(newPage);
    setError("");
    setNotice("");
  }

  async function upload(files: File[]) {
    if (!files.length || pending.current) return;
    pending.current = true;
    setUploading(true);
    setError("");
    setNotice("");
    const created: PageSummary[] = [];
    const failures: string[] = [];
    try {
      for (const file of files) {
        try {
          if (!(await isPageUpload(file)))
            throw new Error("Choose an HTML file.");
          const saved = await uploadArtifactFile(file);
          if (saved.page) created.push(saved.page);
          else
            failures.push(
              `${file.name}: Original saved to Artifacts. ${saved.pageError ?? "No Page was created."}`,
            );
        } catch (failure) {
          failures.push(
            `${file.name}: ${
              uploadConfirmationUnknown(failure)
                ? "Couldn’t confirm the save. Check Artifacts and Pages before trying again."
                : (failure as Error).message
            }`,
          );
        }
      }
      if (created.length) {
        setVersion((value) => value + 1);
        setNotice(
          created.length === 1
            ? "Page uploaded."
            : `${created.length} pages uploaded.`,
        );
      }
      if (created.length === 1 && !failures.length)
        navigate(pagePath(created[0].id));
      if (failures.length) setError(failures.join("\n"));
    } finally {
      pending.current = false;
      setUploading(false);
    }
  }

  async function edit(page: PageSummary) {
    if (pending.current) return;
    pending.current = true;
    setEditing(true);
    setError("");
    try {
      const current = await api<PageDetail>(`pages/${page.id}?source=1`);
      const next = {
        id: current.id,
        revision: current.revision,
        title: current.title,
        html: current.html ?? "",
      };
      setInitial(next);
      setDraft(next);
      setNotice("");
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setEditing(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || pending.current) return;
    const checked = createPageInput.safeParse({
      title: draft.title,
      html: draft.html,
    });
    if (!checked.success) {
      setError(checked.error.issues[0].message);
      return;
    }
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const page = await api<PageSummary>(
        draft.id ? `pages/${draft.id}` : "pages",
        {
          method: draft.id ? "PATCH" : "POST",
          body: JSON.stringify(
            draft.id
              ? { ...checked.data, revision: draft.revision }
              : checked.data,
          ),
        },
      );
      setDraft(null);
      setNotice("Page saved.");
      setVersion((value) => value + 1);
      if (!draft.id) navigate(pagePath(page.id));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  async function remove(page: PageSummary) {
    if (pending.current) return;
    const allowed = await confirm({
      title: "Delete page?",
      description: `“${page.title}” and its source will be permanently deleted.`,
      action: "Delete page",
    });
    if (!allowed || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await api(`pages/${page.id}`, {
        method: "DELETE",
        body: JSON.stringify({ revision: page.revision }),
      });
      navigate("/pages", true);
      setNotice("Page deleted.");
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  async function changePublication(page: PageDetail, publish: boolean) {
    if (pending.current) return;
    const allowed = await confirm(
      publish
        ? {
            title: page.publication
              ? "Update the public page?"
              : "Publish this page?",
            description:
              "Anyone with the public link can open this saved version without signing in. Later edits stay private until you update the public page.",
            action: page.publication ? "Update public page" : "Publish page",
          }
        : {
            title: "Stop sharing this page?",
            description:
              "The public link will stop working. Your private page will still be available.",
            action: "Unpublish page",
          },
    );
    if (!allowed || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const updated = await api<PageDetail>(`pages/${page.id}/publication`, {
        method: publish ? "POST" : "DELETE",
        body: JSON.stringify({ revision: page.revision }),
      });
      setNotice(publish ? "Public page is ready." : "Public link revoked.");
      return updated;
    } catch (error) {
      setError((error as Error).message);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setNotice(
        url.includes("/share/")
          ? "Public link copied."
          : "Private link copied.",
      );
      setError("");
    } catch {
      setError(
        "Couldn’t copy the link. Open it to copy it from the address bar.",
      );
    }
  }

  const returnToLibrary = () => {
    restoreFocus.current = selectedId;
    navigate("/pages");
    setNotice("");
    setError("");
  };

  return (
    <section ref={panel} className="tasks-panel pages-panel">
      <div
        className={`section-content pages-content ${hasDraft || selectedId ? "pages-workbench" : ""}`}
      >
        <SectionHeading
          title="Pages"
          description={
            hasDraft || selectedId
              ? ""
              : "Websites, diagrams and tools you can open from a link."
          }
          onNavigation={onNavigation}
        />
        {error && (
          <p className="pages-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="pages-status" role="status">
            {notice}
          </p>
        )}
        {draft ? (
          <PageEditor
            draft={draft}
            initial={initial}
            dirty={dirty}
            saving={saving}
            titleField={titleField}
            onChange={setDraft}
            onSave={save}
            onCancel={() => {
              void guard().then((allowed) => {
                if (!allowed) return;
                setDraft(null);
                setError("");
                if (!selectedId)
                  requestAnimationFrame(() => createButton.current?.focus());
              });
            }}
          />
        ) : selectedId ? (
          <PageViewer
            key={`${selectedId}:${version}`}
            id={selectedId}
            backButton={backButton}
            onBack={returnToLibrary}
            onEdit={edit}
            onDelete={remove}
            onPublication={changePublication}
            busy={saving || editing}
            onCopy={copy}
          />
        ) : null}
        <div className="pages-catalog" hidden={hasDraft || !!selectedId}>
          <PageLibrary
            active={!hasDraft && !selectedId}
            uploading={uploading}
            version={version}
            onUpload={upload}
            createButton={createButton}
            onCreate={start}
            takeReturnFocus={takeReturnFocus}
            onOpen={(id) => {
              catalogScroll.current = panel.current?.scrollTop ?? 0;
              setNotice("");
              setError("");
              navigate(pagePath(id));
            }}
          />
        </div>
      </div>
    </section>
  );
}

function PageEditor({
  draft,
  initial,
  dirty,
  saving,
  titleField,
  onChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  initial: Draft;
  dirty: boolean;
  saving: boolean;
  titleField: React.RefObject<HTMLInputElement | null>;
  onChange: (draft: Draft) => void;
  onSave: (event: FormEvent) => void;
  onCancel: () => void;
}) {
  const frameName = `page-preview-${useId()}`;
  const [mode, setMode] = useState<"code" | "preview">("code");
  const [previewOpened, setPreviewOpened] = useState(false);
  const [plain, setPlain] = useState(false);
  const [run, setRun] = useState<{ source: string; version: number }>();
  const [previewError, setPreviewError] = useState("");
  const previewForm = useRef<HTMLFormElement>(null);
  const previewSource = useRef<HTMLInputElement>(null);
  const lastRun = useRef<typeof run>(undefined);
  const codePane = useRef<HTMLDivElement>(null);
  const previewPane = useRef<HTMLDivElement>(null);
  const source = run?.source ?? (initial.id ? initial.html : undefined);
  const selectedPreview =
    source === draft.html ? "Up to date" : "Changes to run";

  useEffect(() => {
    if (!run || run === lastRun.current || !previewSource.current) return;
    lastRun.current = run;
    previewSource.current.value = JSON.stringify(run.source);
    previewForm.current?.requestSubmit();
    previewSource.current.value = "";
  }, [run]);

  function show(next: "code" | "preview") {
    if (next === "preview") setPreviewOpened(true);
    setMode(next);
    requestAnimationFrame(() => {
      const target = next === "code" ? codePane.current : previewPane.current;
      if (target?.getClientRects().length)
        target.focus({ preventScroll: true });
    });
  }

  function runPreview() {
    const parsed = pageHtml.safeParse(draft.html);
    if (!parsed.success) {
      setPreviewError(parsed.error.issues[0].message);
      return;
    }
    setPreviewError("");
    setRun((previous) => ({
      source: parsed.data,
      version: (previous?.version ?? 0) + 1,
    }));
    show("preview");
  }

  return (
    <>
      <form
        className="pages-editor"
        onSubmit={onSave}
        onKeyDown={(event) => {
          if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
          if (event.key === "Enter" && !saving) {
            event.preventDefault();
            runPreview();
          }
          if (event.key.toLowerCase() === "s") {
            event.preventDefault();
            event.currentTarget.requestSubmit();
          }
        }}
      >
        <div className="pages-editor-heading">
          <h2>{draft.id ? "Edit page" : "New page"}</h2>
          <div className="pages-actions">
            {dirty && <span className="pages-meta">Unsaved edits</span>}
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={onCancel}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving}
              aria-keyshortcuts="Control+S Meta+S"
            >
              {saving ? "Saving…" : "Save page"}
            </Button>
          </div>
        </div>
        <div className="pages-title-field">
          <Label htmlFor="page-title">Title</Label>
          <Input
            id="page-title"
            ref={titleField}
            required
            maxLength={200}
            readOnly={saving}
            value={draft.title}
            onChange={(event) =>
              onChange({ ...draft, title: event.target.value })
            }
          />
        </div>
        <div className="pages-editor-tools">
          <div
            className="pages-mode pages-actions"
            role="group"
            aria-label="Page editor view"
          >
            <Button
              type="button"
              variant="ghost"
              aria-pressed={mode === "code"}
              onClick={() => show("code")}
            >
              Code
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-pressed={mode === "preview"}
              onClick={() => show("preview")}
            >
              Preview
            </Button>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={runPreview}
            disabled={saving}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            <Play size={16} aria-hidden="true" /> Run preview
          </Button>
        </div>
        {previewError && (
          <p className="pages-error" role="alert">
            {previewError}
          </p>
        )}
        <div className="pages-edit-view" data-mode={mode}>
          <div
            className="pages-code-pane"
            ref={codePane}
            tabIndex={-1}
            role="region"
            aria-label="Code"
          >
            <div className="pages-pane-bar">
              <h3>HTML source</h3>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={plain}
                onClick={() => setPlain(!plain)}
              >
                Plain text
              </Button>
            </div>
            {plain ? (
              <Textarea
                className="pages-plain-source"
                aria-label="HTML source"
                aria-describedby="page-source-help"
                spellCheck={false}
                autoCapitalize="off"
                readOnly={saving}
                value={draft.html}
                onChange={(event) =>
                  onChange({ ...draft, html: event.target.value })
                }
              />
            ) : (
              <SourceEditor
                value={draft.html}
                readOnly={saving}
                onChange={(html) => onChange({ ...draft, html })}
              />
            )}
            <p id="page-source-help" className="pages-meta">
              One HTML document with embedded CSS and JavaScript · up to{" "}
              {maxPageBytes / 1024 / 1024} MiB
            </p>
          </div>
          <div
            className="pages-draft-pane"
            ref={previewPane}
            tabIndex={-1}
            role="region"
            aria-label="Draft preview"
          >
            <div className="pages-pane-bar">
              <h3>Draft preview</h3>
              {source !== undefined && (
                <span className="pages-meta">{selectedPreview}</span>
              )}
            </div>
            {source !== undefined && previewOpened ? (
              <iframe
                key={run?.version}
                name={frameName}
                title="Draft page preview"
                src={
                  !run && initial.id
                    ? `/api/v1/pages/${initial.id}/frame`
                    : undefined
                }
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="pages-draft-placeholder">
                <p>Run your HTML to try it here before saving.</p>
              </div>
            )}
            <p className="pages-meta">
              External resources and network requests are blocked.
            </p>
          </div>
        </div>
      </form>
      <form
        hidden
        ref={previewForm}
        method="post"
        action="/api/pages/draft/frame"
        target={frameName}
        encType="text/plain"
      >
        <input type="hidden" name="source" ref={previewSource} />
      </form>
    </>
  );
}

function PageLibrary({
  active,
  uploading,
  version,
  onUpload,
  createButton,
  onCreate,
  onOpen,
  takeReturnFocus,
}: {
  active: boolean;
  uploading: boolean;
  version: number;
  onUpload: (files: File[]) => Promise<void>;
  createButton: React.RefObject<HTMLButtonElement | null>;
  onCreate: () => void;
  onOpen: (id: string) => void;
  takeReturnFocus: () => string | null;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState({ q: "", offset: 0, retry: 0 });
  const [result, setResult] = useState<{
    filter: typeof filter;
    data?: PagesResult;
    error?: string;
  }>();
  const list = useRef<HTMLUListElement>(null);
  const uploadField = useRef<HTMLInputElement>(null);
  const current = result?.filter === filter ? result : undefined;
  useCompletion("content", (event) => {
    if (!event.kind || event.status === "pages")
      setFilter((value) => ({ ...value, retry: value.retry + 1 }));
  });
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const query = new URLSearchParams({
      q: filter.q,
      offset: String(filter.offset),
    });
    void api<PagesResult>(`pages?${query}`, { signal: controller.signal }).then(
      (data) => setResult({ filter, data }),
      (error: Error) => {
        if (!controller.signal.aborted)
          setResult({ filter, error: error.message });
      },
    );
    return () => controller.abort();
  }, [active, filter, version]);
  useEffect(() => {
    if (!active || !current?.data) return;
    const id = takeReturnFocus();
    if (!id) return;
    const target = list.current?.querySelector<HTMLElement>(
      `[data-page-id="${CSS.escape(id)}"]`,
    );
    (target ?? createButton.current)?.focus({ preventScroll: true });
  }, [active, current, createButton, takeReturnFocus]);

  return (
    <>
      <div className="pages-toolbar">
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            setFilter({ q: search.trim(), offset: 0, retry: 0 });
          }}
        >
          <Input
            aria-label="Search pages"
            placeholder="Search pages…"
            value={search}
            maxLength={200}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        <div className="pages-actions">
          <Button
            variant="outline"
            onClick={() => uploadField.current?.click()}
            disabled={uploading}
          >
            <Upload size={16} aria-hidden="true" />{" "}
            {uploading ? "Uploading…" : "Upload HTML"}
          </Button>
          <Button ref={createButton} onClick={onCreate} disabled={uploading}>
            <Plus size={16} />
            New page
          </Button>
        </div>
        <input
          ref={uploadField}
          type="file"
          accept=".html,.htm,.xhtml,text/html,application/xhtml+xml"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            void onUpload(files);
          }}
        />
      </div>
      <div
        className="pages-upload-zone"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files"))
            event.preventDefault();
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          void onUpload(Array.from(event.dataTransfer.files));
        }}
      >
        Drop self-contained HTML files here to create private Pages.
      </div>
      {!current ? (
        <LoadingState kind="notes" label="Loading pages" />
      ) : current.error ? (
        <div className="pages-empty">
          <p role="alert">{current.error}</p>
          <Button
            variant="outline"
            onClick={() => setFilter({ ...filter, retry: filter.retry + 1 })}
          >
            Try again
          </Button>
        </div>
      ) : current.data?.items.length ? (
        <>
          <p className="pages-catalog-count pages-meta" role="status">
            {current.data.total === 1
              ? "1 page"
              : `${current.data.total} pages`}
            {filter.q ? " found" : ""}
          </p>
          <ul ref={list} className="pages-list" aria-label="Saved pages">
            {current.data.items.map((page) => (
              <li key={page.id}>
                <button
                  type="button"
                  data-page-id={page.id}
                  onClick={() => onOpen(page.id)}
                >
                  <Code2 size={19} aria-hidden="true" />
                  <span>
                    <strong>{page.title}</strong>
                    <small>Updated {formatDay(page.updatedAt)}</small>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className="pages-empty">
          <Code2 size={24} aria-hidden="true" />
          <h2>{filter.q ? "No matching pages" : "No pages yet"}</h2>
          <p>
            {filter.q
              ? "Try a different title."
              : "Start with a diagram, a calculator, or a website you’ve already built. Paste the HTML or ask a connected agent to create a page."}
          </p>
        </div>
      )}
      {current?.data &&
        (filter.offset > 0 || current.data.nextOffset !== null) && (
          <div className="pages-actions">
            <Button
              variant="outline"
              disabled={!filter.offset}
              onClick={() =>
                setFilter({
                  ...filter,
                  offset: Math.max(0, filter.offset - 24),
                })
              }
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={current.data.nextOffset === null}
              onClick={() =>
                setFilter({
                  ...filter,
                  offset: current.data?.nextOffset ?? filter.offset,
                })
              }
            >
              Next
            </Button>
          </div>
        )}
    </>
  );
}

function PageViewer({
  id,
  backButton,
  busy,
  onBack,
  onEdit,
  onCopy,
  onDelete,
  onPublication,
}: {
  id: string;
  backButton: React.RefObject<HTMLButtonElement | null>;
  busy: boolean;
  onBack: () => void;
  onEdit: (page: PageSummary) => void;
  onCopy: (url: string) => void;
  onDelete: (page: PageSummary) => void;
  onPublication: (
    page: PageDetail,
    publish: boolean,
  ) => Promise<PageDetail | undefined>;
}) {
  const [page, setPage] = useState<PageDetail>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [width, setWidth] = useState("full");
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [immersive, setImmersive] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const enterFullscreen = useRef<HTMLButtonElement>(null);
  const exitFullscreen = useRef<HTMLButtonElement>(null);
  const wasFullscreen = useRef(false);
  const previewId = error ? undefined : page?.id;

  function openFullscreen() {
    setImmersive(true);
    if (document.fullscreenEnabled)
      void stage.current?.requestFullscreen?.().catch(() => {});
  }

  function closeFullscreen() {
    if (document.fullscreenElement === stage.current) {
      void document.exitFullscreen().catch(() => {});
    } else {
      setImmersive(false);
    }
  }

  useEffect(() => {
    const changed = () => {
      if (stage.current && document.fullscreenElement === stage.current) {
        wasFullscreen.current = true;
      } else if (wasFullscreen.current) {
        wasFullscreen.current = false;
        setImmersive(false);
      }
    };
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  useEffect(() => {
    const preview = stage.current;
    if (!immersive || !preview) return;
    const enter = enterFullscreen.current;
    // Keep the iframe mounted while making the rest of the workspace inert.
    const hidden: HTMLElement[] = [];
    for (
      let branch: HTMLElement = preview;
      branch.parentElement && branch !== document.body;
      branch = branch.parentElement
    ) {
      for (const sibling of branch.parentElement.children) {
        if (
          sibling !== branch &&
          sibling instanceof HTMLElement &&
          !sibling.inert
        ) {
          sibling.setAttribute("inert", "");
          hidden.push(sibling);
        }
      }
    }
    exitFullscreen.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && document.fullscreenElement !== preview)
        setImmersive(false);
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      for (const element of hidden) element.removeAttribute("inert");
      requestAnimationFrame(() => enter?.focus({ preventScroll: true }));
    };
  }, [immersive, previewId]);
  useCompletion("content", (event) => {
    if (!event.kind || (event.status === "pages" && event.target === id))
      setRetry((value) => value + 1);
  });
  useEffect(() => {
    const controller = new AbortController();
    void api<PageDetail>(`pages/${encodeURIComponent(id)}`, {
      signal: controller.signal,
    }).then(
      (value) => {
        if (!controller.signal.aborted) {
          setPage(value);
          setError("");
        }
      },
      (error: Error) => {
        if (!controller.signal.aborted) {
          setError(error.message);
          setImmersive(false);
        }
      },
    );
    return () => controller.abort();
  }, [id, retry]);

  return (
    <div className="pages-viewer">
      <div className="pages-viewer-heading">
        <Button
          ref={backButton}
          variant="ghost"
          onClick={onBack}
          disabled={busy}
        >
          <ArrowLeft size={16} />
          All pages
        </Button>
        {page && (
          <div className="pages-actions">
            <Button
              className="pages-private-link"
              variant="outline"
              aria-label="Copy private link"
              title="Copy private link"
              onClick={() => onCopy(page.url)}
            >
              <Link2 size={16} aria-hidden="true" />
              <span>Copy private link</span>
            </Button>
            <Button
              variant="outline"
              onClick={() => onEdit(page)}
              disabled={busy}
            >
              <Code2 size={16} />
              Edit HTML
            </Button>
          </div>
        )}
      </div>
      {error ? (
        <div className="pages-empty">
          <p role="alert">{error}</p>
          <Button
            variant="outline"
            onClick={() => {
              setError("");
              setRetry((value) => value + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : !page ? (
        <LoadingState kind="notes" label="Opening page" />
      ) : (
        <>
          <div className="pages-viewer-info">
            <div>
              <h2>{page.title}</h2>
              <p>Private preview · Updated {formatDay(page.updatedAt)}</p>
            </div>
            <div
              className="pages-actions"
              role="group"
              aria-label="Preview controls"
            >
              <Select value={width} onValueChange={setWidth}>
                <SelectTrigger aria-label="Preview width">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">Full width</SelectItem>
                  <SelectItem value="tablet">Tablet</SelectItem>
                  <SelectItem value="phone">Phone</SelectItem>
                </SelectContent>
              </Select>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Reload preview"
                onClick={() => setPreviewAttempt((value) => value + 1)}
              >
                <RotateCw size={16} aria-hidden="true" />
              </Button>
              <Button
                ref={enterFullscreen}
                variant="outline"
                onClick={openFullscreen}
              >
                <Maximize size={16} aria-hidden="true" />
                Full screen
              </Button>
            </div>
          </div>
          <div
            ref={stage}
            className="pages-stage"
            data-width={width}
            data-immersive={immersive || undefined}
            role={immersive ? "dialog" : undefined}
            aria-modal={immersive || undefined}
            aria-label={immersive ? "Full screen page preview" : undefined}
          >
            {immersive && (
              <div className="pages-immersive-bar">
                <span>{page.title}</span>
                <Button
                  ref={exitFullscreen}
                  variant="ghost"
                  onClick={closeFullscreen}
                >
                  <Minimize size={16} aria-hidden="true" />
                  Exit full screen
                </Button>
              </div>
            )}
            <iframe
              key={`${page.revision}:${previewAttempt}`}
              title={page.title}
              src={`/api/v1/pages/${page.id}/frame`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
            />
          </div>
          <section className="pages-publication" aria-label="Publication">
            <div>
              <h3>{page.publication ? "Public page" : "Not published"}</h3>
              <p>
                {page.publication
                  ? page.publication.revision === page.revision
                    ? "Anyone with the public link can view this page."
                    : "This preview has newer edits than the public page."
                  : "Publish a saved version to share it without sign-in."}
              </p>
            </div>
            <div className="pages-actions">
              {page.publication && (
                <>
                  <Button variant="outline" asChild>
                    <a
                      href={page.publication.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open public page <ArrowUpRight size={16} />
                    </a>
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      page.publication && onCopy(page.publication.url)
                    }
                  >
                    Copy public link
                  </Button>
                </>
              )}
              {page.publication?.revision !== page.revision && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    void onPublication(page, true).then((updated) => {
                      if (updated) setPage(updated);
                    });
                  }}
                >
                  {page.publication ? "Update public page" : "Publish"}
                </Button>
              )}
              {page.publication && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    void onPublication(page, false).then((updated) => {
                      if (updated) setPage(updated);
                    });
                  }}
                >
                  Unpublish
                </Button>
              )}
            </div>
          </section>
          <footer className="pages-viewer-footer">
            <Button
              variant="ghost"
              onClick={() => onDelete(page)}
              disabled={busy}
            >
              Delete page
            </Button>
          </footer>
        </>
      )}
    </div>
  );
}
