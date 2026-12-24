// Worker-side playground compiler core.
//
// This is the dependency-injected implementation behind the public
// `createWorkerCompiler`. It takes the `@ttsc/wasm` boot + result-parsing
// functions as `deps` instead of importing them at runtime, so the whole
// service — including plugin success/failure interpretation — can be exercised
// against a fake `IBootResult` without building or booting WASM. The public
// wrapper supplies the real `bootTtsc` / `parseResult`.
import {
  BootTtscWorkerTerminationError,
  type IBootResult,
  type IBootTtscOptions,
  type ITtscCompileResult,
  type ITtscResult,
} from "@ttsc/wasm";

import type { ICompilerService } from "../../structures/ICompilerService";
import type { ICreateWorkerCompilerOptions } from "../../structures/ICreateWorkerCompilerOptions";
import type { ITransformOptions } from "../../structures/ITransformOptions";
import { DEFAULT_ENTRY_FILE } from "../DEFAULT_ENTRY_FILE";
import { DEFAULT_LINT_PLUGIN_NAME } from "../DEFAULT_LINT_PLUGIN_NAME";
import { DEFAULT_TSCONFIG_PATH } from "../DEFAULT_TSCONFIG_PATH";
import { DEFAULT_TYPIA_PLUGIN_NAME } from "../DEFAULT_TYPIA_PLUGIN_NAME";
import { DEFAULT_WORK_DIR } from "../DEFAULT_WORK_DIR";
import { buildTsconfigJSON } from "../buildTsconfigJSON";
import { installDependenciesIntoMemFS } from "../installDependenciesIntoMemFS";
import { mapDiagnostic } from "../mapDiagnostic";
import { normalizeError } from "../normalizeError";
import { pickEmittedJS } from "../pickEmittedJS";
import { isSameVirtualPath } from "./isSameVirtualPath";
import { joinUnder } from "./joinUnder";
import { parseLintDiagnostics } from "./parseLintDiagnostics";
import {
  type ITypiaTransformOutput,
  safeParseTypiaTransform,
} from "./safeParseTypiaTransform";

/**
 * Runtime `@ttsc/wasm` collaborators the worker compiler needs. The public
 * `createWorkerCompiler` binds the real implementations; tests bind fakes that
 * resolve a synthetic `IBootResult` so the plugin-envelope handling can be
 * verified without a real WASM boot.
 *
 * @evidence contracts/common.md#principled-implementation Boot and generic envelope parsing retain the WASM host signatures and null parse outcome needed by the service.
 * @evidence contracts/common.md#clear-and-simple-design A two-collaborator record isolates runtime binding from pipeline control flow.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Collaborators are explicit production dependencies, not global replacements or fixture-specific dispatch.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain runtime binding and the injection purpose under the documentation skill.
 */
export interface IWorkerCompilerDeps {
  /**
   * Start the configured WASM runtime and return its ready host and API.
   *
   * @evidence contracts/common.md#principled-implementation The host's typed options and ready result preserve runtime identity and boot failure semantics.
   * @evidence contracts/common.md#clear-and-simple-design This dependency owns runtime startup while the service owns mounting and request serialization.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Injection uses the declared host API rather than replacing runtime globals.
   * @evidence contracts/common.md#meaningful-documentation Native prose states readiness and ownership with tag separation under the documentation skill.
   */
  bootTtsc: (options: IBootTtscOptions) => Promise<IBootResult>;

  /**
   * Decode one host envelope; null denotes absent or unusable payload.
   *
   * @evidence contracts/common.md#principled-implementation The generic parser maps the typed host envelope to the requested payload shape while exposing parse failure as null.
   * @evidence contracts/common.md#clear-and-simple-design Decoding stays distinct from exit-code interpretation in the service.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Null remains failure information and does not fabricate a successful empty compile result.
   * @evidence contracts/common.md#meaningful-documentation Native prose defines null and decoding responsibility, separated from tags under the documentation skill.
   */
  parseResult: <T>(result: ITtscResult) => T | null;
}

