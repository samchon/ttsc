import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";

import { TestRunRoot } from "./TestRunRoot";
import { UnitWorkerPool } from "./internal/UnitWorkerPool";
import { judgeUnitSkip } from "./internal/judgeUnitSkip";
import { unitPopulation } from "./internal/unitPopulation";

/**
 * Runs package-shaped suites and collects their ordered named operations.
 *
 * @evidence contracts/common.md#principled-implementation The namespace exposes the existing runner and its location contract as one package entry.
 * @evidence contracts/common.md#clear-and-simple-design Main owns suite discovery, printing and the verdict and leaves processes to UnitWorkerPool, while collectPhases owns callback settlement without discovering or retrying tests.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Named exports execute normally in the workers, and every selected file must settle once for a run to succeed.
 * @evidence contracts/common.md#meaningful-documentation The headline identifies the suite runner and main documents failure isolation and unfinished-run detection.
 * @evidence contracts/portability.md#os-neutral-implementation Main keeps native paths throughout; the worker converts a file to its module URL.
 * @evidence contracts/performance.md#efficient-algorithms Main visits each directory entry once per supplied location, and a bounded number of files run at the same time.
 * @evidence contracts/performance.md#reuse-equivalent-work A worker shares loaded helpers between its files; test outcomes are always recomputed and overlapping supplied locations are not deduplicated.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Workers are joined before main returns, their files belong to the run root, and the exit guard is removed on completion. Actual test resources remain with case owners.
 */
export namespace TestExecutor {
  /**
   * One ordered operation and the unmet prerequisites that forbid its entry.
   *
   * @evidence contracts/common.md#principled-implementation Owners supply concrete callbacks and explicit unmet prerequisites, rather than treating an unrelated error as a dependency.
   * @evidence contracts/common.md#clear-and-simple-design The name, entry restrictions and operation describe one phase without a scheduler or dependency graph.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A callback must perform its actual work; this shape does not certify readiness or resource closure.
   * @evidence contracts/common.md#meaningful-documentation Member comments distinguish diagnostic identity, unmet authority and actual execution.
   * @evidence contracts/portability.md#os-neutral-implementation The contract contains no platform-specific paths or readiness assumptions.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This interface defines data and a callback, not an algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This interface defines no result cache.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Actual resources remain owned by the callback.
   */
  export interface IPhase {
    /** Identity retained in the result and the owner's failure report. */
    name: string;

    /** Concrete unmet prerequisites; a nonempty list forbids callback entry. */
    blockedBy?: readonly string[];

    /**
     * Actual operation, including any owner-specific concurrent cleanup.
     *
     * Settle only after the operation's required work has finished. A thrown
     * value is retained unchanged; the owner must separately establish any
     * resource closure or readiness needed by later operations.
     *
     * @evidence contracts/common.md#principled-implementation The callback signature accepts synchronous completion or an awaited Promise and preserves arbitrary rejection values through collectPhases.
     * @evidence contracts/common.md#clear-and-simple-design One parameterless callback owns the named operation; concrete inputs and concurrent cleanup remain in its closure.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The signature supplies actual work rather than an expected outcome, and does not certify readiness or resource closure.
     * @evidence contracts/common.md#meaningful-documentation Native prose identifies settlement, unchanged failure identity and the owner's separate lifetime obligations.
     * @evidence contracts/portability.md#os-neutral-implementation Completion and rejection use JavaScript callback and Promise semantics without platform-specific assumptions.
     * @evidenceExclude contracts/performance.md#efficient-algorithms This callable signature chooses no algorithm; the callback implementation owns its work.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature establishes no result reuse; collectPhases invokes each eligible callback once per collection.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This signature acquires no resource; the implementing operation owns acquisition, concurrent cleanup and actual closure.
     */
    run: () => unknown | Promise<unknown>;
  }

