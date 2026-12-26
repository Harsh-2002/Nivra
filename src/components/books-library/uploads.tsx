"use client";

import { useRef, useState } from "react";
import { ApiError, unreachable } from "@/lib/client";
import {
  isPageUpload,
  uploadArtifactFile,
  uploadConfirmationUnknown,
} from "@/lib/artifacts-client";
import { isPageFile, pagePath } from "@/lib/pages";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";

type Destination = "books" | "pages";
type UploadState =
  | { status: "ready" }
  | { status: "uploading"; percent: number | null }
  | { status: "failed"; message: string; checkSaved?: boolean }
  | { status: "done"; pageUrl?: string; message?: string };

type UploadEntry = {
  id: number;
  filename: string;
  file?: File;
  isHtml: boolean;
  destination: Destination;
  state: UploadState;
};

function uploadBookFile(file: File, onProgress: (percent: number) => void) {
  const body = new FormData();
  body.append("file", file);

  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
        return;
      }
      const message = (request.response as { error?: unknown } | null)?.error;
      reject(
        new ApiError(
          typeof message === "string" && message
            ? message
            : request.status === 413
              ? "This file exceeds the upload limit."
              : "This file couldn’t be added to Books.",
          request.status,
        ),
      );
    });
    request.addEventListener("error", () =>
      reject(new ApiError(unreachable, 0)),
    );
    request.addEventListener("timeout", () =>
      reject(new ApiError("The upload timed out. Try again.", 0)),
    );
    request.open("POST", "/api/v1/books");
    request.timeout = 5 * 60 * 1000;
    request.responseType = "json";
    request.send(body);
  });
}

export function useBookUploads(onBooksAdded: () => void) {
  const [entries, setEntries] = useState<UploadEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const running = useRef(false);
  const nextId = useRef(0);

  function queue(files: FileList) {
    const added = Array.from(files, (file): UploadEntry => {
      const isHtml = isPageFile(file);
      return {
        id: nextId.current++,
        filename: file.name,
        file,
        destination: isHtml ? "pages" : "books",
        isHtml,
        state: { status: "ready" },
      };
    });
    if (added.length) {
      setEntries((previous) => [...previous, ...added]);
      setNotice(
        `${added.length} ${added.length === 1 ? "file" : "files"} ready.`,
      );
    }
  }

  function update(id: number, change: Partial<UploadEntry>) {
    setEntries((previous) =>
      previous.map((entry) =>
        entry.id === id ? { ...entry, ...change } : entry,
      ),
    );
  }

  async function upload(batch: UploadEntry[]) {
    if (running.current || !batch.length) return;
    running.current = true;
    setBusy(true);
    let added = 0;
    let failed = 0;
    try {
      for (const { id, isHtml, file, destination, filename } of batch) {
        if (!file) continue;
        setNotice(`Uploading ${filename}.`);
        update(id, { state: { status: "uploading", percent: null } });
        let pairedUpload = false;
        try {
          pairedUpload =
            destination === "pages" || (!isHtml && (await isPageUpload(file)));
          if (pairedUpload) {
            const saved = await uploadArtifactFile(file);
            update(id, {
              file: undefined,
              state: saved.page
                ? { status: "done", pageUrl: pagePath(saved.page.id) }
                : {
                    status: "done",
                    message: `Original saved to Artifacts. ${saved.pageError ?? "No Page was created."}`,
                  },
            });
          } else {
            await uploadBookFile(file, (percent) =>
              update(id, { state: { status: "uploading", percent } }),
            );
            update(id, { file: undefined, state: { status: "done" } });
            added++;
          }
        } catch (error) {
          failed++;
          const checkSaved = pairedUpload && uploadConfirmationUnknown(error);
          update(id, {
            state: {
              status: "failed",
              checkSaved,
              message: checkSaved
                ? "Couldn’t confirm the save. Check Artifacts and Pages before trying again."
                : error instanceof Error
                  ? error.message
                  : "Upload failed.",
            },
          });
        }
      }
    } finally {
      running.current = false;
      setBusy(false);
      if (added) onBooksAdded();
      setNotice(
        `Upload complete. ${batch.length - failed} added${failed ? `, ${failed} failed` : ""}.`,
      );
    }
  }

  return {
    entries,
    busy,
    notice,
    queue,
    upload,
    update,
    remove(id: number) {
      if (!running.current) {
        setEntries((previous) => previous.filter((entry) => entry.id !== id));
      }
    },
    clearFinished() {
      setEntries((previous) =>
        previous.filter((entry) => entry.state.status !== "done"),
      );
    },
  };
}