/**
 * Outcome of the transform step before the build proceeds. A null `output`
 * means that nothing was rewritten and the build reads the authored text.
 */
type ITransformOutcome =
  | { ok: true; output: ITypiaTransformOutput | null }
  | { ok: false; result: ICompilerService.IResult };

/** A compile payload read from its envelope, or why there is none. */
type ICompileOutcome =
  | { ok: true; payload: ITtscCompileResult }
  | { ok: false; result: ICompilerService.IResult };

/**
 * Dependency-injected worker `ICompilerService` factory. See
 * `createWorkerCompiler` for the public entry documentation.
 *
 * Runtime boot and source mounting have separate retry state. Requests
 * serialize every mutation of the shared virtual project; configured transform
 * or lint failures remain visible instead of yielding untransformed or clean
 * results.
 *
 * JavaScript comes from the transformed files, while diagnostics describe the
 * authored source. The transformed files occupy the project only during the
 * build that reads them.
 *
 * @evidence contracts/common.md#principled-implementation A promise chain orders virtual-file mutations; transform envelopes are validated before writes, findings are taken from the program whose positions match the editor, and compile and lint outcomes preserve producer failure semantics. Post-start boot rejection remains terminal because an existing Go runtime cannot be replaced inside its Worker.
 * @evidence contracts/common.md#clear-and-simple-design Boot, mounting, project writes and result interpretation are local responsibilities behind one RPC factory; ESM and CommonJS lanes share the build pipeline.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Retry is limited to pre-runtime boot or source mounting; failed configured plugins never silently fall through to successful untransformed emit or a clean lint list, and a position in generated text is never presented as one in the source.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state serialization, retry and diagnostic-origin boundaries; helper comments explain plugin-envelope failures and the runtime replacement reason under the documentation skill.
 */
