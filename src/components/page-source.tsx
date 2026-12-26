"use client";

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { html } from "@codemirror/lang-html";
import {
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { useEffect, useEffectEvent, useRef } from "react";
import { useCspNonce } from "@/lib/csp";

export function PageSource({
  value,
  readOnly,
  onChange,
}: {
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(null);
  const access = useRef(new Compartment());
  const nonce = useCspNonce();
  const currentValue = useEffectEvent(() => value);
  const changed = useEffectEvent(onChange);

  useEffect(() => {
    if (!parent.current) return;
    const view = new EditorView({
      parent: parent.current,
      doc: currentValue(),
      extensions: [
        EditorView.cspNonce.of(nonce ?? ""),
        EditorView.contentAttributes.of({
          "aria-label": "HTML source",
          "aria-describedby": "page-source-help",
          autocapitalize: "off",
          spellcheck: "false",
        }),
        html(),
        EditorView.lineWrapping,
        lineNumbers(),
        highlightActiveLineGutter(),
        indentOnInput(),
        bracketMatching(),
        syntaxHighlighting(classHighlighter),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        access.current.of(EditorState.readOnly.of(false)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) changed(update.state.doc.toString());
        }),
      ],
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [nonce]);

  useEffect(() => {
    editor.current?.dispatch({
      effects: access.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [nonce, readOnly]);

  return <div className="pages-source" ref={parent} />;
}
