import { BootTtscWorkerTerminationError } from "@ttsc/wasm";
import assert from "node:assert/strict";

import { createWorkerCompiler } from "../../../../packages/playground/src/compiler/createWorkerCompiler";
import { parseLintDiagnostics } from "../../../../packages/playground/src/compiler/internal/parseLintDiagnostics";
import { normalizeError } from "../../../../packages/playground/src/compiler/normalizeError";
import { NpmRequestCache } from "../../../../packages/playground/src/npm/internal/NpmRequestCache";
import { createCompilerClient } from "../../../../packages/playground/src/react/createCompilerClient";
import { EditorExtraLibs } from "../../../../packages/playground/src/react/internal/EditorExtraLibs";
import { createExamplePickerDismissHandlers } from "../../../../packages/playground/src/react/internal/ExamplePickerMenu";
import {
  PlaygroundClipboardFeedback,
  type PlaygroundClipboardStatus,
} from "../../../../packages/playground/src/react/internal/PlaygroundClipboardFeedback";
import { PlaygroundCompilerLifecycle } from "../../../../packages/playground/src/react/internal/PlaygroundCompilerLifecycle";
import { runPlaygroundExecution } from "../../../../packages/playground/src/react/internal/PlaygroundExecuteSession";
import { PlaygroundExecutionLifecycle } from "../../../../packages/playground/src/react/internal/PlaygroundExecutionLifecycle";
import { PlaygroundShellController } from "../../../../packages/playground/src/react/internal/PlaygroundShellController";
import { PlaygroundSource } from "../../../../packages/playground/src/react/internal/PlaygroundSource";
import {
  type ISourceEditorMonaco,
  configureSourceEditorMonaco,
} from "../../../../packages/playground/src/react/internal/configureSourceEditorMonaco";
import {
  collectDialogFocusables,
  focusFirstDialogControl,
  handleOptionsDialogKeyDown,
  toggleTransformOption,
} from "../../../../packages/playground/src/react/internal/handleOptionsDialogKeyDown";
import {
  defaultResultCaption,
  formatPlaygroundResultValue,
  handlePlaygroundShortcut,
} from "../../../../packages/playground/src/react/internal/playgroundShellHelpers";
import { requiresCompilerWorkerReplacement } from "../../../../packages/playground/src/react/internal/recoverTerminalCompilerWorker";
import type { ICompilerService } from "../../../../packages/playground/src/structures/ICompilerService";
import type { IConsoleMessage } from "../../../../packages/playground/src/structures/IConsoleMessage";
import type { ITransformOptions } from "../../../../packages/playground/src/structures/ITransformOptions";
import { expireTimer } from "../../../utils/src/internal/expireTimer";

/**
 * Verifies the extracted playground Execute session, clipboard feedback
 * controller, keyboard/dialog/Monaco UI helpers, and public client/compiler
 * wrapper edge cases without React or a DOM.
 *
 * 1. Drive `runPlaygroundExecution` across cancelled, dependency-error,
 *    bundle-failure, success (all 7 sandbox console methods), runtime throw,
 *    stale-generation discard, and terminal Worker recovery paths.
 * 2. Drive `PlaygroundClipboardFeedback` across copy success, timed idle reset,
 *    failure with and without reset, `clearOnStart`, epoch supersession, and
 *    `dispose`.
 * 3. Verify `handlePlaygroundShortcut`, `formatPlaygroundResultValue`,
 *    `defaultResultCaption`, `handleOptionsDialogKeyDown`, and
 *    `configureSourceEditorMonaco`.
 * 4. Verify thin wrappers and error/diagnostic edge cases: `createWorkerCompiler`,
 *    `createCompilerClient`, `normalizeError`, `parseLintDiagnostics` overflow
 *    line guard, `requiresCompilerWorkerReplacement`, and pre-aborted
 *    `NpmRequestCache`.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production execution orchestration, clipboard controller, shortcut/dialog/Monaco helpers and public factory wrappers directly against plain doubles.
 * @evidence contracts/testing.md#independent-expectations Exact console message batches, executing flag transitions, focus calls, Monaco option records and error normalizations follow from each helper's documented contract.
 * @evidence contracts/testing.md#distinguishing-cases Cancelled vs dependency-error vs bundle-failure vs runtime-error vs terminal-recovery execution, overlapping clipboard writes, Tab vs Shift+Tab boundary wraps, and pre-aborted request cache each verify an independent branch.
 * @evidence contracts/testing.md#execution-ownership Runs purely in process using expireTimer and plain doubles with zero React renders, DOM globals, network or Workers.
 */