export function BookUploadQueue({
  uploads,
  onClear,
}: {
  uploads: ReturnType<typeof useBookUploads>;
  onClear: () => void;
}) {
  if (!uploads.entries.length) return null;
  const ready = uploads.entries.filter(
    (entry) => entry.state.status === "ready",
  );
  const finished = uploads.entries.some(
    (entry) => entry.state.status === "done",
  );

  return (
    <section aria-labelledby="books-uploads-heading" className="books-uploads">
      <div className="books-uploads-heading">
        <h2 id="books-uploads-heading">Uploads</h2>
        {finished && !uploads.busy && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              uploads.clearFinished();
              onClear();
            }}
          >
            Clear finished
          </Button>
        )}
      </div>
      <ul className="books-upload-list">
        {uploads.entries.map((entry) => {
          const state = entry.state;
          const pending = state.status === "ready" || state.status === "failed";
          return (
            <li key={entry.id} className="books-upload-entry">
              <div className="books-upload-info">
                <p className="books-upload-filename">{entry.filename}</p>
                {entry.isHtml && pending && (
                  <>
                    <label className="books-checkbox">
                      <Checkbox
                        checked={entry.destination === "books"}
                        disabled={uploads.busy}
                        onCheckedChange={(checked) =>
                          uploads.update(entry.id, {
                            destination: checked === true ? "books" : "pages",
                          })
                        }
                      />
                      <span>Add to Books as a reading document</span>
                    </label>
                    <p className="books-meta">
                      {entry.destination === "pages"
                        ? "Destination: Pages and Artifacts"
                        : "Destination: Books (sanitized HTML)"}
                    </p>
                  </>
                )}
                {state.status === "uploading" && (
                  <div className="books-upload-progress">
                    <progress
                      aria-label={`Upload progress for ${entry.filename}`}
                      max={100}
                      value={state.percent ?? undefined}
                    />
                    <span>
                      {state.percent === 100
                        ? "Processing…"
                        : state.percent === null
                          ? "Uploading…"
                          : `${state.percent}%`}
                    </span>
                  </div>
                )}
                {state.status === "failed" && (
                  <p className="books-error">{state.message}</p>
                )}
                {state.status === "done" &&
                  (state.pageUrl ? (
                    <a
                      className="books-page-link"
                      href={state.pageUrl}
                      aria-label={`Open ${entry.filename} in Pages`}
                    >
                      Open in Pages
                    </a>
                  ) : (
                    <p className="books-meta">
                      {state.message ?? "Added to Books"}
                    </p>
                  ))}
              </div>
              {pending && (
                <div className="books-upload-actions">
                  {state.status === "failed" && !state.checkSaved && (
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={`Retry ${entry.filename}`}
                      disabled={uploads.busy}
                      onClick={() => void uploads.upload([entry])}
                    >
                      Retry
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`Remove ${entry.filename} from uploads`}
                    disabled={uploads.busy}
                    onClick={() => {
                      uploads.remove(entry.id);
                      onClear();
                    }}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {ready.length > 0 && (
        <Button
          type="button"
          aria-disabled={uploads.busy}
          onClick={() => void uploads.upload(ready)}
        >
          Upload {ready.length} {ready.length === 1 ? "file" : "files"}
        </Button>
      )}
    </section>
  );
}
