"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BookProgress } from "@/lib/books";
import { api } from "@/lib/client";

export function useReadingProgress(path: string, initial: BookProgress | null) {
  const saved = useRef<BookProgress | null>(initial);
  const pending = useRef<BookProgress | null>(null);
  const writing = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [failed, setFailed] = useState(false);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    while (writing.current || pending.current) {
      if (writing.current) {
        if (!(await writing.current)) return false;
        continue;
      }

      const progress = pending.current!;
      pending.current = null;
      if (
        saved.current?.location === progress.location &&
        saved.current.percent === progress.percent
      )
        continue;

      const request = api(`${path}/progress`, {
        method: "PUT",
        body: JSON.stringify(progress),
        keepalive: true,
      })
        .then(() => {
          saved.current = progress;
          setFailed(false);
          return true;
        })
        .catch(() => {
          pending.current ??= progress;
          setFailed(true);
          return false;
        })
        .finally(() => {
          writing.current = null;
        });
      writing.current = request;
      if (!(await request)) return false;
    }
    return true;
  }, [path]);

  const queue = useCallback(
    (progress: BookProgress, immediate = false) => {
      pending.current = progress;
      if (timer.current) clearTimeout(timer.current);
      if (immediate) void flush();
      else timer.current = setTimeout(flush, 500);
    },
    [flush],
  );

  useEffect(() => {
    const save = () => {
      void flush();
    };
    const saveWhenHidden = () => {
      if (document.visibilityState === "hidden") save();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", saveWhenHidden);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", saveWhenHidden);
      save();
    };
  }, [flush]);

  return { queue, flush, failed };
}