export const test_playground_execute_session_and_ui_helpers =
  async (): Promise<void> => {
    // 1. runPlaygroundExecution paths.
    {
      const execution = new PlaygroundExecutionLifecycle();
      const lifecycle = new PlaygroundCompilerLifecycle();
      const source = new PlaygroundSource("export const x = 1;");
      let executingHistory: boolean[] = [];
      let bundleErrors: Array<string | null> = [];
      let cleared = 0;
      const consoleMessages: IConsoleMessage[] = [];
      let recoveredErrors: unknown[] = [];

      let nextBundleOutcome:
        | { kind: "cancelled" }
        | { kind: "dependency-error"; error: unknown }
        | { kind: "result"; result: ICompilerService.IResult } = {
        kind: "cancelled",
      };
      let nextBundleThrow: unknown = null;
      let nextRecoverResult = false;

      const makeOptions = (
        executeBundle: (
          code: string,
          ctx: {
            console: Record<string, (...args: unknown[]) => void>;
            runtimeFiles: Record<string, string>;
            signal: AbortSignal;
          },
        ) => Promise<void> = async () => {},
      ) => ({
        execution,
        lifecycle,
        compiler: {
          bundle: async () => {
            if (nextBundleThrow !== null) {
              const err = nextBundleThrow;
              nextBundleThrow = null;
              throw err;
            }
            return nextBundleOutcome;
          },
          recoverTerminalWorker: async (error: unknown) => {
            recoveredErrors.push(error);
            return nextRecoverResult;
          },
        },
        source,
        transformOptions: { typia: true, lint: true },
        getRuntimeFiles: () => ({ "pkg/index.js": "module.exports = 1;" }),
        executeBundle,
        setExecuting: (v: boolean) => executingHistory.push(v),
        setBundleError: (err: string | null) => bundleErrors.push(err),
        clearConsole: () => {
          cleared++;
          consoleMessages.length = 0;
        },
        appendConsole: (batch: IConsoleMessage[]) => {
          consoleMessages.push(...batch);
        },
      });

      // Cancelled bundle exits quietly and clears executing.
      await runPlaygroundExecution(makeOptions());
      assert.deepEqual(executingHistory, [true, false]);
      assert.deepEqual(bundleErrors, [null]);
      assert.equal(cleared, 1);
      assert.equal(consoleMessages.length, 0);

      // Dependency error logs to console.
      nextBundleOutcome = {
        kind: "dependency-error",
        error: new Error("missing dep"),
      };
      await runPlaygroundExecution(makeOptions());
      await new Promise<void>((r) => setTimeout(r, 0));
      assert.equal(consoleMessages.length, 1);
      assert.equal(consoleMessages[0]?.type, "error");

      // Bundle failure (type: "failure") sets bundleError and logs failure.
      bundleErrors = [];
      nextBundleOutcome = {
        kind: "result",
        result: {
          type: "failure",
          target: "javascript",
          value: "",
          diagnostics: [
            {
              line: 1,
              column: 1,
              length: 1,
              severity: "error",
              message: "type mismatch",
              code: "TS2322",
            },
          ],
        },
      };
      await runPlaygroundExecution(makeOptions());
      await new Promise<void>((r) => setTimeout(r, 0));
      assert.ok(bundleErrors.at(-1)?.includes("type mismatch"));
      assert.equal(consoleMessages.at(-1)?.type, "error");

      // Bundle failure (type: "error") logs result.value.
      nextBundleOutcome = {
        kind: "result",
        result: {
          type: "error",
          target: "javascript",
          value: { message: "plugin boom" },
        },
      };
      await runPlaygroundExecution(makeOptions());
      await new Promise<void>((r) => setTimeout(r, 0));
      assert.ok(bundleErrors.at(-1)?.includes("plugin boom"));
      assert.equal(consoleMessages.at(-1)?.type, "error");

      // Successful bundle invokes executeBundle with all 7 console methods.
      nextBundleOutcome = {
        kind: "result",
        result: {
          type: "success",
          target: "javascript",
          value: "console.log('ok');",
        },
      };
      let capturedCode = "";
      let capturedRuntimeFiles: Record<string, string> = {};
      await runPlaygroundExecution(
        makeOptions(async (code, ctx) => {
          capturedCode = code;
          capturedRuntimeFiles = ctx.runtimeFiles;
          assert.equal(ctx.signal.aborted, false);
          ctx.console["log"]!("a");
          ctx.console["info"]!("b");
          ctx.console["warn"]!("c");
          ctx.console["error"]!("d");
          ctx.console["debug"]!("e");
          ctx.console["dir"]!({ f: 1 });
          ctx.console["table"]!([[2]]);
        }),
      );
      await new Promise<void>((r) => setTimeout(r, 0));
      assert.equal(capturedCode, "console.log('ok');");
      assert.deepEqual(capturedRuntimeFiles, {
        "pkg/index.js": "module.exports = 1;",
      });
      assert.deepEqual(
        consoleMessages.map((m) => m.type),
        ["log", "info", "warn", "error", "debug", "dir", "table"],
      );

      // Generation invalidated during executeBundle exits cleanly.
      await runPlaygroundExecution(
        makeOptions(async () => {
          lifecycle.invalidate();
        }),
      );

      // Runtime throw inside executeBundle logs error to console.
      await runPlaygroundExecution(
        makeOptions(async () => {
          throw new Error("runtime throw");
        }),
      );
      await new Promise<void>((r) => setTimeout(r, 0));
      assert.equal(consoleMessages.at(-1)?.type, "error");

      // compiler.bundle rejection: ordinary error logs to console after recover returns false.
      recoveredErrors = [];
      nextRecoverResult = false;
      nextBundleThrow = new Error("ordinary rpc throw");
      await runPlaygroundExecution(makeOptions());
      await new Promise<void>((r) => setTimeout(r, 0));
      assert.equal(recoveredErrors.length, 1);
      assert.equal(consoleMessages.at(-1)?.type, "error");

      // compiler.bundle rejection: terminal error recovered does not log to console.
      recoveredErrors = [];
      nextRecoverResult = true;
      nextBundleThrow = new BootTtscWorkerTerminationError(
        "ttscPlayground",
        new Error("panic"),
      );
      await runPlaygroundExecution(makeOptions());
      await new Promise<void>((r) => setTimeout(r, 0));
      assert.equal(recoveredErrors.length, 1);
      assert.equal(consoleMessages.length, 0);

      // compiler.bundle rejection after attempt superseded does not recover or clear new executing.
      executingHistory = [];
      recoveredErrors = [];
      let rejectBundle!: (err: unknown) => void;
      const pendingRun = runPlaygroundExecution({
        ...makeOptions(),
        compiler: {
          bundle: () =>
            new Promise((_, reject) => {
              rejectBundle = reject;
            }),
          recoverTerminalWorker: async (err) => {
            recoveredErrors.push(err);
            return false;
          },
        },
      });
      execution.invalidate("superseded");
      rejectBundle(new Error("late failure"));
      await pendingRun;
      assert.deepEqual(recoveredErrors, []);
      assert.deepEqual(executingHistory, [true]);
    }

    // 2. PlaygroundClipboardFeedback.
    {
      const statuses: PlaygroundClipboardStatus[] = [];
      const feedback = new PlaygroundClipboardFeedback({
        onStatus: (s) => statuses.push(s),
        resetMs: 1500,
        clearOnStart: true,
      });

      const okClipboard = { writeText: async () => {} };
      const failClipboard = {
        writeText: async () => {
          throw new Error("denied");
        },
      };

      assert.equal(await feedback.copy("hello", okClipboard), true);
      assert.deepEqual(statuses, ["idle", "copied"]);
      await expireTimer(1500);
      assert.deepEqual(statuses, ["idle", "copied", "idle"]);

      // Failed write without resetOnFailed stays failed until next action.
      assert.equal(await feedback.copy("hello", failClipboard), false);
      assert.deepEqual(statuses, ["idle", "copied", "idle", "idle", "failed"]);

      // Overlapping writes fence stale settlement.
      let resolveFirst!: () => void;
      const first = feedback.copy("old", {
        writeText: () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve;
          }),
      });
      const second = feedback.copy("new", okClipboard);
      assert.equal(await second, true);
      resolveFirst();
      assert.equal(await first, true);
      feedback.dispose();

      // resetOnFailed: true schedules idle reset even after failure.
      const shareStatuses: PlaygroundClipboardStatus[] = [];
      const shareFeedback = new PlaygroundClipboardFeedback({
        onStatus: (s) => shareStatuses.push(s),
        resetMs: 2000,
        resetOnFailed: true,
      });
      assert.equal(await shareFeedback.copy("x", undefined), false);
      assert.deepEqual(shareStatuses, ["failed"]);
      await expireTimer(2000);
      assert.deepEqual(shareStatuses, ["failed", "idle"]);
      shareFeedback.dispose();
    }

    // 3. PlaygroundShell helpers, OptionsPanel dialog keydown, SourceEditor Monaco config.
    {
      const calls: string[] = [];
      const makeEvent = (
        key: string,
        mods: { metaKey?: boolean; ctrlKey?: boolean } = {},
      ) => {
        let prevented = false;
        return {
          event: {
            metaKey: mods.metaKey ?? false,
            ctrlKey: mods.ctrlKey ?? false,
            key,
            preventDefault: () => {
              prevented = true;
            },
          },
          wasPrevented: () => prevented,
        };
      };
      const actions = {
        onExecute: () => calls.push("exec"),
        onShare: () => calls.push("share"),
        onToggleExamples: () => calls.push("examples"),
      };

      const plain = makeEvent("s");
      assert.equal(handlePlaygroundShortcut(plain.event, actions), false);
      assert.equal(plain.wasPrevented(), false);

      const cmdEnter = makeEvent("Enter", { metaKey: true });
      assert.equal(handlePlaygroundShortcut(cmdEnter.event, actions), true);
      assert.equal(cmdEnter.wasPrevented(), true);

      const ctrlEnterNoExec = makeEvent("Enter", { ctrlKey: true });
      assert.equal(
        handlePlaygroundShortcut(ctrlEnterNoExec.event, {
          onShare: actions.onShare,
          onToggleExamples: actions.onToggleExamples,
        }),
        false,
      );

      const ctrlS = makeEvent("S", { ctrlKey: true });
      assert.equal(handlePlaygroundShortcut(ctrlS.event, actions), true);
      assert.equal(ctrlS.wasPrevented(), true);

      const cmdK = makeEvent("k", { metaKey: true });
      assert.equal(handlePlaygroundShortcut(cmdK.event, actions), true);
      assert.equal(cmdK.wasPrevented(), true);

      const cmdX = makeEvent("x", { metaKey: true });
      assert.equal(handlePlaygroundShortcut(cmdX.event, actions), false);
      assert.deepEqual(calls, ["exec", "share", "examples"]);

      assert.equal(formatPlaygroundResultValue(null), "");
      assert.equal(
        formatPlaygroundResultValue({
          type: "error",
          target: "javascript",
          value: { message: "err" },
        }),
        '{\n  "message": "err"\n}',
      );
      assert.equal(
        formatPlaygroundResultValue({
          type: "error",
          target: "javascript",
          value: undefined,
        }),
        "undefined",
      );
      assert.equal(
        formatPlaygroundResultValue({
          type: "success",
          target: "javascript",
          value: "export {};",
        }),
        "export {};",
      );
      assert.equal(
        defaultResultCaption({ typia: true, lint: true }),
        "dist/playground.js",
      );

      // handleOptionsDialogKeyDown.
      const focused: string[] = [];
      let closed = 0;
      const first = { focus: () => focused.push("first") };
      const middle = { focus: () => focused.push("middle") };
      const last = { focus: () => focused.push("last") };
      const keyEv = (key: string, shiftKey = false) => {
        let prevented = false;
        return {
          event: {
            key,
            shiftKey,
            preventDefault: () => {
              prevented = true;
            },
          },
          wasPrevented: () => prevented,
        };
      };

      const esc = keyEv("Escape");
      assert.equal(
        handleOptionsDialogKeyDown(esc.event, [first, last], first, () => {
          closed++;
        }),
        true,
      );
      assert.equal(esc.wasPrevented(), true);
      assert.equal(closed, 1);

      assert.equal(
        handleOptionsDialogKeyDown(keyEv("Tab").event, [], null, () => {}),
        false,
      );
      assert.equal(
        handleOptionsDialogKeyDown(
          keyEv("Enter").event,
          [first, last],
          first,
          () => {},
        ),
        false,
      );

      const shiftTabFirst = keyEv("Tab", true);
      assert.equal(
        handleOptionsDialogKeyDown(
          shiftTabFirst.event,
          [first, middle, last],
          first,
          () => {},
        ),
        true,
      );
      assert.equal(shiftTabFirst.wasPrevented(), true);

      const tabLast = keyEv("Tab", false);
      assert.equal(
        handleOptionsDialogKeyDown(
          tabLast.event,
          [first, middle, last],
          last,
          () => {},
        ),
        true,
      );
      assert.equal(tabLast.wasPrevented(), true);

      const tabMiddle = keyEv("Tab", false);
      assert.equal(
        handleOptionsDialogKeyDown(
          tabMiddle.event,
          [first, middle, last],
          middle,
          () => {},
        ),
        false,
      );
      assert.equal(tabMiddle.wasPrevented(), false);
      assert.deepEqual(focused, ["last", "first"]);

      // configureSourceEditorMonaco.
      let compilerOptions: Record<string, unknown> | null = null;
      let diagnosticOptions: Record<string, unknown> | null = null;
      const addedLibs: string[] = [];
      const libs = new EditorExtraLibs();
      libs.replace({ "file:///node_modules/a/index.d.ts": "export {};" });
      const fakeMonaco: ISourceEditorMonaco = {
        languages: {
          typescript: {
            ScriptTarget: { ESNext: 99 },
            ModuleKind: { ESNext: 99 },
            ModuleResolutionKind: { NodeJs: 2 },
            typescriptDefaults: {
              addExtraLib: (_content, filePath) => {
                addedLibs.push(filePath);
                return { dispose: () => {} };
              },
              setCompilerOptions: (opts) => {
                compilerOptions = opts;
              },
              setDiagnosticsOptions: (opts) => {
                diagnosticOptions = opts;
              },
            },
          },
        },
      };
      configureSourceEditorMonaco(fakeMonaco, libs);
      assert.equal(compilerOptions?.["skipLibCheck"], true);
      assert.equal(compilerOptions?.["allowNonTsExtensions"], true);
      assert.deepEqual(diagnosticOptions?.["diagnosticCodesToIgnore"], [2307]);
      assert.deepEqual(addedLibs, ["file:///node_modules/a/index.d.ts"]);
      libs.dispose();
    }

    // 4. Thin wrappers and edge cases.
    {
      const compiler = createWorkerCompiler({
        wasmUrl: "/fake.wasm",
        apiName: "ttscPlayground",
      });
      assert.equal(typeof compiler.compile, "function");
      assert.equal(typeof compiler.lint, "function");
      assert.equal(typeof compiler.bundle, "function");
      assert.equal(typeof compiler.installDependencies, "function");

      const client = createCompilerClient({ workerUrl: "/fake-worker.js" });
      assert.equal(typeof client.connect, "function");
      await client.reset();

      const coded = Object.assign(new Error("boom"), { code: "E_TEST" });
      const normalizedError = normalizeError(coded) as Record<string, unknown>;
      assert.equal(normalizedError["code"], "E_TEST");
      assert.equal(normalizedError["message"], "boom");
      const record = { message: "already record" };
      assert.equal(normalizeError(record), record);
      assert.deepEqual(normalizeError(42), { name: "Error", message: "42" });

      // Overflow line number (>1e308 -> Infinity) is skipped cleanly.
      const hugeDigits = "9".repeat(320);
      assert.deepEqual(
        parseLintDiagnostics(
          `src/playground.ts:${hugeDigits}:1 - error TS1000: overflow`,
          "const a = 1;",
          () => true,
        ),
        [],
      );

      // requiresCompilerWorkerReplacement string & non-object inputs.
      assert.equal(
        requiresCompilerWorkerReplacement(
          `[${BootTtscWorkerTerminationError.CODE}] exited`,
        ),
        true,
      );
      assert.equal(requiresCompilerWorkerReplacement("ordinary"), false);
      assert.equal(requiresCompilerWorkerReplacement(null), false);
      assert.equal(requiresCompilerWorkerReplacement(123), false);

      // Pre-aborted NpmRequestCache aborts its internal controller immediately.
      const preAborted = AbortSignal.abort(new Error("already aborted"));
      const cache = new NpmRequestCache(preAborted);
      let seenAborted = false;
      await cache.take("k", async (signal) => {
        seenAborted = signal.aborted;
        return "done";
      });
      assert.equal(seenAborted, true);
      cache.close();
    }

    // 5. PlaygroundShellController, ExamplePicker dismiss handlers, and OptionsPanel helpers.
    {
      // ExamplePicker dismiss handlers.
      let closedCount = 0;
      const insideTarget = {} as EventTarget;
      const outsideTarget = {} as EventTarget;
      const dismiss = createExamplePickerDismissHandlers(
        (target) => target === insideTarget,
        () => {
          closedCount++;
        },
      );
      dismiss.onMouseDown({ target: insideTarget });
      dismiss.onKeyDown({ key: "Enter" });
      assert.equal(closedCount, 0);
      dismiss.onMouseDown({ target: outsideTarget });
      dismiss.onKeyDown({ key: "Escape" });
      assert.equal(closedCount, 2);

      // OptionsPanel option toggle and focus helpers.
      assert.deepEqual(
        toggleTransformOption({ typia: true, lint: false }, "lint"),
        {
          typia: true,
          lint: true,
        },
      );
      assert.deepEqual(collectDialogFocusables(null), []);
      const focusLog: string[] = [];
      const btn = { focus: () => focusLog.push("btn") };
      assert.deepEqual(
        collectDialogFocusables({ querySelectorAll: () => [btn] }),
        [btn],
      );
      assert.equal(focusFirstDialogControl(null), false);
      assert.equal(
        focusFirstDialogControl({ querySelector: () => null }),
        false,
      );
      assert.equal(focusFirstDialogControl({ querySelector: () => btn }), true);
      assert.deepEqual(focusLog, ["btn"]);

      // PlaygroundShellController end-to-end coordination without React or DOM.
      let sourceState = "export const init = 0;";
      let optionsState: ITransformOptions = { typia: true, lint: true };
      let fromUrlState = false;
      let bootPhaseState = "booting";
      let shareUrlWritten = "";
      let clientResets = 0;
      const compiledSources: string[] = [];
      const executedCodes: string[] = [];
      const service: ICompilerService = {
        installDependencies: async () => ({ installed: [], fileCount: 0 }),
        compile: async (props) => {
          compiledSources.push(props.source);
          return {
            type: "success",
            target: "javascript",
            value: props.source,
          };
        },
        lint: async () => ({ diagnostics: [] }),
        bundle: async (props) => ({
          type: "success",
          target: "javascript",
          value: `/* bundled */ ${props.source}`,
        }),
      };
      const fakeClient = {
        connect: async () => service,
        reset: async () => {
          clientResets++;
        },
      };
      const controller = new PlaygroundShellController({
        initialSource: sourceState,
        getClient: () => fakeClient,
        getPreinstalledPackages: () => ["typia"],
        getHref: () => "https://ttsc.dev/playground",
        replaceUrl: (url) => {
          shareUrlWritten = url;
        },
        getClipboard: () => ({ writeText: async () => {} }),
        setSource: (next) => {
          sourceState = next;
        },
        setOptions: (next) => {
          optionsState = next;
        },
        setResult: () => {},
        setLintDiagnostics: () => {},
        setShareLabel: () => {},
        setShareWarn: () => {},
        setSourceFromURL: (v) => {
          fromUrlState = v;
        },
        setExecuting: () => {},
        setBootPhase: (phase) => {
          bootPhaseState = phase;
        },
        setBootError: () => {},
        setBundleError: () => {},
        clearConsole: () => {},
        appendConsole: () => {},
        setEditorExtraLibs: () => {},
        setDependencyProgress: () => {},
        setDependencyPackageNames: () => {},
      });

      // bindClient eagerly boots to ready and returns cleanup that resets client.
      const unbind = controller.bindClient(fakeClient);
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(bootPhaseState, "ready");

      // applySharedUrl handles empty query and round-tripped share URLs.
      assert.equal(controller.applySharedUrl(""), false);
      controller.updateSource("export const shared = 1;");
      await controller.share();
      assert.ok(shareUrlWritten.includes("?script="));
      controller.updateSource("export const overwritten = 2;");
      assert.equal(
        controller.applySharedUrl(new URL(shareUrlWritten).search),
        true,
      );
      assert.equal(sourceState, "export const shared = 1;");
      assert.equal(fromUrlState, true);

      // pickExample and resetSource update source and clear fromUrlState.
      const examples = [
        {
          id: "ex1",
          title: "Ex 1",
          description: "First",
          group: "g",
          source: "export const ex1 = 1;",
        },
      ];
      assert.equal(controller.pickExample(examples, "missing"), false);
      assert.equal(controller.pickExample(examples, "ex1"), true);
      assert.equal(sourceState, "export const ex1 = 1;");
      assert.equal(fromUrlState, false);
      controller.resetSource("export const init = 0;");
      assert.equal(sourceState, "export const init = 0;");

      // updateOptions, scheduleCompile (booting vs ready), execute (undefined vs provided), retryBoot.
      controller.updateOptions({ typia: true, lint: false });
      assert.deepEqual(optionsState, { typia: true, lint: false });

      const cancelBooting = controller.scheduleCompile(
        "booting",
        sourceState,
        optionsState,
      );
      cancelBooting();
      const cancelReady = controller.scheduleCompile(
        "ready",
        sourceState,
        optionsState,
      );
      await expireTimer(280);
      await new Promise<void>((r) => setTimeout(r, 0));
      cancelReady();
      assert.deepEqual(compiledSources, ["export const init = 0;"]);

      await controller.execute(undefined, optionsState);
      await controller.execute(async (code) => {
        executedCodes.push(code);
      }, optionsState);
      assert.deepEqual(executedCodes, ["/* bundled */ export const init = 0;"]);

      await controller.retryBoot();
      assert.equal(clientResets, 1);

      unbind();
      assert.equal(clientResets, 2);
      controller.dispose();
    }
  };
