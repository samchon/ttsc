import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PluginBuildLockProtocol } from "../../../../../../packages/ttsc/lib/plugin/internal/source/PluginBuildLockProtocol.js";
import {
  type ObservedProcessReading as ProcessReading,
  updateObservedProcessTree,
} from "../../../../../utils/src/ObservedProcessTree";
import { waitFor } from "../../../../../utils/src/internal/waitFor";
import { matchesObservedProcessCommand } from "../../../../../utils/src/matchesObservedProcessCommand";

interface BuildAdmission {
  invocation: string;
  instance: string;
  sequence: number;
  process: ProcessReading;
  targetOwner: ProcessReading;
  owner: ProcessReading;
  scratch: string;
  entry: string;
}

/**
 * Observe real process generations independently of producer success.
 *
 * The public owner supplies its original close contract. OS observations add a
 * separate conservative process observation, not a replacement native
 * retirement receipt. Inputs are sampled before process identities; apparent
 * disappearance while the original generation is still reported refuses release
 * verification. A process listing alone cannot certify its original kernel
 * lifetime. Only this actor's tree is retained in the observation log. Windows
 * creation times and POSIX ps start times qualify the original numeric
 * identities; no process is terminated or adopted by its PID here. POSIX ps has
 * second precision, so it cannot replace the original native receipt; ambiguous
 * reuse cannot establish readiness.
 *
 * Required preparation progress also checks the actual client or public actor.
 * Scanner failure or closure rejects a missing observation. Expected product
 * closure remains separate from scanner and native retirement; resource release
 * is verified at the original task's close or serial recovery fence.
 */
export class ColdArtifactObservation {
  private latest: ProcessReading[] = [];
  private readonly tracked = new Map<number, ProcessReading>();
  private failure: Error | undefined;
  private readonly child;
  private readonly closed: Promise<void>;
  private scanned = false;
  private inputs: { path: string; exists: boolean }[] = [];
  private readonly admissions: BuildAdmission[] = [];
  private observerClosed = false;
  private scannerClosed = false;
  private scanRequest: string | undefined;
  private incompleteAdmission = false;