  /**
   * Actual settlement or explicit non-entry of one named operation.
   *
   * @evidence contracts/common.md#principled-implementation Returned, failed and blocked outcomes distinguish completed work, original failure and unavailable work.
   * @evidence contracts/common.md#clear-and-simple-design A discriminated union retains only the payload meaningful for each outcome.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A blocked operation is never reported as returned, and failed errors retain their original identity.
   * @evidence contracts/common.md#meaningful-documentation The headline identifies the three actual outcomes; fields preserve their operation identity and failure or prerequisite payload.
   * @evidence contracts/portability.md#os-neutral-implementation Results describe execution independently of an operating system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This union represents results without computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This union defines no result reuse policy.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Callback-owned resources are not represented as closed by a result.
   */
  export type PhaseResult =
    | { name: string; status: "returned" }
    | { name: string; status: "failed"; error: unknown }
    | { name: string; status: "blocked"; blockedBy: readonly string[] };

  /**
   * Settle every eligible operation in order, retaining failures and non-entry.
   *
   * Independent operations still run after a rejection. Owners must supply
   * their real readiness restrictions and retain resource-lifetime authority;
   * returning from a callback is not a certificate of descendant closure.
   *
   * @evidence contracts/common.md#principled-implementation Each eligible callback is awaited once; explicit unmet prerequisites prevent entry without replacing earlier failures.
   * @evidence contracts/common.md#clear-and-simple-design One ordered loop collects settlements, with no retries, graph traversal or implicit readiness inference.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Original thrown values survive unchanged and blocked callbacks are not executed or labeled successful.
   * @evidence contracts/common.md#meaningful-documentation Native prose states continuation, prerequisite and lifetime responsibilities.
   * @evidence contracts/portability.md#os-neutral-implementation Promise settlement and explicit owner-supplied prerequisites require no OS-specific branch.
   * @evidence contracts/performance.md#efficient-algorithms Each of P phases is visited once, with O(P + B) result storage including copied blocked-reason entries B; callback costs remain with their owners.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every eligible callback executes anew; outcomes are not cached or reused.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Results last with their caller and no timer, handle or background operation is created. Concurrent close attempts belong inside the owning callback and must actually settle before it returns.
   */
  export const collectPhases = async (
    phases: readonly IPhase[],
  ): Promise<PhaseResult[]> => {
    const results: PhaseResult[] = [];
    for (const phase of phases) {
      if (phase.blockedBy?.length) {
        results.push({
          name: phase.name,
          status: "blocked",
          blockedBy: [...phase.blockedBy],
        });
        continue;
      }
      try {
        await phase.run();
        results.push({ name: phase.name, status: "returned" });
      } catch (error) {
        results.push({ name: phase.name, status: "failed", error });
      }
    }
    return results;
  };

  /**
   * Feature-module trees selected by the owning test package.
   *
   * @evidence contracts/common.md#principled-implementation A single location or list represents the runner's supported discovery roots without confusing a string with iterable path characters.
   * @evidence contracts/common.md#clear-and-simple-design Two fields name the trees and their package and leave discovery and execution policy in main.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Locations select actual modules, not expected outcomes or fabricated executions.
   * @evidence contracts/common.md#meaningful-documentation The interface identifies package-selected feature roots; location accepts one root or several, and directory states its default.
   * @evidence contracts/portability.md#os-neutral-implementation Both members retain native filesystem spelling for the runner; conversion to module URLs belongs to the worker.
   * @evidenceExclude contracts/performance.md#efficient-algorithms TestExecutor.IProps defines a representation; it chooses no processing algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work TestExecutor.IProps defines no computation-sharing or invalidation policy.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources TestExecutor.IProps carries data or signatures; acquisition and release remain with the implementing operation.
   */
  export interface IProps {
    /**
     * Native feature file or directory roots; every supplied location is
     * visited.
     */
    location: string | string[];

    /** Folder the cases run in; the current working directory by default. */
    directory?: string;
  }

