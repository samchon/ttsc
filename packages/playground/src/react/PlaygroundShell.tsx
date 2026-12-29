"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BUILT_IN_PLAYGROUND_PACKAGES } from "../npm/BUILT_IN_PLAYGROUND_PACKAGES";
import type { ICompilerService } from "../structures/ICompilerService";
import type { IConsoleMessage } from "../structures/IConsoleMessage";
import type { IPlaygroundDependencyProgress } from "../structures/IPlaygroundDependencyProgress";
import type { IPlaygroundShellProps } from "../structures/IPlaygroundShellProps";
import type { ITransformOptions } from "../structures/ITransformOptions";
import { ConsoleViewer } from "./ConsoleViewer";
import { DEFAULT_OPTION_TOGGLES } from "./DEFAULT_OPTION_TOGGLES";
import { DependencyProgressModal } from "./DependencyProgressModal";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { ExamplePicker } from "./ExamplePicker";
import { LintPane } from "./LintPane";
import { OptionsPanel } from "./OptionsPanel";
import { ResultViewer } from "./ResultViewer";
import { SourceEditor } from "./SourceEditor";
import { createCompilerClient } from "./createCompilerClient";
import {
  type PlaygroundBootPhase,
  PlaygroundCompileSession,
  mergePlaygroundDiagnostics,
} from "./internal/PlaygroundCompileSession";
import { PlaygroundCompilerLifecycle } from "./internal/PlaygroundCompilerLifecycle";
import { PlaygroundConsole } from "./internal/PlaygroundConsole";
import { PlaygroundDependencySession } from "./internal/PlaygroundDependencySession";
import { PlaygroundExecutionLifecycle } from "./internal/PlaygroundExecutionLifecycle";
import {
  type PlaygroundShareLabel,
  PlaygroundShareSession,
  decodeSharedPlaygroundSource,
} from "./internal/PlaygroundShareSession";
import { PlaygroundSource } from "./internal/PlaygroundSource";
import { describeBootError } from "./internal/describeBootError";
import { describeBundleFailure } from "./internal/describeBundleFailure";
import { fillTransformOptions } from "./internal/fillTransformOptions";

type Tab = "javascript" | "lint";

/**
 * Coordinate the compiler Worker, dependency graph, controlled editors and site
 * execution hook. Compile epochs and Worker generations fence stale RPC
 * results; Execute has its own cancellation boundary.
 *
 * Dependency installation, compile/lint scheduling, and link sharing are owned
 * by DOM-free sessions under `react/internal`; this shell wires React state and
 * layout to them. Site execution owns isolation; cancellation cannot preempt
 * synchronous code.
 *
 * @evidence contracts/common.md#principled-implementation Delegates dependency installation, compile/lint scheduling, share links, console batching and execution fencing to DOM-free sessions while React owns view state and layout.
 * @evidence contracts/common.md#clear-and-simple-design Each lifecycle owns its own timers, epochs and cancellation boundaries under react/internal so PlaygroundShell only connects callbacks and renders panes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Generation resets correct actual obsolete-worker state rather than wrapping errors with unbounded retry; ordinary plugin and transport errors stay visible and only terminal runtime failures require replacement.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs define session delegation, stale-result boundaries and isolation limits under the documentation skill.
 */