  public constructor(
    private readonly rootPid: number,
    private readonly directory: string,
    private readonly checkProduct: (preparing: boolean) => void,
  ) {
    this.child = spawn(
      process.execPath,
      [
        path.resolve(
          import.meta.dirname,
          "../../../../fixtures/graph/cold-artifact-process-observer.cjs",
        ),
        path.join(directory, "observer.stop"),
      ],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    let buffer = "",
      stderr = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          const scan = JSON.parse(line) as {
            kind: string;
            rows: ProcessReading[];
            inputs: { path: string; exists: boolean }[];
            request: string | null;
          };
          if (scan.kind === "scanner-closed") {
            this.scannerClosed = true;
            continue;
          }
          assert.equal(scan.kind, "scan");
          this.latest = scan.rows;
          this.inputs = scan.inputs;
          this.scanRequest = scan.request ?? undefined;
          this.scanned = true;
          let observationFailed = false;
          let observationFailure: unknown;
          try {
            updateObservedProcessTree(
              this.tracked,
              rootPid,
              scan.rows,
              process.platform,
            );
          } catch (error) {
            observationFailed = true;
            observationFailure = error;
          }
          // Preserve the failed ancestry reading before propagating it. The
          // failure projection includes only the root, tracked PIDs and their
          // proposed direct children, never the unrelated full OS listing.
          try {
            fs.appendFileSync(
              path.join(directory, "process-scans.jsonl"),
              JSON.stringify({
                request: scan.request,
                inputs: scan.inputs,
                rows: scan.rows.filter((row) =>
                  observationFailed
                    ? row.pid === rootPid ||
                      this.tracked.has(row.pid) ||
                      this.tracked.has(row.parent)
                    : this.tracked.get(row.pid)?.identity === row.identity,
                ),
              }) + "\n",
            );
          } catch (error) {
            if (observationFailed)
              throw new AggregateError(
                [observationFailure, error],
                "Process ancestry observation and evidence recording failed",
              );
            throw error;
          }
          if (observationFailed) throw observationFailure;
          for (const admission of this.admissions) {
            if (
              !scan.rows.some((row) =>
                [
                  admission.process,
                  admission.targetOwner,
                  admission.owner,
                ].some(
                  (owner) =>
                    row.pid === owner.pid && row.identity === owner.identity,
                ),
              )
            )
              continue;
            for (const input of scan.inputs.filter(
              (input) =>
                input.path === admission.scratch ||
                input.path === admission.entry,
            ))
              assert.equal(
                input.exists,
                true,
                `Source/cache input released before original native owner joined: ${input.path}`,
              );
          }
        } catch (error) {
          this.failure =
            error instanceof Error ? error : new Error(String(error));
        }
      }
    });
    this.child.stderr.setEncoding("utf8").on("data", (text: string) => {
      stderr += text;
    });
    this.closed = new Promise((resolve, reject) => {
      this.child.once("error", reject);
      this.child.once("close", (code) => {
        this.observerClosed = true;
        code === 0
          ? resolve()
          : reject(new Error(`Process observer exited ${code}: ${stderr}`));
      });
    });
    void this.closed.catch((error: unknown) => {
      this.failure = error instanceof Error ? error : new Error(String(error));
    });
  }

  public async ready(): Promise<void> {
    await this.until(
      () => this.scanned && this.tracked.has(this.rootPid),
      "OS observer did not acquire original root identity",
    );
  }

  /** Require live go build, exact key/scratch trace and real Go compiler work. */
  public async build(
    traceRoot: string,
    pluginCache: string,
    excluded?: BuildAdmission,
  ): Promise<BuildAdmission> {
    let admitted: BuildAdmission | undefined;
    await this.until(() => {
      const events = traceEvents(traceRoot);
      const keys = events.filter(
        (event) =>
          event.event === "capability-resolution" &&
          event.data?.phase === "plugin-build-environment-key-created",
      );
      const attempts = events.filter(
        (event) =>
          event.event === "process-attempt" &&
          event.argv?.[1] === "build" &&
          typeof event.invocation === "string" &&
          typeof event.instance === "string" &&
          typeof event.sequence === "number" &&
          event.invocation !== excluded?.invocation &&
          event.cwd !== excluded?.scratch &&
          (!excluded ||
            event.instance !== excluded.instance ||
            event.sequence > excluded.sequence) &&
          !events.some(
            (terminal) =>
              terminal.event === "process-result" &&
              terminal.invocation === event.invocation,
          ),
      );
      for (const key of keys) {
        if (typeof key.data?.key !== "string") continue;
        const sourceKey = key.data.key;
        const candidates = attempts.filter(
          (event) =>
            event.instance === key.instance &&
            event.sequence! > key.sequence! &&
            event.cwd?.includes(`ttsc-plugin-${sourceKey}-`) &&
            fs.existsSync(event.cwd),
        );
        assert.ok(
          candidates.length <= 1,
          "Multiple live source invocations cannot bind one observed Go command",
        );
        const scratch = candidates[0];
        if (!scratch || !fs.existsSync(scratch.cwd!)) continue;
        const entry = path.join(pluginCache, "plugins", key.data.key);
        assert.equal(
          fs.existsSync(
            path.join(
              entry,
              process.platform === "win32" ? "plugin.exe" : "plugin",
            ),
          ),
          false,
          "cold source profile already has a published executable",
        );
        const go = this.latest.find(
          (row) =>
            this.tracked.get(row.pid)?.identity === row.identity &&
            (!excluded ||
              row.pid !== excluded.process.pid ||
              row.identity !== excluded.process.identity) &&
            matchesObservedProcessCommand(
              row.command,
              scratch.argv!,
              process.platform,
            ),
        );
        const work = compilerWork(
          path.join(
            PluginBuildLockProtocol.pluginBuildLockProtocolDir(`${entry}.lock`),
            PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CURRENT_DIR,
            PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CAPTURE_DIR,
          ),
        );
        if (!go || !work) continue;
        const targetOwner = this.latest.find(
          (row) =>
            row.pid === go.parent &&
            this.tracked.get(row.pid)?.identity === row.identity &&
            row.command?.includes("__source-process"),
        );
        if (!targetOwner) continue;
        // Windows' inner waits for the target; its original outer owns the
        // Job and joins the whole tree before publishing retirement.
        const owner =
          process.platform === "win32"
            ? this.latest.find(
                (row) =>
                  targetOwner.command?.includes("__source-process --inner ") &&
                  row.pid === targetOwner.parent &&
                  this.tracked.get(row.pid)?.identity === row.identity &&
                  row.command?.includes("__source-process --result "),
              )
            : targetOwner;
        if (!owner) continue;
        // From here a native reader is known: a failure before its inputs are
        // observed with it gives no permission to reclaim them.
        this.incompleteAdmission = true;
        admitted = {
          invocation: scratch.invocation!,
          instance: scratch.instance!,
          sequence: scratch.sequence!,
          process: go,
          targetOwner,
          owner,
          scratch: scratch.cwd!,
          entry,
        };
        this.admissions.push(admitted);
        const inputFile = path.join(this.directory, "observer-inputs.json");
        const temporary = `${inputFile}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify([scratch.cwd!, entry]));
        fs.renameSync(temporary, inputFile);
        fs.appendFileSync(
          path.join(this.directory, "actual-build-admissions.jsonl"),
          JSON.stringify({
            go,
            targetOwner,
            owner,
            key: key.data.key,
            invocation: scratch.invocation,
            instance: scratch.instance,
            sequence: scratch.sequence,
            argv: scratch.argv,
            cwd: scratch.cwd,
            work,
            entry,
          }) + "\n",
        );
        return true;
      }
      return false;
    }, "Actual cold go build/source key/compiler work admission was not observed");
    await this.until(
      () =>
        this.inputs.some(
          (input) => input.path === admitted!.scratch && input.exists,
        ) &&
        this.inputs.some(
          (input) => input.path === admitted!.entry && input.exists,
        ) &&
        this.latest.some(
          (row) =>
            row.pid === admitted!.process.pid &&
            row.identity === admitted!.process.identity,
        ),
      "Active original build and protected source/cache input snapshot were not observed together",
    );
    this.incompleteAdmission = false;
    return admitted!;
  }

  /** Require an OS query started after this caller's transport response. */
  public async active(admission: BuildAdmission): Promise<void> {
    const request = crypto.randomUUID();
    const file = path.join(this.directory, "observer-request.json");
    const temporary = `${file}.tmp`;
    fs.appendFileSync(
      path.join(this.directory, "active-observation-requests.jsonl"),
      JSON.stringify({ request, process: admission.process }) + "\n",
    );
    fs.writeFileSync(temporary, JSON.stringify({ request }));
    fs.renameSync(temporary, file);
    await this.until(
      () => this.scanRequest === request,
      "OS observer did not start a new scan after the transport response",
    );
    assert.ok(
      this.latest.some(
        (row) =>
          row.pid === admission.process.pid &&
          row.identity === admission.process.identity,
      ),
      "A fresh post-response scan did not observe the original Go build active",
    );
  }

  public async absent(
    admission: BuildAdmission,
    productClosed = false,
  ): Promise<void> {
    await this.until(
      () => {
        const live = this.latest.some((row) =>
          [admission.process, admission.targetOwner, admission.owner].some(
            (owner) => row.pid === owner.pid && row.identity === owner.identity,
          ),
        );
        if (live)
          for (const input of this.inputs)
            assert.equal(
              input.exists,
              true,
              `Source/cache input released before original native owner joined: ${input.path}`,
            );
        return !live;
      },
      "Original admitted native source-process owner remains alive",
      productClosed ? false : "retiring",
    );
  }

  public async joined(): Promise<void> {
    await this.until(
      () =>
        !this.latest.some(
          (row) => this.tracked.get(row.pid)?.identity === row.identity,
        ),
      "Original actor or observed descendants remain alive",
      false,
    );
  }

  /**
   * Verify release after actual product close or serial recovery admission.
   *
   * Both fences follow the original task's cleanup. A remaining scratch is a
   * release failure at that fence, rather than pending timed progress.
   */
  public async retired(admission: BuildAdmission): Promise<void> {
    const failures: unknown[] = [];
    try {
      assert.ok(
        !fs.existsSync(admission.scratch),
        "Original task scratch was not released",
      );
      this.unpublished(admission);
    } catch (error) {
      failures.push(error);
    }
    try {
      fs.appendFileSync(
        path.join(this.directory, "resource-release.jsonl"),
        JSON.stringify({
          at: new Date().toISOString(),
          invocation: admission.invocation,
          scratch: {
            path: admission.scratch,
            exists: fs.existsSync(admission.scratch),
          },
        }) + "\n",
      );
    } catch (error) {
      failures.push(error);
    }
    if (failures.length)
      throw new AggregateError(
        failures,
        "Original resource release was not confirmed",
      );
  }

  /** A partially observed admission cannot authorize input reclamation. */
  public get hasIncompleteAdmission(): boolean {
    return this.incompleteAdmission;
  }

  public unpublished(admission: BuildAdmission): void {
    assert.equal(
      fs.existsSync(
        path.join(
          admission.entry,
          process.platform === "win32" ? "plugin.exe" : "plugin",
        ),
      ),
      false,
      "Cancelled source key published a late executable",
    );
  }

  /** Both original actors must acknowledge closure, even after an error exit. */
  public get isJoined(): boolean {
    return this.observerClosed && this.scannerClosed;
  }

  public async close(): Promise<void> {
    this.child.stdin.end();
    await this.closed;
    if (this.failure) throw this.failure;
  }

  private async until(
    predicate: () => boolean,
    label: string,
    productRequired: "preparing" | "retiring" | false = "preparing",
  ): Promise<void> {
    await waitFor(
      () => {
        if (this.failure) throw this.failure;
        if (productRequired) this.checkProduct(productRequired === "preparing");
        return predicate();
      },
      label,
      {
        check: () => {
          if (this.observerClosed || this.scannerClosed)
            throw new Error(
              "Original OS scanner closed before its required observation",
            );
        },
      },
    );
  }
}

interface TraceEvent {
  event: string;
  invocation?: string;
  instance?: string;
  sequence?: number;
  argv?: string[];
  cwd?: string;
  data?: { phase?: string; key?: string };
}
function traceEvents(root: string): TraceEvent[] {
  const result: TraceEvent[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const text = fs.readFileSync(path.join(root, entry.name), "utf8");
    for (const line of text
      .slice(0, text.lastIndexOf("\n") + 1)
      .split("\n")
      .filter(Boolean))
      result.push(JSON.parse(line));
  }
  return result;
}

function compilerWork(root: string): string | undefined {
  const entries = (directory: string): fs.Dirent[] => {
    try {
      return fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  };
  for (const work of entries(root)) {
    if (!work.isDirectory() || !work.name.startsWith("go-build")) continue;
    const directory = path.join(root, work.name);
    for (const task of entries(directory)) {
      if (!task.isDirectory()) continue;
      for (const name of ["importcfg", "_pkg_.a", "importcfg.link"]) {
        const marker = path.join(directory, task.name, name);
        if ((fs.statSync(marker, { throwIfNoEntry: false })?.size ?? 0) > 0)
          return marker;
      }
    }
  }
  return undefined;
}

/**
 * Exchange identity is process-specific; no content from another session
 * counts.
 */
export function artifactExchanges(pid: number): string[] {
  return fs
    .readdirSync(os.tmpdir())
    .filter((name) => name.startsWith(`ttsc-graph-artifacts-${pid}-`));
}