  /**
   * Execute every selected test export, retaining each failure's identity.
   *
   * Files are selected before any runs. Each must export a callable named after
   * its basename. An import, registration or test failure, or a worker that
   * ends early, fails only that file; all others still execute. An end that
   * another file can have caused fails the run instead, and the file runs
   * again. A file's output and nested causes are printed together when it
   * settles. A case may skip, by returning `false`, only where the population
   * expects it to.
   *
   * @param props One package's trees, or those of several packages that share
   *   one pool.
   * @param population Expected skips, by test name.
   * @param edge This process, its output and the pool, unless a test supplies
   *   them.
   * @evidence contracts/common.md#principled-implementation One walk selects the TypeScript file prefix and substring filters before the pool runs a file. Import, registration and invocation failures, early worker ends and unexpected skips are failures while independent files continue, and the verdict also requires every selected file to have settled once.
   * @evidence contracts/common.md#clear-and-simple-design Main discovers, prints and judges; the pool owns processes and the worker owns import and invocation. Package entries still provide only their locations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No failure is replaced, and a file runs again only in a run that has already failed. A skip is reported without coverage and must be expected; an empty selection or an unfinished run is an error.
   * @evidence contracts/common.md#meaningful-documentation Documents selection before execution, the file-level failure boundary, grouped output and the condition for a skip.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths address directories and files on Windows and POSIX. Directory links are not traversed, matching the former lstat-based discovery.
   * @evidence contracts/performance.md#efficient-algorithms One traversal visits each directory entry. At most four files, and no more than the available cores, run at the same time; retained results grow with the selected files.
   * @evidence contracts/performance.md#reuse-equivalent-work A worker keeps the modules it loaded between its files; test results are never reused.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The run root owns every worker folder and is released when this process exits. The exit guard is removed on normal completion.
   */
  export const main = async (
    props: IProps | readonly IProps[],
    population: typeof unitPopulation = unitPopulation,
    edge: typeof EDGE = EDGE,
  ): Promise<void> => {
    const { owner, print } = edge;
    const say = (...parts: unknown[]): void => print(`${parts.join(" ")}\n`);
    const include = getArguments(owner.argv, "include");
    const exclude = getArguments(owner.argv, "exclude");
    const selected = (name: string): boolean =>
      name.startsWith("test_") &&
      name.endsWith(".ts") &&
      (!include.length || include.some((value) => name.includes(value))) &&
      exclude.every((value) => !name.includes(value));
    const started = Date.now();
    let finished = false;
    const guard = (code: number): void => {
      if (!finished && code === 0) {
        edge.warn(
          "The runner exited before finishing. Cases after the last printed result were not run.\n",
        );
        owner.exitCode = 1;
      }
    };
    owner.on("exit", guard);
    const failures: string[] = [];
    const fail = (message: string, cause?: unknown): void => {
      failures.push(message);
      print(`${inspect(new Error(message, { cause }), { depth: null })}\n`);
    };

    const suites = Array.isArray(props) ? props : [props as IProps];
    const cases: UnitWorkerPool.ICase[] = [];
    for (const suite of suites)
      for (const location of [suite.location].flat()) {
        const select = (file: string): void => {
          cases.push({
            file,
            directory: suite.directory ?? owner.cwd(),
          });
        };
        const visit = (directory: string): void => {
          let entries: fs.Dirent[];
          try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
          } catch (error) {
            fail(`Test discovery failed under ${directory}`, error);
            return;
          }
          for (const entry of entries) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) visit(file);
            else if (entry.isFile() && selected(entry.name)) select(file);
          }
        };
        try {
          if (!fs.statSync(location).isFile()) visit(location);
          else if (selected(path.basename(location))) select(location);
        } catch (error) {
          fail(`Test discovery failed under ${location}`, error);
        }
      }

    const root = edge.bind();
    const size = Math.min(MAXIMUM_WORKERS, os.availableParallelism());
    const settled = new Map<UnitWorkerPool.ICase, number>();
    const results: UnitWorkerPool.IResult[] = [];
    // Suites overlap in the pool, so each one's cost is the sum of its cases.
    const costs = new Map<string, { cases: number; milliseconds: number }>();
    await edge.run({
      cases,
      size,
      root,
      environment: owner.env,
      limit: CASE_LIMIT_MS,
      grace: CASE_GRACE_MS,
      notice: CASE_NOTICE_MS,
      onSettled: (unit, outcomes, output) => {
        settled.set(unit, (settled.get(unit) ?? 0) + 1);
        print(output);
        const cost = costs.get(unit.directory) ?? { cases: 0, milliseconds: 0 };
        costs.set(unit.directory, cost);
        for (const outcome of outcomes) {
          results.push(outcome);
          ++cost.cases;
          cost.milliseconds += outcome.milliseconds;
          const { name, status } = outcome;
          const unplanned = judgeUnitSkip(
            population.skips,
            name,
            status === "skipped",
            owner.platform,
          );
          if (status === "failed") {
            failures.push(`${name} (${unit.file})`);
            say(`  - \x1b[31m${name}\x1b[0m: FAILED`);
          } else if (unplanned !== undefined) fail(unplanned);
          else if (status === "skipped")
            say(`  - ${name}: SKIPPED (returned false; no coverage claimed)`);
          else
            say(
              `  - \x1b[32m${name}\x1b[0m: \x1b[33m${outcome.milliseconds.toLocaleString()} ms\x1b[0m`,
            );
        }
      },
      onNotice: (unit, milliseconds) =>
        say(
          `  … ${path.basename(unit.file, ".ts")} still runs after ${milliseconds.toLocaleString()} ms`,
        ),
      onBroken: (message, explanation) => {
        print(explanation);
        fail(message);
      },
    });

    if (cases.length === 0)
      fail(
        include.length
          ? `No tests matched --include=${include.join(",")}`
          : `No tests were discovered under ${suites.flatMap((suite) => suite.location).join(", ")}`,
      );
    for (const unit of cases)
      if (settled.get(unit) !== 1)
        fail(`${unit.file} settled ${settled.get(unit) ?? 0} times`);
    if (results.length > SLOWEST) {
      say("Slowest cases");
      for (const { name, milliseconds } of results
        .toSorted((left, right) => right.milliseconds - left.milliseconds)
        .slice(0, SLOWEST))
        say(`  ${milliseconds.toLocaleString()} ms ${name}`);
    }
    if (costs.size) say("Case time by suite");
    for (const [directory, { cases: count, milliseconds }] of costs)
      say(
        `  ${milliseconds.toLocaleString()} ms ${path.basename(directory)}, ${count} case(s)`,
      );
    say(failures.length ? "Failed" : "Success");
    for (const failure of failures) say(`  - ${failure}`);
    const skipped = results.filter(({ status }) => status === "skipped").length;
    if (skipped) say(`${skipped} case(s) skipped; no coverage claimed.`);
    say(
      "Elapsed time",
      (Date.now() - started).toLocaleString(),
      `ms, up to ${size} workers`,
    );
    finished = true;
    owner.removeListener("exit", guard);
    if (failures.length) owner.exitCode = 1;
  };

  const EDGE = {
    bind: (): string => TestRunRoot.bind(),
    print: (text: string): void => void process.stdout.write(text),
    // Synchronous, so that the exit listener's message is still written.
    warn: (text: string): void => void fs.writeSync(2, text),
    owner: process as Pick<
      NodeJS.Process,
      "argv" | "cwd" | "env" | "exitCode" | "platform"
    > &
      Pick<NodeJS.EventEmitter, "on" | "removeListener">,
    run: UnitWorkerPool.run,
  };
  const MAXIMUM_WORKERS = 4;
  const SLOWEST = 20;
  // A case that hangs keeps the run open for this long after all others have
  // settled. No case starts a process or waits for a clock, so the slowest take
  // seconds, and minutes already prove a hang on a loaded machine. It can take
  // twice as long, because the pool runs it again if other files ran before it.
  const CASE_LIMIT_MS = 120_000;
  // Nothing useful is left to wait for after a refused deed or the last file.
  const CASE_GRACE_MS = 30_000;
  const CASE_NOTICE_MS = 30_000;

  /** Read repeatable comma-separated filters from the current invocation. */
  function getArguments(argv: readonly string[], key: string): string[] {
    const prefix = `--${key}=`;
    return argv
      .slice(2)
      .filter((value) => value.startsWith(prefix))
      .flatMap((value) => value.slice(prefix.length).split(","))
      .map((value) => value.trim())
      .filter(Boolean);
  }
}
