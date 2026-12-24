import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

/**
 * Runs unit case files in a bounded pool of worker processes.
 *
 * Cases change the environment, the working directory, signal handlers and
 * builtin functions, so two of them may overlap only in separate processes. A
 * worker belongs to one test package, runs one file at a time in that package's
 * folder and allocates in its own temporary folder. Commands travel over a
 * plain pipe instead of Node's IPC channel, because the product reads
 * `process.send` and `process.connected`.
 *
 * The pool judges every deed the unit guard refused, by the case that caused
 * it: before the file settled it fails that case, and afterwards the run, as
 * does a deed of no known case. The pool also holds every time limit, because a
 * case can block its worker's thread and each timer in it.
 *
 * What an earlier file left in a worker can end or block it while a later one
 * runs. Such an end fails the run, and the later file runs again in a new
 * worker, where only its own end can stop it.
 *
 * @evidence contracts/common.md#principled-implementation Process separation isolates the state cases mutate; each file's outcome comes from the report of the worker that ran it or from the end of a worker that ran nothing else. No verdict depends on when a deed arrives, only on whose it is.
 * @evidence contracts/common.md#clear-and-simple-design The pool owns scheduling, worker lifetime and output capture. Discovery, printing and the verdict belong to TestExecutor, and importing and running a file belong to serveUnitCases.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No failed case is retried. A worker that ends early always fails the run, also where its file runs again to learn that file's own outcome.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state why cases need processes, what a worker owns, why the pipe is not an IPC channel, why deeds and limits are the pool's and when a file runs again.
 * @evidence contracts/portability.md#os-neutral-implementation Node's spawn, descriptors and native paths serve Windows and POSIX alike; TEMP, TMP and TMPDIR cover the readers of both, and USERPROFILE those of the Windows profile's own temporary folder.
 * @evidence contracts/performance.md#efficient-algorithms Work is bounded by the case count and at most `size` cases overlap. The package with the most waiting files per worker gets the next free one, so packages finish together.
 * @evidence contracts/performance.md#reuse-equivalent-work One worker loads the product once for all files it runs. Outcomes are never reused.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Every worker is retired and joined before the run resolves, and a worker whose case or own end takes too long is ended. Temporary folders and logs belong to the caller's run root.
 */
export namespace UnitWorkerPool {
  /**
   * One case file and the package it belongs to.
   *
   * @evidence contracts/common.md#principled-implementation The absolute file and its package folder are exactly the facts scheduling and spawning read.
   * @evidence contracts/common.md#clear-and-simple-design Two fields describe one unit of work without its outcome.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The unit carries no expected outcome.
   * @evidence contracts/common.md#meaningful-documentation Each member states its meaning.
   * @evidence contracts/portability.md#os-neutral-implementation Both paths keep the native spelling the caller discovered.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The interface holds data and chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface defines no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The interface owns no resource.
   */
  export interface ICase {
    /** Absolute path of the case file. */
    file: string;
    /** Folder of its test package; the worker's working directory. */
    directory: string;
  }

  /**
   * Outcome of one exported test, or of a file that could not run its tests.
   *
   * @evidence contracts/common.md#principled-implementation Returned, skipped and failed are the three outcomes an invocation can have; the duration is the worker's own measurement.
   * @evidence contracts/common.md#clear-and-simple-design One flat record serves reports, printing and the verdict.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A skip stays distinct from a return, so it never counts as coverage.
   * @evidence contracts/common.md#meaningful-documentation The headline names both producers of the record.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The record holds no path or platform fact.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The interface holds data and chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface defines no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The interface owns no resource.
   */
  export interface IResult {
    name: string;
    status: "returned" | "skipped" | "failed";
    milliseconds: number;
  }

  /**
   * Names the next file to a worker, or none when it has served its last.
   *
   * The pipe stays open after the last file, because Windows cannot close it in
   * one direction and a deed may still be refused.
   *
   * @evidence contracts/common.md#principled-implementation A worker needs only the file; its folder and environment were fixed when it started.
   * @evidence contracts/common.md#clear-and-simple-design One field forms the whole command, and its absence is the end command.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The command carries no expected outcome.
   * @evidence contracts/common.md#meaningful-documentation The headline states direction and purpose.
   * @evidence contracts/portability.md#os-neutral-implementation The path keeps its native spelling; the worker converts it to a module URL.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The interface holds data and chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface defines no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The interface owns no resource.
   */
  export interface ICommand {
    file?: string;
  }

