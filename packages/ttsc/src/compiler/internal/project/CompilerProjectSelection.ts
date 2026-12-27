import path from "node:path";

import { readCompilerOptionValues } from "../../../flags/readCompilerOptionValues";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import type { TtscCommonOptions } from "../../../structures/internal/TtscCommonOptions";
import { CompilerArgumentsInspection } from "../CompilerArgumentsInspection";
import { resolveCompilerArgumentPath } from "../resolveCompilerArgumentPath";
import { readProjectConfig } from "./readProjectConfig";
import { resolveProjectIdentity } from "./resolveProjectIdentity";

/**
 * Share compiler project authority, original argument anchoring and freshness.
 *
 * @evidence contracts/common.md#principled-implementation Members separate observed selection, publication freshness and safe phase guards while native APIs retain compiler validation.
 * @evidence contracts/common.md#clear-and-simple-design One internal identity groups the shared invocation concern; members own their independent boundaries.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No global state, compiler parser replacement or foreign API mutation is introduced.
 * @evidence contracts/common.md#meaningful-documentation Each member documents its selection, lifetime and native diagnostic limits.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The grouping has no separate native boundary; member operations own native input handling.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The grouping contains no independent algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Members own invocation reuse rather than namespace history.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace retains no state or handles.
 */
export namespace CompilerProjectSelection {
  /**
   * Resolve one compiler project without rebasing its original argument frame.
   *
   * Validated visible selectors retain their positions beside original response
   * tokens. The existing observed inspector projects those frames for
   * selection; the native producer still receives their original bytes and owns
   * validation. Positional discovery starts at the supplied file until an
   * observed project assignment selects another config. Explicit
   * resolvedProject callers retain their independent API authority. A watch
   * uses the selected assignments for every reference. Observations are
   * sequential and do not pin bytes across a later producer.
   *
   * @evidence contracts/common.md#principled-implementation Existing schema occurrence metadata and observed response inspection establish ordered canonical project assignments; one selected config is returned separately from the retained compiler argument cwd.
   * @evidence contracts/common.md#clear-and-simple-design One invocation record carries project, original transport, inspection projection and response observations to build and watch consumers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Existing compiler metadata and response inspection are reused without a new tokenizer, compiler option parser, path-option rewrite or upstream modification. Explicit resolvedProject remains authoritative.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains order, separate argument anchoring, explicit API authority and non-atomic observation limits.
   * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and existing project identity preserve physical config/root spelling; visible operands use invocation cwd while response operands retain compiler cwd.
   * @evidence contracts/performance.md#efficient-algorithms One projection of the forwarded tokens identifies response frames. Only those frames need a merge with visible selectors and another projection after expansion. Cost includes response bytes, locator searches and inherited config work.
   * @evidence contracts/performance.md#reuse-equivalent-work A direct config read supplies its own argument anchor. A possible project override needs the original anchor before selection. Response observations and config discovery belong to one invocation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Synchronous reads acquire no retained handles. Returned arguments, config and observations belong to the invocation and scale with its expanded inputs.
   */
  export function read(
    options: TtscCommonOptions & {
      file?: string;
      files?: readonly string[];
      tsconfig?: string;
      resolvedProject?: ITtscParsedProjectConfig;
    },
  ) {
    const cwd = path.resolve(options.cwd ?? process.cwd());
    const file =
      options.file ??
      (options.files?.length === 1 ? options.files[0] : undefined);
    const passthrough = options.passthrough ?? [];
    const forwarded = readCompilerOptionValues(passthrough);
    const expand = forwarded.responseFiles.length !== 0;
    const locator = {
      cwd,
      file,
      projectRoot: options.projectRoot,
      tsconfig: options.tsconfig,
    };
    // Without a later selector the config read already finds the argument
    // base (#3262). A response or forwarded project can supersede even a
    // broken file.
    const direct =
      options.resolvedProject ??
      (!expand && !forwarded.values.has("project")
        ? readProjectConfig(locator)
        : undefined);
    let initial = direct?.identity;
    let initialError: unknown;
    if (initial === undefined) {
      try {
        initial = resolveProjectIdentity(locator);
      } catch (error) {
        // An earlier locator is not necessarily the native-selected project.
        // With no resolved anchor, preserve invocation cwd rather than guessing
        // whether a missing path denotes a file or a directory. Its original
        // failure remains authoritative when no later selector supersedes it.
        initialError = error;
      }
    }
    const compilerArgsCwd = path.resolve(
      options.compilerArgsCwd ?? initial?.physicalProjectRoot ?? cwd,
    );
    const args: string[] = expand ? [] : [...passthrough];
    if (expand) {
      const selections = options.compilerProjectSelections ?? [];
      let cursor = 0;
      for (let index = 0; index <= passthrough.length; index++) {
        while (selections[cursor]?.passthroughIndex === index) {
          const value = selections[cursor]!.value;
          args.push(
            "--project",
            value === "" ? "" : resolveCompilerArgumentPath(cwd, value),
          );
          cursor++;
        }
        if (index !== passthrough.length) args.push(passthrough[index]!);
      }
    }
    let inspected = { args, observations: new Map<string, string>() };
    let inspectionError: unknown;
    if (expand) {
      try {
        inspected = CompilerArgumentsInspection.inspect(args, compilerArgsCwd);
      } catch (error) {
        // An unavailable inspection cannot establish another project. Preserve
        // the original producer frame, without a final selection/reporting flag.
        inspectionError = error;
      }
    }
    const assignments: ReadonlyMap<string, unknown> =
      inspectionError !== undefined
        ? new Map<string, unknown>()
        : expand
          ? readCompilerOptionValues(inspected.args).values
          : forwarded.values;
    const selected = assignments.get("project");
    if (!assignments.has("project") && initialError !== undefined)
      throw initialError;
    const project =
      direct ??
      readProjectConfig(
        assignments.has("project")
          ? {
              cwd: compilerArgsCwd,
              projectRoot: options.projectRoot,
              tsconfig:
                typeof selected === "string" && selected
                  ? resolveCompilerArgumentPath(compilerArgsCwd, selected)
                  : undefined,
            }
          : locator,
      );
    let projectGuard: readonly string[] = [];
    if (expand && inspectionError === undefined) {
      projectGuard = ["-p", project.path];
    } else if (
      options.resolvedProject !== undefined &&
      assignments.has("project")
    ) {
      // A reporting/selection guard must not become a missing top-level scalar
      // operand. An unsafe native request retains its original diagnostic frame.
      try {
        CompilerArgumentsInspection.inspect(args, compilerArgsCwd);
        projectGuard = ["-p", project.path];
      } catch {
        // The original producer diagnoses this unsafe request without a guard.
      }
    }
    return {
      args,
      assignments,
      passthrough: [...passthrough],
      compilerArgsCwd,
      inspectionError,
      observations: inspected.observations,
      project,
      projectGuard,
    };
  }

