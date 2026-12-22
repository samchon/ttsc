"use client";

import Editor, { type Monaco } from "@monaco-editor/react";
import { useEffect, useRef } from "react";

import { DEFAULT_PLAYGROUND_COMPILER_OPTIONS } from "../compiler/DEFAULT_PLAYGROUND_COMPILER_OPTIONS";
import type { ISourceEditorProps } from "../structures/ISourceEditorProps";
import { EditorExtraLibs } from "./internal/EditorExtraLibs";

/**
 * Bind controlled source text to Monaco and keep its declaration libraries
 * equal to the latest map. Owned extra-lib registrations are disposed on
 * replacement and unmount; this component uses Monaco's shared TypeScript
 * defaults.
 *
 * @evidence contracts/common.md#principled-implementation Controlled changes publish full text, virtual URIs identify models, and the registry installs the current declarations whether they or the editor arrive first. Monaco preview suppresses unresolved-module diagnostics; the real Worker compile remains authoritative.
 * @evidence contracts/common.md#clear-and-simple-design Editor presentation stays local and declaration registration belongs to EditorExtraLibs, while source state and compiler execution remain with the parent.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Monaco's documented defaults and disposable registration APIs provide the integration boundary; suppression is preview policy rather than a change to real compiler errors.
 * @evidence contracts/common.md#meaningful-documentation Native prose states registration lifetime and shared defaults; inline comments explain preview limitations under the documentation skill.
 */
export function SourceEditor({
  value,
  onChange,
  extraLibs,
  path = "file:///src/playground.ts",
}: ISourceEditorProps) {
  const libs = useRef(new EditorExtraLibs());

  // The unmount cleanup is declared first: React's development double mount runs
  // both effects again in order, so the second run installs the map once more.
  useEffect(() => {
    const registry = libs.current;
    return () => registry.dispose();
  }, []);
  useEffect(() => libs.current.replace(extraLibs ?? {}), [extraLibs]);

  // The editor calls only the handler of its first render. It must not read
  // props; the registry holds the current map.
  const handleMount = (_editor: unknown, monaco: Monaco) => {
    const tsd = monaco.languages.typescript.typescriptDefaults;
    tsd.setCompilerOptions({
      target: monaco.languages.typescript.ScriptTarget.ESNext,
      module: monaco.languages.typescript.ModuleKind.ESNext,
      moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
      esModuleInterop: DEFAULT_PLAYGROUND_COMPILER_OPTIONS.esModuleInterop,
      strict: DEFAULT_PLAYGROUND_COMPILER_OPTIONS.strict,
      experimentalDecorators:
        DEFAULT_PLAYGROUND_COMPILER_OPTIONS.experimentalDecorators,
      allowNonTsExtensions: true,
      // External .d.ts packs (typia, etc.) routinely reference transitive types
      // Monaco cannot reach (deep paths in JSDoc, optional peers). skipLibCheck
      // keeps the editor lean by not type-checking the lib pack.
      skipLibCheck: true,
    });
    tsd.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
      diagnosticCodesToIgnore: [
        // 2307: Cannot find module — JSDoc-only stubbed deps still occasionally
        //       leak through Monaco's module resolution.
        2307,
      ],
    });
    libs.current.attach(tsd);
  };

  return (
    <Editor
      height="100%"
      defaultLanguage="typescript"
      theme="vs"
      value={value}
      onChange={(v) => onChange(v ?? "")}
      onMount={handleMount}
      path={path}
      options={{
        tabSize: 2,
        minimap: { enabled: false },
        padding: { top: 12, bottom: 12 },
        fontSize: 13,
        fontFamily:
          "ui-monospace, SFMono-Regular, 'JetBrains Mono', 'Fira Code', Consolas, monospace",
        smoothScrolling: true,
        cursorBlinking: "smooth",
        scrollBeyondLastLine: false,
        renderLineHighlight: "line",
        wordWrap: "on",
      }}
    />
  );
}