  /**
   * Tells the pool that a worker settled the file it was given, or that the
   * unit guard refused a deed.
   *
   * `by` names the file and case that caused the deed, which need not be the
   * running ones. It is absent where nothing tells the case. `stack` shows the
   * code that asked.
   *
   * @evidence contracts/common.md#principled-implementation Only a settlement finishes a file, and a deed carries its own origin or none.
   * @evidence contracts/common.md#clear-and-simple-design A discriminated union carries results only where they exist.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing report is never read as success, and an unknown origin is never filled with the running case.
   * @evidence contracts/common.md#meaningful-documentation The paragraph explains whose deed is named and when no name is given.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The union holds no path or platform fact.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The union holds data and chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The union defines no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The union owns no resource.
   */
  export type Report =
    | {
        type: "refused";
        by?: { file: string; name: string };
        deed: string;
        stack: string;
      }
    | { type: "settled"; results: IResult[] };

  /**
   * What the pool runs and whom it tells.
   *
   * @evidence contracts/common.md#principled-implementation The caller supplies the work, the bound, the run root and the environment it owns; the pool derives each worker's private folder from them.
   * @evidence contracts/common.md#clear-and-simple-design Callbacks deliver each outcome as it happens and leave formatting to the caller.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No member can suppress or rewrite an outcome.
   * @evidence contracts/common.md#meaningful-documentation Every member states its meaning, and the limits state their unit.
   * @evidence contracts/portability.md#os-neutral-implementation Paths keep their native spelling and the environment is passed through without shell syntax.
   * @evidence contracts/performance.md#efficient-algorithms `size` bounds the overlapping processes, `limit` the time of one file, and `grace` the time of a refused one and of a worker's end.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface defines no reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources `root` names the caller-owned folder that holds every worker's files.
   */
  export interface IProps {
    cases: readonly ICase[];
    /** Most workers that run a case at the same time. */
    size: number;
    /** Existing folder for the workers' temporary folders and logs. */
    root: string;
    /** Environment of the workers, before their temporary folders. */
    environment: NodeJS.ProcessEnv;
    /** Milliseconds one file may run before its worker is ended. */
    limit: number;
    /**
     * Milliseconds in place of `limit` once nothing useful is left: for a file
     * after its refused deed, which may wait for what was refused, and for a
     * worker after its last file.
     */
    grace: number;
    /** Milliseconds after which, and again after which, a file is announced. */
    notice: number;
    /** Starts a worker; Node's own function by default. */
    spawn?: typeof spawn;
    /** Ends the workers of an interrupted run; this process by default. */
    owner?: Pick<NodeJS.Process, "exit" | "once" | "removeListener">;
    /**
     * Receives each file's outcome and everything it printed, once.
     *
     * @evidence contracts/common.md#principled-implementation The case object identifies the file, so equal names in two packages stay apart.
     * @evidence contracts/common.md#clear-and-simple-design One call carries the results together with the output that explains them.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A file whose worker ended early or ran too long arrives here as failed, never as missing.
     * @evidence contracts/common.md#meaningful-documentation The headline states what arrives and how often.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature holds no path or platform fact of its own.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature defines no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires nothing; the caller decides what it keeps.
     */
    onSettled: (unit: ICase, results: IResult[], output: string) => void;
    /**
     * Receives a file that is still running, and for how long.
     *
     * @evidence contracts/common.md#principled-implementation The time counts from the moment the file was handed to its worker.
     * @evidence contracts/common.md#clear-and-simple-design The call only informs; ending a file belongs to `limit`.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A notice is no outcome, and the file still has to settle.
     * @evidence contracts/common.md#meaningful-documentation The headline states what arrives, and `notice` states how often.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature holds no path or platform fact of its own.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature defines no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires nothing; the pool owns the timer and clears it when the file settles.
     */
    onNotice: (unit: ICase, milliseconds: number) => void;
    /**
     * Receives a failure that belongs to no single file, and what explains it:
     * an end of a worker that ran several, with what it printed, or a refused
     * deed of a settled or unknown case, with its stack.
     *
     * @evidence contracts/common.md#principled-implementation The message about an end names the last file the worker had settled, and the one it was given; a deed names the case that caused it, if any is known.
     * @evidence contracts/common.md#clear-and-simple-design A separate callback keeps file outcomes free of worker failures.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The caller learns of a broken worker even when every file has passed.
     * @evidence contracts/common.md#meaningful-documentation The headline separates these failures from that of a file and lists each.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The signature holds no path or platform fact of its own.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The signature chooses no algorithm.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature defines no reuse.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires nothing; the pool closes the worker's pipe and log.
     */
    onBroken: (message: string, explanation: string) => void;
  }