export function createWorkerCompilerService(
  deps: IWorkerCompilerDeps,
  options: ICreateWorkerCompilerOptions,
): ICompilerService {
  const workDir = options.workDir ?? DEFAULT_WORK_DIR;
  const tsconfigPath = options.tsconfigPath ?? DEFAULT_TSCONFIG_PATH;
  const entryFile = options.entryFile ?? DEFAULT_ENTRY_FILE;
  const entryPath = `${workDir}/${entryFile}`;

  const typiaPlugin =
    options.typiaPlugin === false ? null : (options.typiaPlugin ?? {});
  const typiaPluginName = typiaPlugin?.name ?? DEFAULT_TYPIA_PLUGIN_NAME;
  const typiaTransformModule =
    typiaPlugin?.transformModule ?? "typia/lib/transform";

  const lintPlugin =
    options.lintPlugin === false ? null : (options.lintPlugin ?? {});
  const lintPluginName = lintPlugin?.name ?? DEFAULT_LINT_PLUGIN_NAME;

  // tsconfig variants. ESM for the "Compiled JS" preview lane, CommonJS for
  // the bundle/Execute lane (whose `new Function` driver expects CJS).
  //
  // The typia entry is appended after the site's own `plugins` entries, as the
  // option documents, so enabling typia never discards a site-provided plugin.
  const siteCompilerOptions = options.extraCompilerOptions ?? {};
  const sitePlugins: unknown = siteCompilerOptions.plugins;
  const extraPlugins: unknown[] = Array.isArray(sitePlugins)
    ? sitePlugins.filter(
        (entry) =>
          (entry as { transform?: unknown } | null)?.transform !==
          typiaTransformModule,
      )
    : [];
  const extraCompilerOptions = {
    ...siteCompilerOptions,
    ...(typiaPlugin
      ? { plugins: [...extraPlugins, { transform: typiaTransformModule }] }
      : {}),
  };
  const tsconfigESM = buildTsconfigJSON({
    module: "ESNext",
    compilerOptions: extraCompilerOptions,
  });
  const tsconfigCJS = buildTsconfigJSON({
    module: "CommonJS",
    compilerOptions: extraCompilerOptions,
  });

  // Cache the runtime separately from the optional source-pack mount. A mount
  // runs after Go is ready, so retrying a failed mount must reuse that runtime
  // instead of calling bootTtsc again in the same Worker.
  //
  // Pre-runtime failures clear the runtime cache so the next call can retry. A
  // post-go.run failure stays cached because the old runtime cannot be stopped
  // and must never receive a replacement Ready bridge in the same Worker. The
  // UI retry resets the compiler client, which terminates this Worker and
  // creates a safe replacement.
  let runtimeBoot: Promise<IBootResult> | null = null;
  function getRuntimeBoot(): Promise<IBootResult> {
    if (runtimeBoot) return runtimeBoot;
    let attempt!: Promise<IBootResult>;
    attempt = (async () =>
      deps.bootTtsc({
        wasmUrl: options.wasmUrl,
        wasmExecUrl: options.wasmExecUrl,
        apiName: options.apiName,
      }))().catch((err) => {
      if (
        !(err instanceof BootTtscWorkerTerminationError) &&
        runtimeBoot === attempt
      ) {
        runtimeBoot = null;
      }
      throw err;
    });
    runtimeBoot = attempt;
    return attempt;
  }

  let boot: Promise<IBootResult> | null = null;
  function getBoot(): Promise<IBootResult> {
    if (boot) return boot;
    let attempt!: Promise<IBootResult>;
    attempt = (async () => {
      const result = await getRuntimeBoot();
      if (typiaPlugin?.mount) await typiaPlugin.mount(result.host, workDir);
      return result;
    })().catch((err) => {
      if (boot === attempt) boot = null;
      throw err;
    });
    boot = attempt;
    return attempt;
  }

  // Serialize every MemFS-mutating call. tgrid queues incoming messages, but
  // the wasm-side host runs them concurrently — a fast keystroke could
  // interleave a bundle's tsconfig rewrite with a lint pass and corrupt
  // either result. The chain keeps compile/bundle/lint linear.
  let busy: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = busy.then(fn, fn);
    busy = next.catch(() => {});
    return next;
  };

  const projectFiles = (
    source: string,
    tsconfigText: string,
  ): Record<string, string> => ({
    [`${workDir}/${tsconfigPath}`]: tsconfigText,
    [entryPath]: source,
  });

  const writeProject = (
    host: IBootResult["host"],
    files: Record<string, string>,
  ): void => {
    for (const [path, text] of Object.entries(files)) {
      host.writeFile(path, text);
    }
  };

  // Run a task while the rewritten files stand in for the authored ones, then
  // put the authored bytes back. Only the entry is written again by the next
  // request, so another rewritten file would otherwise keep generated code and
  // be transformed twice. A file that the transform added has nothing to
  // restore and stays.
  const withRewrittenFiles = async <T>(
    host: IBootResult["host"],
    files: Record<string, string>,
    task: () => Promise<T>,
  ): Promise<T> => {
    const authored = new Map<string, Uint8Array>();
    try {
      for (const [file, text] of Object.entries(files)) {
        const path = joinUnder(workDir, file);
        const bytes = host.readFile(path);
        if (bytes !== null) authored.set(path, bytes);
        host.writeFile(path, text);
      }
      return await task();
    } finally {
      for (const [path, bytes] of authored) host.writeFile(path, bytes);
    }
  };

  const readCompileResult = (
    raw: ITtscResult,
    verb: "build" | "check",
  ): ICompileOutcome => {
    if (raw.code !== 0 && !raw.result)
      return {
        ok: false,
        result: operationError(
          raw.stderr || `ttsc: ${verb} failed without a result payload`,
        ),
      };
    const payload = deps.parseResult<ITtscCompileResult>(raw);
    return payload
      ? { ok: true, payload }
      : {
          ok: false,
          result: operationError("ttsc: result JSON could not be parsed"),
        };
  };

  // Typia transform — run the registered typia plugin's `transform` verb and
  // parse its JSON stdout. The caller writes the rewritten TS into MemFS for
  // the build.
  //
  // A configured transform that does not complete successfully is a failure,
  // NOT a silent fall-through to compiling the original source: a nonzero
  // process envelope, a rejected call, or output that cannot be parsed all
  // return `{ ok: false }` so `runBuildPipeline` surfaces the failure instead
  // of emitting untransformed JavaScript. When the failed transform says what it
  // rejected, those findings are the result; otherwise its output streams are.
  const runTypiaTransform = async (
    api: IBootResult["api"],
    source: string,
  ): Promise<ITransformOutcome> => {
    if (!typiaPlugin) return { ok: true, output: null };
    let raw: ITtscResult;
    try {
      raw = await api.plugin({
        name: typiaPluginName,
        command: "transform",
        cwd: workDir,
        tsconfig: tsconfigPath,
        output: "ts",
      });
    } catch (error) {
      return { ok: false, result: operationError(messageOf(error)) };
    }
    if (raw.code !== 0) {
      const diagnostics = (
        safeParseTypiaTransform(raw.stdout)?.diagnostics ?? []
      ).map((diag) => mapDiagnostic(diag, source, entryPath));
      return {
        ok: false,
        result: diagnostics.some(isError)
          ? { type: "failure", target: "javascript", value: "", diagnostics }
          : operationError(
              pluginFailureMessage(raw, typiaPluginName, "transform"),
            ),
      };
    }
    // Success with no payload: nothing to rewrite, let the build run as-is.
    if (!raw.stdout) return { ok: true, output: null };
    const output = safeParseTypiaTransform(raw.stdout);
    return output
      ? { ok: true, output }
      : {
          ok: false,
          result: operationError(
            `ttsc: ${typiaPluginName} transform produced unparseable output`,
          ),
        };
  };

  const runBuildPipeline = async (
    source: string,
    runTypia: boolean,
    tsconfigText: string,
  ): Promise<ICompilerService.IResult> => {
    try {
      const { api, host } = await getBoot();
      const project = { cwd: workDir, tsconfig: tsconfigPath };
      writeProject(host, projectFiles(source, tsconfigText));

      const transform: ITransformOutcome = runTypia
        ? await runTypiaTransform(api, source)
        : { ok: true, output: null };
      if (!transform.ok) return transform.result;
      const output = transform.output;

      // A rewrite moves every position below it and can remove the expression
      // an error names, so the build of rewritten files cannot place findings
      // in the editor. A transform reports them from the program it already
      // loaded; one that does not costs a separate check here, while the
      // project still holds the authored text.
      let findings = output?.diagnostics;
      if (output && !findings) {
        const checked = readCompileResult(await api.check(project), "check");
        if (!checked.ok) return checked.result;
        findings = checked.payload.diagnostics ?? [];
      }

      const build = () => api.build(project);
      const built = readCompileResult(
        output
          ? await withRewrittenFiles(host, output.typescript, build)
          : await build(),
        "build",
      );
      if (!built.ok) return built.result;
      const reported = built.payload.diagnostics ?? [];
      const value = pickEmittedJS(built.payload.output ?? {}, entryFile) ?? "";

      const diagnostics = (findings ?? reported).map((diag) =>
        mapDiagnostic(diag, source, entryPath),
      );
      // The source is clean but its rewritten form is not. The build still
      // failed, and the message says that the location is in generated text.
      if (findings && !diagnostics.some(isError))
        diagnostics.push(
          ...reported
            .filter((diag) => diag.category === "error")
            .map((diag) =>
              mapDiagnostic(
                {
                  ...diag,
                  file: `${typiaPluginName} output ${diag.file ?? tsconfigPath}`,
                },
                source,
                entryPath,
              ),
            ),
        );
      return diagnostics.some(isError)
        ? { type: "failure", target: "javascript", value, diagnostics }
        : { type: "success", target: "javascript", value };
    } catch (error) {
      return {
        type: "error",
        target: "javascript",
        value: normalizeError(error),
      };
    }
  };

  // Lint pipeline. The lint plugin emits tsgo-style pretty diagnostics on
  // stderr; we parse those lines back into IDiagnostic so the UI can render
  // them in the Lint tab.
  //
  // A finished lint run reports its findings the same way whether the process
  // exited 0 or nonzero (a linter exits nonzero when it finds violations), so
  // parsed diagnostics are always returned as-is. But a plugin that failed to
  // run — a rejected call, or a nonzero exit whose stderr yields no diagnostic
  // — must NOT collapse into an empty (clean) result; it surfaces a single
  // error diagnostic so the failure stays visible.
  const runLintPipeline = async (
    source: string,
  ): Promise<ICompilerService.ILintResult> => {
    if (!lintPlugin) return { diagnostics: [] };
    let raw: ITtscResult;
    try {
      const { api, host } = await getBoot();
      writeProject(host, projectFiles(source, tsconfigESM));
      raw = await api.plugin({
        name: lintPluginName,
        command: "check",
        cwd: workDir,
        tsconfig: tsconfigPath,
      });
    } catch (error) {
      return { diagnostics: [pluginFailureDiagnostic(messageOf(error))] };
    }
    const diagnostics = parseLintDiagnostics(raw.stderr, source, (file) =>
      isSameVirtualPath(joinUnder(workDir, file), entryPath),
    );
    if (diagnostics.length === 0 && raw.code !== 0) {
      return {
        diagnostics: [
          pluginFailureDiagnostic(
            pluginFailureMessage(raw, lintPluginName, "check"),
          ),
        ],
      };
    }
    return { diagnostics };
  };

  return {
    installDependencies: (props) =>
      enqueue(async () => {
        const { host } = await getBoot();
        return installDependenciesIntoMemFS(host, workDir, props);
      }),
    compile: (props) =>
      enqueue(() =>
        runBuildPipeline(
          props.source,
          shouldRunTypia(props.options),
          tsconfigESM,
        ),
      ),
    bundle: (props) =>
      enqueue(() =>
        runBuildPipeline(
          props.source,
          shouldRunTypia(props.options),
          tsconfigCJS,
        ),
      ),
    lint: (props) => enqueue(() => runLintPipeline(props.source)),
  };
}