  /**
   * Decide what a positional invocation can publish (#3495).
   *
   * Forwarded options can suppress the private JavaScript emit. The launcher
   * forbids a public copy in check mode even after a reset.
   *
   * @evidence contracts/common.md#principled-implementation A reset clears the project's noEmit. The private build clears configured declaration-only mode before applying the forwarded options.
   * @evidence contracts/common.md#clear-and-simple-design The launcher and watch use the same decision. The producer distinguishes a private emit from a check with no JavaScript to look up.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The selected compiler assignments include inspected response files and retain native argument order.
   * @evidence contracts/common.md#meaningful-documentation The summary identifies the two levels of output control and their order.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This decision reads booleans and a reset from canonical names.
   * @evidence contracts/performance.md#efficient-algorithms Two map lookups and a configured boolean suffice.
   * @evidence contracts/performance.md#reuse-equivalent-work Both readers use the assignments already prepared for project selection.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The operation retains nothing.
   */
  export function fileEmit(
    selection: ReturnType<typeof read>,
    emit?: boolean,
  ): "check" | "private" | "copy" {
    const noEmit = selection.assignments.get("noEmit");
    if (
      noEmit === true ||
      selection.assignments.get("emitDeclarationOnly") === true
    )
      return "check";
    if (emit === false) return "private";
    if (emit === true || noEmit === false || noEmit === null) return "copy";
    return selection.project.compilerOptions.noEmit === true
      ? "private"
      : "copy";
  }

  /**
   * Reject a changed response generation before a consumer publishes or runs
   * it. This is a sequential reobservation, not an atomic producer snapshot.
   *
   * @evidence contracts/common.md#principled-implementation Current physical/content observations must match every response input admitted by this selection before its consumer proceeds.
   * @evidence contracts/common.md#clear-and-simple-design One loop delegates actual file observation to the existing owner and propagates read failures.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A mismatch rejects stale authority rather than silently recomputing only one consumer or certifying an atomic filesystem snapshot.
   * @evidence contracts/common.md#meaningful-documentation Native prose states generation rejection and the sequential observation limitation.
   * @evidence contracts/portability.md#os-neutral-implementation Existing native physical identity and content observations supply equality without path-case or platform guesses.
   * @evidence contracts/performance.md#efficient-algorithms One observation per distinct response input rereads/hashes its bytes and native metadata; cost follows the admitted population and byte volume.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A current filesystem observation cannot reuse a historical signature as proof of freshness.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Synchronous observation retains no handle or history; the selection belongs to its caller.
   */
  export function assertCurrent(
    selection: Pick<ReturnType<typeof read>, "observations">,
  ): void {
    for (const [file, observation] of selection.observations)
      if (CompilerArgumentsInspection.observeInputFile(file) !== observation)
        throw new Error(
          `Compiler response file changed after project selection: ${file}`,
        );
  }

  /**
   * Pin an established project only after the current forwarded frame is safe.
   * A phase may filter or extend argv after context acquisition; it must retain
   * that live payload without letting a final flag satisfy an incomplete
   * scalar.
   *
   * @evidence contracts/common.md#principled-implementation An unchanged observed frame reuses its admitted guard; changed phase arguments receive the existing conservative inspection before the selected project can be pinned.
   * @evidence contracts/common.md#clear-and-simple-design One guard reader preserves live argv and the context's selected project without duplicating option arity or response grammar.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unsafe frames receive no added project operand and retain native validation; response bytes are reobserved instead of assuming a changed phase still matches acquisition.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the phase mutation and missing-scalar premise.
   * @evidence contracts/portability.md#os-neutral-implementation The existing observed inspector owns native response identity and decoding; selected native paths are returned without slash or case rewriting.
   * @evidence contracts/performance.md#efficient-algorithms A length and token comparison costs current argv text; changed guarded frames add existing response expansion and hashing work proportional to expanded bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work Exact unchanged argv reuses the current selection guard; a different phase frame is inspected independently rather than borrowing its safety proof.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The operation retains no phase history or handles; returned guards remain selection-owned.
   */
  export function readGuard(
    selection: ReturnType<typeof read>,
    passthrough: readonly string[] = [],
  ): readonly string[] {
    if (selection.projectGuard.length === 0) return [];
    if (
      passthrough.length === selection.passthrough.length &&
      passthrough.every((arg, index) => arg === selection.passthrough[index])
    )
      return selection.projectGuard;
    try {
      const inspected = CompilerArgumentsInspection.inspect(
        passthrough,
        selection.compilerArgsCwd,
      );
      assertCurrent(inspected);
      return selection.projectGuard;
    } catch {
      return [];
    }
  }
}