  /**
   * Run every case file to one outcome and join all workers.
   *
   * @evidence contracts/common.md#principled-implementation Each of `size` lanes keeps one worker, hands it one file and waits for that file's settlement or the worker's end before it goes on.
   * @evidence contracts/common.md#clear-and-simple-design Lanes share one queue per package and one choice rule; there is no priority or dependency between cases.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A file runs again only when its worker had run others before and ended without its outcome. That end is reported as a failure of its own, so the run cannot pass.
   * @evidence contracts/common.md#meaningful-documentation The headline states completion: every file has its outcome and no worker is left.
   * @evidence contracts/portability.md#os-neutral-implementation Workers are spawned without a shell and observed through Node's process and stream events on every platform.
   * @evidence contracts/performance.md#efficient-algorithms Every choice of a package costs O(P) for P packages; the rest is one round trip per file.
   * @evidence contracts/performance.md#reuse-equivalent-work A lane keeps its worker while the package has files, so the product is loaded once per worker instead of once per file.
   * @evidence contracts/performance.md#bound-retention-and-release-resources All lanes and retirements are awaited, and the exit listener that ends the workers of an interrupted run is removed.
   */
  export async function run(props: IProps): Promise<void> {
    const queues = new Map<string, ICase[]>();
    for (const unit of props.cases) {
      const queue = queues.get(unit.directory);
      if (queue) queue.push(unit);
      else queues.set(unit.directory, [unit]);
    }

    const active = new Map<string, number>();
    /** The package with the most waiting work per worker that would share it. */
    const choose = (): string | undefined => {
      let chosen: string | undefined;
      let most = 0;
      for (const [directory, queue] of queues) {
        const share = queue.length / ((active.get(directory) ?? 0) + 1);
        if (queue.length && (chosen === undefined || share > most)) {
          chosen = directory;
          most = share;
        }
      }
      return chosen;
    };

    // ttsc refuses to record a build when a folder and its parent both gained an
    // entry meanwhile. A worker allocates in its folder at any time, so nothing
    // may be added above it while cases run: every lane has its folder before
    // the first worker starts.
    const lanes = Array.from(
      { length: Math.min(props.size, props.cases.length) },
      (_, index) => path.join(props.root, String(index)),
    );
    for (const folder of lanes) fs.mkdirSync(folder, { recursive: true });

    const workers = new Set<Worker>();
    const interrupt = (): void => {
      for (const worker of workers) worker.kill();
    };
    // A signal ends Node without an exit event, which would leave the workers.
    const owner = props.owner ?? process;
    const stop = (): void => owner.exit(1);
    owner.once("exit", interrupt);
    owner.once("SIGINT", stop);
    owner.once("SIGTERM", stop);
    const retirements: Promise<void>[] = [];
    const lane = async (folder: string): Promise<void> => {
      /** The file without an outcome, which opens the lane's next worker. */
      let again: ICase | undefined;
      for (
        let directory = choose();
        directory !== undefined;
        directory = again?.directory ?? choose()
      ) {
        const queue = queues.get(directory)!;
        const worker = new Worker(props, directory, folder);
        workers.add(worker);
        active.set(directory, (active.get(directory) ?? 0) + 1);
        for (
          let unit = again ?? queue.shift();
          unit !== undefined;
          unit = worker.alive ? queue.shift() : undefined
        )
          again = (await worker.settle(unit)) ? undefined : unit;
        active.set(directory, active.get(directory)! - 1);
        retirements.push(
          worker.retire().finally(() => void workers.delete(worker)),
        );
      }
    };
    try {
      await Promise.all(lanes.map(lane));
      await Promise.all(retirements);
    } finally {
      owner.removeListener("exit", interrupt);
      owner.removeListener("SIGINT", stop);
      owner.removeListener("SIGTERM", stop);
      interrupt();
    }
  }