export function PlaygroundShell({
  workerUrl,
  defaultScript,
  examples = [],
  exampleGroupLabels,
  optionToggles = DEFAULT_OPTION_TOGGLES,
  defaultOptions,
  staticEditorLibs,
  preinstalledPackages = BUILT_IN_PLAYGROUND_PACKAGES,
  executeBundle,
  brand,
  resultCaption = defaultResultCaption,
}: IPlaygroundShellProps) {
  const client = useMemo(
    () => createCompilerClient({ workerUrl }),
    [workerUrl],
  );
  const clientRef = useRef(client);
  clientRef.current = client;
  const preinstalledRef = useRef(preinstalledPackages);
  preinstalledRef.current = preinstalledPackages;

  const [source, setSource] = useState<string>(defaultScript);
  const [target, setTarget] = useState<Tab>("javascript");
  const [options, setOptions] = useState<ITransformOptions>(() =>
    fillTransformOptions(defaultOptions),
  );
  const [result, setResult] = useState<ICompilerService.IResult | null>(null);
  const [lintDiagnostics, setLintDiagnostics] = useState<
    ICompilerService.IDiagnostic[]
  >([]);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [shareLabel, setShareLabel] = useState<PlaygroundShareLabel>("Share");
  const [consoleMessages, setConsoleMessages] = useState<IConsoleMessage[]>([]);
  const [executing, setExecuting] = useState(false);
  const [bootError, setBootError] = useState<unknown>(null);
  const [bootPhase, setBootPhase] = useState<PlaygroundBootPhase>("booting");
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [shareWarn, setShareWarn] = useState<string | null>(null);
  const [sourceFromURL, setSourceFromURL] = useState(false);
  const [editorExtraLibs, setEditorExtraLibs] = useState<
    Record<string, string>
  >({});
  const [dependencyProgress, setDependencyProgress] =
    useState<IPlaygroundDependencyProgress | null>(null);
  const [dependencyPackageNames, setDependencyPackageNames] = useState<
    string[]
  >([]);

  const compilerLifecycle = useRef(new PlaygroundCompilerLifecycle());
  const executionLifecycle = useRef(new PlaygroundExecutionLifecycle());
  const latestSource = useRef(new PlaygroundSource(source));

  const dependencySession = useRef<PlaygroundDependencySession | null>(null);
  if (dependencySession.current === null) {
    dependencySession.current = new PlaygroundDependencySession({
      lifecycle: compilerLifecycle.current,
      source: latestSource.current,
      preinstalledPackages: () => preinstalledRef.current,
      connect: () => clientRef.current.connect(),
      resetClient: () => clientRef.current.reset(),
      onEditorLibs: setEditorExtraLibs,
      onProgress: setDependencyProgress,
      onPackages: setDependencyPackageNames,
    });
  }

  const compileSession = useRef<PlaygroundCompileSession | null>(null);
  if (compileSession.current === null) {
    compileSession.current = new PlaygroundCompileSession({
      lifecycle: compilerLifecycle.current,
      dependencies: dependencySession.current,
      connect: () => clientRef.current.connect(),
      resetClient: () => clientRef.current.reset(),
      onResult: setResult,
      onLintDiagnostics: setLintDiagnostics,
      onBootPhase: setBootPhase,
      onBootError: setBootError,
      onGenerationInvalidated: (reason, publishState) => {
        executionLifecycle.current.invalidate(reason);
        if (publishState) {
          setExecuting(false);
          setBundleError(null);
        }
      },
    });
  }

  const shareSession = useRef<PlaygroundShareSession | null>(null);
  if (shareSession.current === null) {
    shareSession.current = new PlaygroundShareSession({
      getSource: () => latestSource.current.text,
      getHref: () => window.location.href,
      replaceUrl: (url) => window.history.replaceState(null, "", url),
      getClipboard: () => navigator.clipboard,
      onLabel: setShareLabel,
      onWarning: setShareWarn,
    });
  }

  const mergedExtraLibs = useMemo(
    () => ({ ...staticEditorLibs, ...editorExtraLibs }),
    [staticEditorLibs, editorExtraLibs],
  );

  const updateSource = useCallback((next: string) => {
    latestSource.current.update(next, () => {
      // Typing invalidates both the compile result and any click-driven Execute.
      compileSession.current!.invalidateCompile();
      executionLifecycle.current.invalidate("source changed");
      dependencySession.current!.cancelPending("source changed");
      setExecuting(false);
      setSource(next);
    });
  }, []);

  const updateOptions = useCallback((next: ITransformOptions) => {
    compileSession.current!.invalidateCompile();
    executionLifecycle.current.invalidate("compiler options changed");
    setExecuting(false);
    setOptions(next);
  }, []);

  // ── Decode source from URL on mount ──
  useEffect(() => {
    const decoded = decodeSharedPlaygroundSource(window.location.search);
    if (decoded !== null) {
      updateSource(decoded);
      setSourceFromURL(true);
    }
  }, [updateSource]);

  // Establish a generation boundary and eagerly boot the Worker for each client.
  useEffect(() => {
    const compiler = compileSession.current!;
    compiler.invalidateGeneration("compiler client changed");
    const cancelBoot = compiler.boot();
    return () => {
      cancelBoot();
      compiler.invalidateGeneration(
        "compiler client disposed",
        undefined,
        false,
      );
      void client.reset();
    };
  }, [client]);

  // ── Schedule compile when source / options change ──
  //
  // `target` (the active tab) is intentionally NOT a dep: the compile produces
  // the same result + lintDiagnostics regardless of which tab is active.
  useEffect(() => {
    if (bootPhase !== "ready") return;
    const compiler = compileSession.current!;
    compiler.schedule(source, options, latestSource.current.version);
    return () => compiler.cancelScheduled();
  }, [source, options, bootPhase]);

  useEffect(() => {
    const compiler = compileSession.current!;
    const dependencies = dependencySession.current!;
    const share = shareSession.current!;
    const execution = executionLifecycle.current;
    return () => {
      share.dispose();
      dependencies.dispose();
      compiler.dispose();
      execution.invalidate("playground unmounted");
    };
  }, []);

  const onShare = useCallback(() => {
    void shareSession.current!.share();
  }, []);

  const onPickExample = useCallback(
    (id: string) => {
      const example = examples.find((e) => e.id === id);
      if (example) {
        updateSource(example.source);
        setSourceFromURL(false);
      }
    },
    [examples, updateSource],
  );

  const onReset = useCallback(() => {
    updateSource(defaultScript);
    setSourceFromURL(false);
  }, [defaultScript, updateSource]);

  const onExecute = useCallback(async () => {
    if (!executeBundle) return;
    const attempt = executionLifecycle.current.begin();
    const generation = compilerLifecycle.current.capture();
    const compiler = compileSession.current!;
    setExecuting(true);
    setBundleError(null);
    // Clear the previous run's console output up front so an early failure
    // never leaves stale logs attributed to the new Execute attempt.
    setConsoleMessages([]);
    const output = new PlaygroundConsole(attempt, (messages) =>
      setConsoleMessages((shown) => [...shown, ...messages]),
    );
    const push = output.push.bind(output);
    try {
      const currentSource = latestSource.current.text;
      const currentVersion = latestSource.current.version;
      const bundled = await compiler.bundle(
        attempt,
        generation,
        currentSource,
        options,
        currentVersion,
      );
      if (bundled.kind === "cancelled") return;
      if (bundled.kind === "dependency-error") {
        push("error", [bundled.error]);
        return;
      }
      const failure = describeBundleFailure(bundled.result);
      if (failure !== null) {
        setBundleError(failure);
        push("error", [
          bundled.result.type === "error" ? bundled.result.value : failure,
        ]);
        return;
      }
      const code = bundled.result.value as string;
      const sandboxConsole = {
        log: (...args: unknown[]) => push("log", args),
        info: (...args: unknown[]) => push("info", args),
        warn: (...args: unknown[]) => push("warn", args),
        error: (...args: unknown[]) => push("error", args),
        debug: (...args: unknown[]) => push("debug", args),
        dir: (...args: unknown[]) => push("dir", args),
        table: (...args: unknown[]) => push("table", args),
      };
      try {
        await executeBundle(code, {
          console: sandboxConsole,
          runtimeFiles: dependencySession.current!.runtimeFiles,
          signal: attempt.signal,
        });
        if (!generation.isCurrent()) return;
      } catch (error) {
        push("error", [error]);
      }
    } catch (error) {
      if (!attempt.isCurrent() || !generation.isCurrent()) return;
      if (await compiler.recoverTerminalWorker(error, generation)) return;
      push("error", [error]);
    } finally {
      // The attempt stays current: the program's timers still print.
      if (attempt.isCurrent()) setExecuting(false);
    }
  }, [executeBundle, options]);

  const allDiagnostics = useMemo(
    () => mergePlaygroundDiagnostics(result, lintDiagnostics),
    [result, lintDiagnostics],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key === "Enter" && executeBundle) {
        e.preventDefault();
        void onExecute();
      } else if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        onShare();
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        document
          .querySelector<HTMLButtonElement>(
            "button[data-playground-examples-toggle]",
          )
          ?.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [executeBundle, onExecute, onShare]);

  if (bootPhase === "failed") {
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center gap-5 bg-[#f7fbff] px-6 text-center text-[#102a43]">
        <span className="text-red-400 text-3xl">⚠</span>
        <h1 className="text-lg font-mono">Playground failed to boot.</h1>
        <pre className="max-w-xl whitespace-pre-wrap break-words font-mono text-[12px] text-slate-500">
          {describeBootError(bootError)}
        </pre>
        <button
          onClick={() => {
            void compileSession.current!.retryBoot();
          }}
          className="rounded-md bg-[#3178c6] px-5 py-2 font-mono text-xs text-white shadow-[0_8px_22px_rgba(49,120,198,0.24)] transition-colors hover:bg-[#235a97]"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-white text-[#102a43]">
      {sourceFromURL && (
        <div className="shrink-0 border-b border-amber-300 bg-amber-50 px-4 py-1.5 font-mono text-[11px] text-amber-800">
          Source loaded from share URL. Hit Reset to return to the default
          example.
        </div>
      )}

      {shareWarn && (
        <div className="shrink-0 border-b border-amber-300 bg-amber-50 px-4 py-1.5 font-mono text-[11px] text-amber-800">
          {shareWarn}
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-0 border-b border-[#c7dff4] bg-white">
        {brand ? (
          <div className="flex items-center gap-2 border-r border-[#c7dff4] px-4 py-2">
            {brand}
            <span className="text-[#9db6cb]">/</span>
            <span className="text-sm text-[#526b82]">Playground</span>
          </div>
        ) : null}
        {(
          [
            { id: "javascript", label: "Compiled JS" },
            { id: "lint", label: "Lint" },
          ] as { id: Tab; label: string }[]
        ).map((tab) => (
          <button
            key={tab.id}
            onClick={() => setTarget(tab.id)}
            className={`px-4 py-2 text-[12px] font-mono border-b-2 transition-colors ${
              target === tab.id
                ? "border-[#3178c6] text-[#235a97]"
                : "border-transparent text-slate-400 hover:text-[#3178c6]"
            }`}
          >
            {tab.label}
          </button>
        ))}
        <div className="ml-auto flex w-full items-center justify-end gap-2 border-t border-[#d8e7f4] px-4 py-1.5 sm:w-auto sm:border-t-0 sm:pl-0">
          <ExamplePicker
            examples={examples}
            onPick={onPickExample}
            groupLabels={exampleGroupLabels}
          />
          <button
            onClick={() => setOptionsOpen((v) => !v)}
            className="rounded-md border border-[#b9d5ee] bg-white px-3 py-1.5 font-mono text-xs text-[#235a97] transition-colors hover:border-[#3178c6] hover:bg-[#eaf4ff]"
          >
            Options
          </button>
          <button
            onClick={onReset}
            className="px-3 py-1.5 font-mono text-xs text-slate-500 transition-colors hover:text-[#235a97]"
          >
            Reset
          </button>
          <button
            onClick={onShare}
            className="rounded-md bg-[#3178c6] px-3 py-1.5 font-mono text-xs text-white shadow-[0_6px_16px_rgba(49,120,198,0.22)] transition-colors hover:bg-[#235a97]"
            title="Copies a link to this source and puts it in the address bar"
          >
            {shareLabel}
          </button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 flex-col md:flex-row">
        <div className="flex h-1/2 min-w-0 flex-1 flex-col border-[#c7dff4] md:h-full md:border-r">
          <div className="flex items-center justify-between border-b border-[#c7dff4] bg-[#eef6ff] px-4 py-1.5">
            <span className="font-mono text-[11px] text-slate-500">
              src/playground.ts
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              {source.split("\n").length} lines
            </span>
          </div>
          <div className="flex-1 min-h-0">
            <SourceEditor
              value={source}
              onChange={updateSource}
              extraLibs={mergedExtraLibs}
            />
          </div>
        </div>

        <div className="flex h-1/2 min-w-0 flex-1 flex-col border-t border-[#c7dff4] md:h-full md:border-t-0">
          <div className="flex items-center justify-between border-b border-[#c7dff4] bg-[#eef6ff] px-4 py-1.5">
            <span className="font-mono text-[11px] text-slate-500">
              {target === "javascript"
                ? resultCaption(options)
                : "lint diagnostics"}
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              {result?.type === "error" ? "error" : ""}
            </span>
          </div>
          <div className="flex-1 min-h-0">
            {target === "lint" ? (
              <LintPane diagnostics={lintDiagnostics} />
            ) : (
              <ResultViewer
                language={result?.type === "error" ? "json" : "javascript"}
                value={
                  result === null
                    ? ""
                    : result.type === "error"
                      ? (JSON.stringify(result.value, null, 2) ??
                        String(result.value))
                      : result.value
                }
              />
            )}
          </div>
        </div>
      </div>

      {bundleError && (
        <div className="shrink-0 border-t border-red-300 bg-red-50 px-4 py-1.5 font-mono text-[11px] text-red-700">
          Bundle failed — {bundleError}
        </div>
      )}

      {executeBundle && (
        <div className="flex h-48 shrink-0 flex-col border-t border-[#c7dff4] bg-[#f7fbff]">
          <div className="flex items-center justify-between border-b border-[#d8e7f4] px-4 py-1.5">
            <span className="font-mono text-[11px] text-slate-500">
              console output
            </span>
            <div className="flex items-center gap-2">
              {consoleMessages.length > 0 && (
                <button
                  onClick={() => setConsoleMessages([])}
                  className="px-2 py-1 font-mono text-[10px] text-slate-500 transition-colors hover:text-[#235a97]"
                >
                  Clear
                </button>
              )}
              <button
                onClick={onExecute}
                disabled={executing}
                className="rounded-md bg-[#3178c6] px-3 py-1 font-mono text-[11px] text-white transition-colors hover:bg-[#235a97] disabled:opacity-50"
                title="Cmd/Ctrl+Enter"
              >
                ▶ {executing ? "Executing…" : "Execute"}
              </button>
            </div>
          </div>
          <div className="flex-1 min-h-0">
            <ConsoleViewer messages={consoleMessages} />
          </div>
        </div>
      )}

      <DiagnosticsPanel diagnostics={allDiagnostics} />

      {optionsOpen && (
        <OptionsPanel
          options={options}
          onChange={updateOptions}
          onClose={() => setOptionsOpen(false)}
          toggles={optionToggles}
        />
      )}

      <DependencyProgressModal
        progress={dependencyProgress}
        packages={dependencyPackageNames}
      />
    </div>
  );
}

function defaultResultCaption(_options: ITransformOptions): string {
  return "dist/playground.js";
}
