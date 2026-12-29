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
import { PlaygroundBootErrorView } from "./internal/PlaygroundBootErrorView";
import {
  type PlaygroundBootPhase,
  mergePlaygroundDiagnostics,
} from "./internal/PlaygroundCompileSession";
import type { PlaygroundShareLabel } from "./internal/PlaygroundShareSession";
import { PlaygroundShellController } from "./internal/PlaygroundShellController";
import { fillTransformOptions } from "./internal/fillTransformOptions";
import {
  defaultResultCaption,
  formatPlaygroundResultValue,
  handlePlaygroundShortcut,
} from "./internal/playgroundShellHelpers";

type Tab = "javascript" | "lint";

/**
 * Coordinate the compiler Worker, dependency graph, controlled editors and site
 * execution hook. Compile epochs and Worker generations fence stale RPC
 * results; Execute has its own cancellation boundary.
 *
 * All lifecycle coordination (dependency installation, compile/lint scheduling,
 * link sharing, console batching and Execute fencing) is owned by
 * `PlaygroundShellController` under `react/internal`; this shell wires React
 * state and layout to it. Site execution owns isolation; cancellation cannot
 * preempt synchronous code.
 *
 * @evidence contracts/common.md#principled-implementation Delegates all lifecycle coordination to PlaygroundShellController while React owns view state and layout.
 * @evidence contracts/common.md#clear-and-simple-design Consolidates compiler, execution, source, dependency, compile and share lifecycles into one DOM-free controller so PlaygroundShell stays declarative.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Generation resets correct actual obsolete-worker state rather than wrapping errors with unbounded retry; ordinary plugin and transport errors stay visible and only terminal runtime failures require replacement.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs define controller delegation, stale-result boundaries and isolation limits under the documentation skill.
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

  const controllerRef = useRef<PlaygroundShellController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new PlaygroundShellController({
      initialSource: source,
      getClient: () => clientRef.current,
      getPreinstalledPackages: () => preinstalledRef.current,
      getHref: () => window.location.href,
      replaceUrl: (url) => window.history.replaceState(null, "", url),
      getClipboard: () => navigator.clipboard,
      setSource,
      setOptions,
      setResult,
      setLintDiagnostics,
      setShareLabel,
      setShareWarn,
      setSourceFromURL,
      setExecuting,
      setBootPhase,
      setBootError,
      setBundleError,
      clearConsole: () => setConsoleMessages([]),
      appendConsole: (messages) =>
        setConsoleMessages((shown) => [...shown, ...messages]),
      setEditorExtraLibs,
      setDependencyProgress,
      setDependencyPackageNames,
    });
  }
  const controller = controllerRef.current;

  const mergedExtraLibs = useMemo(
    () => ({ ...staticEditorLibs, ...editorExtraLibs }),
    [staticEditorLibs, editorExtraLibs],
  );

  const updateSource = useCallback(
    (next: string) => controller.updateSource(next),
    [controller],
  );
  const updateOptions = useCallback(
    (next: ITransformOptions) => controller.updateOptions(next),
    [controller],
  );

  useEffect(() => {
    controller.applySharedUrl(window.location.search);
  }, [controller]);

  useEffect(() => controller.bindClient(client), [controller, client]);

  useEffect(
    () => controller.scheduleCompile(bootPhase, source, options),
    [controller, bootPhase, source, options],
  );

  useEffect(() => () => controller.dispose(), [controller]);

  const onShare = useCallback(() => void controller.share(), [controller]);
  const onPickExample = useCallback(
    (id: string) => void controller.pickExample(examples, id),
    [controller, examples],
  );
  const onReset = useCallback(
    () => controller.resetSource(defaultScript),
    [controller, defaultScript],
  );
  const onExecute = useCallback(
    () => controller.execute(executeBundle, options),
    [controller, executeBundle, options],
  );

  const allDiagnostics = useMemo(
    () => mergePlaygroundDiagnostics(result, lintDiagnostics),
    [result, lintDiagnostics],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      handlePlaygroundShortcut(e, {
        onExecute: executeBundle ? () => void onExecute() : undefined,
        onShare,
        onToggleExamples: () =>
          document
            .querySelector<HTMLButtonElement>(
              "button[data-playground-examples-toggle]",
            )
            ?.click(),
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [executeBundle, onExecute, onShare]);

  if (bootPhase === "failed") {
    return (
      <PlaygroundBootErrorView
        error={bootError}
        onRetry={() => void controller.retryBoot()}
      />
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
                value={formatPlaygroundResultValue(result)}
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