  const LOADER = new URL(
    "../../../../config/register-unit-loader.mjs",
    import.meta.url,
  ).href;
  const GUARD = fileURLToPath(
    new URL("./installUnitProcessGuard.cjs", import.meta.url),
  );
  const ENTRY = fileURLToPath(new URL("./unitWorker.ts", import.meta.url));
  const ARGUMENTS = ["--require", GUARD, "--import", LOADER, ENTRY];
  /** Names of a temporary folder, and of the Windows profile that holds one. */
  const TEMPORARY = ["TEMP", "TMP", "TMPDIR", "USERPROFILE"];

  /** One worker process, its pipe and the log that holds its output. */
  class Worker {
    /** Whether the worker can still take a file. */
    public alive = true;

    private readonly child: ChildProcess;
    private readonly channel: Duplex;
    private readonly log: number;
    private readonly closed: Promise<string>;
    private printed = 0;
    private pending = "";
    private listener: ((report: Report) => void) | undefined;
    private previous: ICase | undefined;
    /** Whether a failure already told the caller how the worker ended. */
    private explained = false;
    /** Told deeds outside the running file; a leaked interval repeats one. */
    private readonly outside = new Set<string>();

    public constructor(
      private readonly props: IProps,
      private readonly directory: string,
      /** The lane's folder, for the worker's temporary folder and log. */
      folder: string,
    ) {
      const temporary = fs.mkdtempSync(path.join(folder, "w"));
      // A file keeps both streams in order, and unlike a pipe it cannot be held
      // open by a process that outlives the worker.
      this.log = fs.openSync(`${temporary}.log`, "a+");
      this.child = (props.spawn ?? spawn)(process.execPath, ARGUMENTS, {
        cwd: directory,
        env: {
          // Windows matches names in any case, so replace every spelling.
          ...Object.fromEntries(
            Object.entries(props.environment).filter(
              ([name]) => !TEMPORARY.includes(name.toUpperCase()),
            ),
          ),
          ...Object.fromEntries(TEMPORARY.map((name) => [name, temporary])),
        },
        stdio: ["ignore", this.log, this.log, "pipe"],
        windowsHide: true,
      });
      // Without a free descriptor Node reports an error and sets up no stream.
      this.channel = (this.child.stdio?.[3] ??
        new Duplex({
          read: () => undefined,
          write: (_chunk, _encoding, done) => done(),
        })) as Duplex;
      this.channel.setEncoding("utf8");
      this.channel.on("data", (text: string) => this.receive(text));
      // The end of the worker is read from its close event alone.
      this.channel.on("error", () => undefined);
      this.closed = new Promise((resolve) => {
        const end = (reason: string): void => {
          this.alive = false;
          resolve(reason);
        };
        this.child.once("error", (error) => end(String(error)));
        this.child.once("close", (code, signal) =>
          end(signal ? `signal ${signal}` : `exit code ${code}`),
        );
      });
    }