function shouldRunTypia(options?: ITransformOptions): boolean {
  return options?.typia !== false;
}

/** Whether a finding makes the compile a failure. */
function isError(diagnostic: ICompilerService.IDiagnostic): boolean {
  return diagnostic.severity === "error";
}

/** Result of an operation that failed before it had findings to report. */
function operationError(message: string): ICompilerService.IResult {
  return { type: "error", target: "javascript", value: { message } };
}

/** Human-readable message for a nonzero plugin process envelope. */
function pluginFailureMessage(
  raw: ITtscResult,
  name: string,
  verb: string,
): string {
  return (
    raw.stderr.trim() ||
    raw.stdout.trim() ||
    `ttsc: ${name} ${verb} plugin failed (exit code ${raw.code})`
  );
}

/** Message of a rejected plugin call. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in (error as Record<string, unknown>)
  )
    return String((error as { message: unknown }).message);
  return String(error);
}

/**
 * A synthetic error diagnostic representing a lint plugin that failed to run.
 * Anchored at the start of the source so it renders like any other finding and
 * keeps the lint result non-empty (never a false "clean" report).
 */
function pluginFailureDiagnostic(
  message: string,
): ICompilerService.IDiagnostic {
  return {
    line: 1,
    column: 1,
    length: 1,
    severity: "error",
    message,
    code: "PLUGIN",
  };
}