    /**
     * Run one file and report its outcome.
     *
     * @returns `false` if the worker ended without the file's outcome and what
     *   an earlier file left there can be the cause.
     */
    public async settle(unit: ICase): Promise<boolean> {
      const { props } = this;
      const started = Date.now();
      let limit = this.endAfter(props.limit);
      const refused = new Set<string>();
      // An interval repeats its deed, so each is kept once.
      const explanations = new Set<string>();
      const settled = new Promise<IResult[]>((resolve) => {
        this.listener = (report) => {
          if (report.type === "settled") resolve(report.results);
          else if (report.by?.file !== unit.file) this.refuseOutside(report);
          else {
            if (refused.size === 0 && !limit.exceeded) {
              limit.stop();
              limit = this.endAfter(props.grace);
            }
            const { name } = report.by;
            refused.add(name);
            explanations.add(
              `${name} tried to ${report.deed}\n${report.stack}\n`,
            );
          }
        };
      });
      const notice = setInterval(
        () => props.onNotice(unit, Date.now() - started),
        props.notice,
      );
      this.send({ file: unit.file });
      const outcome = await Promise.race([settled, this.closed]);
      clearInterval(notice);
      limit.stop();
      this.listener = undefined;

      const deeds = [...explanations].join("");
      if (typeof outcome !== "string") {
        this.previous = unit;
        props.onSettled(
          unit,
          // The product may have caught the refusal; the case still fails.
          outcome.map((result) =>
            refused.has(result.name) ? { ...result, status: "failed" } : result,
          ),
          this.output() + deeds,
        );
        return true;
      }
      this.explained = true;
      const reason = limit.exceeded
        ? `the file ran longer than ${limit.milliseconds.toLocaleString()} ms${deeds && " after a refused deed"}`
        : outcome;
      // A refused deed fails the file, whatever else ended the worker.
      if (refused.size === 0 && this.previous !== undefined) {
        props.onBroken(
          `A worker ended before ${unit.file} settled (${reason}). Other files had run in it, the last of them ${this.previous.file}, and any of them can be the cause. The unsettled file runs again in a new worker.`,
          this.output(),
        );
        return false;
      }
      props.onSettled(
        unit,
        [
          {
            name: path.basename(unit.file, ".ts"),
            status: "failed",
            milliseconds: Date.now() - started,
          },
        ],
        `${this.output()}${deeds}The worker ended before the case settled (${reason}): ${unit.file}\n`,
      );
      return true;
    }

    /** Let the worker end by itself, and report one that does not or fails. */
    public async retire(): Promise<void> {
      this.send({});
      const limit = this.endAfter(this.props.grace);
      const reason = await this.closed;
      limit.stop();
      if (!this.explained && reason !== "exit code 0") {
        const end = limit.exceeded
          ? `did not end within ${limit.milliseconds.toLocaleString()} ms`
          : `ended with ${reason}`;
        this.props.onBroken(
          `A worker of ${this.directory} ${end} after its cases, the last of them ${this.previous?.file}`,
          this.output(),
        );
      }
      this.channel.destroy();
      fs.closeSync(this.log);
    }

    public kill(): void {
      if (this.alive) this.child.kill("SIGKILL");
    }

    /** Kill the worker after this time unless it is stopped before. */
    private endAfter(milliseconds: number) {
      const limit = {
        exceeded: false,
        milliseconds,
        stop: (): void => clearTimeout(timer),
      };
      const timer = setTimeout(() => {
        limit.exceeded = true;
        this.kill();
      }, milliseconds);
      return limit;
    }

    private send(command: ICommand): void {
      this.channel.write(JSON.stringify(command) + "\n");
    }

    private receive(text: string): void {
      const lines = (this.pending + text).split("\n");
      this.pending = lines.pop()!;
      for (const line of lines) {
        const report = JSON.parse(line) as Report;
        if (this.listener) this.listener(report);
        else if (report.type === "refused") this.refuseOutside(report);
      }
    }

    /**
     * Fail the run for a deed that cannot fail its file: the file has its
     * outcome already, or nothing tells whose deed it is.
     */
    private refuseOutside({
      by,
      deed,
      stack,
    }: Extract<Report, { type: "refused" }>): void {
      const message = by
        ? `${by.name} tried to ${deed} after it had settled: ${by.file}`
        : `Something outside every known case of ${this.directory} tried to ${deed}`;
      const key = `${message}\n${stack}`;
      if (this.outside.has(key)) return;
      this.outside.add(key);
      this.props.onBroken(message, `${stack}\n`);
    }

    /** What the worker printed since the last call. */
    private output(): string {
      const length = fs.fstatSync(this.log).size - this.printed;
      const bytes = Buffer.alloc(length);
      const read = fs.readSync(this.log, bytes, 0, length, this.printed);
      this.printed += read;
      return bytes.toString("utf8", 0, read);
    }
  }
}
