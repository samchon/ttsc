import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Worker, parentPort } from "node:worker_threads";

import type { ITtscBenchmarkPerformanceRelease as Report } from "./structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * Follows the resident memory of one process and everything it starts.
 *
 * The sum counts a page that two processes share once for each. Both variants
 * are counted alike. A process stays followed when its parent ends before it.
 */
export class TtscBenchmarkPerformanceReleaseMemory {
  /** Maximum wait in milliseconds for startup, a fresh table or shutdown. */
  private static readonly WAIT_MS = 20_000;
  /** The program that writes the tables of macOS, once it is compiled. */
  private static program: string | undefined;
  /** Bytes per Linux page, unset until this reader opens its first table. */
  private static pageBytes: number | undefined;

  private readonly members: Map<number, number> = new Map();
  private root: number = 0;
  private running: boolean = true;
  private failure: unknown;
  /** Independent deliveries with at least one complete table. */
  private taken: number = 0;
  private current: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[] =
    [];
  private largest: Report.IReading | undefined;
  /** Last table before edits, absent until the first reset. */
  private before?: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[];
  /** First table at the edit maximum, empty until a positive reading. */
  private atPeak: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[] =
    [];
  /** Resolves after the Linux loop or external collector stops. */
  private loop: Promise<void> = Promise.resolve();
  /** Only an external collector needs a termination signal. */
  private stopCollector?: () => void;

  /** Edit group starts in monotonic nanoseconds since the last reset. */
  private readonly phases: { at: bigint; name: string }[] = [];
  /** Earliest accepted sample in nanoseconds, zero before following. */
  private since = 0n;
  /** Last eligible peak time in monotonic nanoseconds, unset while open. */
  private through: bigint | undefined;
  /** Collection time of the latest independent reading, in nanoseconds. */
  private sampled = 0n;

  /** Current edit group, empty when no group has been named. */
  public set phase(name: string) {
    this.phases.push({ at: this.clock(), name });
  }

  public get phase(): string {
    return this.phases.at(-1)?.name ?? "";
  }

  private constructor(
    private readonly worker?: Worker,
    private readonly clock: () => bigint = process.hrtime.bigint,
  ) {}

  /**
   * A silent reader may stay alive without completing its first table (#3419).
   * Clear the deadline on delivery, before the awaiting caller resumes.
   */
  private static startup(fail: (error: Error) => void) {
    const first = Promise.withResolvers<void>();
    const timer = setTimeout(
      () => fail(new Error("Memory sampler startup timed out")),
      this.WAIT_MS,
    ).unref();
    return {
      promise: first.promise,
      finish() {
        clearTimeout(timer);
        first.resolve();
      },
    };
  }

  /**
   * Returns a follower that has read one process table. A process started after
   * that is seen from its start: on Windows the reader itself needs longer to
   * start than a short command runs.
   *
   * @param collector Process supplying tables, by default the platform reader.
   */
  public static async ready(
    collector = this.open(),
  ): Promise<TtscBenchmarkPerformanceReleaseMemory> {
    const memory = new TtscBenchmarkPerformanceReleaseMemory();
    if (collector) await memory.stream(collector);
    else this.linux();
    return memory;
  }

  /**
   * Read Linux tables independently of synchronous writes during watch memory
   * turns (#3128). Other systems already have separate collectors.
   */
  public static async watch(
    sampler?: Worker,
    clock: () => bigint = process.hrtime.bigint,
  ): Promise<TtscBenchmarkPerformanceReleaseMemory> {
    if (sampler === undefined && process.platform !== "linux")
      return this.ready();
    const worker =
      sampler ??
      new Worker(new URL("./executable/watchMemory.ts", import.meta.url));
    const memory = new TtscBenchmarkPerformanceReleaseMemory(worker, clock);
    const fail = (error: unknown) => {
      if (!memory.running) return;
      memory.failure ??= error;
      first.finish();
    };
    const first = this.startup(fail);
    worker.on("error", fail);
    worker.once("exit", (code) =>
      fail(new Error(`Linux watch sampler exited with code ${code}`)),
    );
    worker.on(
      "message",
      ({ at, table }: TtscBenchmarkPerformanceReleaseMemory.ISample) => {
        if (!memory.running) return;
        if (!memory.root) {
          first.finish();
          return;
        }
        if (at < memory.since) return;
        memory.sampled = at;
        memory.observe(table);
        ++memory.taken;
      },
    );
    await first.promise;
    if (memory.failure !== undefined) await memory.stop();
    return memory;
  }

  /** Send each Linux table with the time its collection began. */
  public static async main(): Promise<void> {
    if (!parentPort) throw new Error("Watch sampler needs a parent port");
    for (;;) {
      const at = process.hrtime.bigint();
      parentPort.postMessage({ at, table: this.linux() });
      await sleep(20);
    }
  }

  /**
   * Starts to follow a process.
   *
   * @param root Identifier of the process at the top of the tree.
   */
  public follow(root: number): void {
    this.root = root;
    this.since = this.clock();
    if (this.stopCollector || this.worker) return;
    this.loop = this.repeat().catch((error: unknown): void => {
      if (this.running) this.failure ??= error;
    });
  }

  /**
   * Largest sum in the current peak window in MiB, or undefined when no table
   * had the process.
   */
  public get peak(): number | undefined {
    return this.largest?.total;
  }

  /** Breakdown at the first maximum in the current peak window. */
  public get breakdown(): Report.IReading | undefined {
    if (!this.largest || !this.before) return this.largest;
    return {
      ...this.largest,
      processes: TtscBenchmarkPerformanceReleaseMemory.descendants(
        this.root,
        this.before,
        this.atPeak,
      ),
    };
  }

  /** Match sampled descendants to their last readings before edits. */
  public static descendants(
    root: number,
    before: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[],
    sampled: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[],
  ): Report.IProcessMemory[] {
    const prior = new Map(before.map((row) => [row.pid, row]));
    const processes: Report.IProcessMemory[] = [];
    for (const row of sampled) {
      if (row.pid === root) continue;
      const entry: Report.IProcessMemory = {
        command: row.command?.replace(/[^a-zA-Z0-9_.+-]/g, "_") || "unknown",
        resident: row.resident,
      };
      const old = prior.get(row.pid);
      if (old && old.started === row.started) entry.before = old.resident;
      processes.push(entry);
    }
    return processes;
  }

  /** Keep both readings from the first table with the largest sum. */
  public static maximum(
    previous: Report.IReading | undefined,
    root: number,
    members: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[],
    phase: string,
  ): Report.IReading | undefined {
    const total = this.sum(members);
    if (total <= (previous?.total ?? 0)) return previous;
    const launcher = members.find((row) => row.pid === root)?.resident ?? 0;
    return { phase, total, launcher, descendants: total - launcher };
  }

  /**
   * Returns the sum of a table that was read after this call, in MiB.
   *
   * @param except Identifiers of the processes that do not count.
   */
  public async now(except: readonly number[] = []): Promise<number> {
    const table = await this.next();
    return TtscBenchmarkPerformanceReleaseMemory.sum(
      table.filter((entry) => !except.includes(entry.pid)),
    );
  }

  /**
   * Split idle memory, matching processes by PID and start time (#3063). A
   * helper can outlive the launcher. It cannot stand for a running watch when
   * the table omits that launcher's memory (#3257).
   *
   * @param settle Close the peak window before this wait for idle. Without
   *   it, request a fresh reading immediately and keep the window unchanged.
   */
  public async idle(
    settle?: () => Promise<void>,
  ): Promise<Report.IReading | undefined> {
    // The worker sends tables in collection order. The fresh idle table
    // drains every earlier one without delaying the idle request (#3535).
    if (settle) {
      this.through ??= this.clock();
      await settle();
    }
    const table = await this.next();
    const reading = TtscBenchmarkPerformanceReleaseMemory.maximum(
      undefined,
      this.root,
      table,
      "",
    );
    if (!reading || reading.launcher === 0) return undefined;
    if (this.before)
      reading.processes = TtscBenchmarkPerformanceReleaseMemory.descendants(
        this.root,
        this.before,
        table,
      );
    return reading;
  }

  /** Take one complete table that started after the request. */
  private async next(): Promise<
    readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[]
  > {
    // The table being read now may have begun before the call.
    const wanted: number = this.taken + 2;
    const after = this.worker ? this.clock() : 0n;
    // One deadline per request. Stale tables and partial reads cannot renew it.
    const timer = setTimeout(() => {
      if (this.running)
        this.failure ??= new Error("Memory sampler reading timed out");
    }, TtscBenchmarkPerformanceReleaseMemory.WAIT_MS).unref();
    try {
      for (;;) {
        if (this.failure !== undefined) throw this.failure;
        if (!this.running) throw new Error("Memory sampler stopped");
        if (this.taken >= wanted && this.sampled >= after) return this.current;
        await sleep(5);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Forgets the peak, so that the next one belongs to what follows. */
  public reset(): void {
    this.before = this.current;
    this.atPeak = [];
    this.largest = undefined;
    this.since = this.clock();
    this.through = undefined;
    this.phases.length = 0;
  }

  /** Join the reader once. A shutdown failure cannot hide a sampling error. */
  public async stop(): Promise<number | undefined> {
    if (this.running) {
      this.running = false;
      this.stopCollector?.();
      if (this.worker) this.loop = this.terminateWorker(this.worker);
    }
    await this.loop;
    if (this.failure !== undefined) throw this.failure;
    return this.peak;
  }

  /** Retain the first error even if worker termination also rejects. */
  private async terminateWorker(worker: Worker): Promise<void> {
    const expired = Promise.withResolvers<void>();
    const timer = setTimeout(() => {
      this.failure ??= new Error("Memory sampler stop timed out");
      worker.unref();
      expired.resolve();
    }, TtscBenchmarkPerformanceReleaseMemory.WAIT_MS).unref();
    try {
      await Promise.race([worker.terminate(), expired.promise]);
    } catch (error) {
      this.failure ??= error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Sample Linux commands in this process outside watch memory turns. */
  private async repeat(): Promise<void> {
    while (this.running) {
      this.observe(TtscBenchmarkPerformanceReleaseMemory.linux());
      ++this.taken;
      await sleep(20);
    }
  }

  /** Apply one complete table in collection order. */
  private observe(
    table: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[],
  ): void {
    this.current = TtscBenchmarkPerformanceReleaseMemory.followed(
      this.root,
      this.members,
      table,
    );
    // Later tables still supply idle readings and the baseline for edits.
    // Collectors without timestamps keep the peak seen at closure.
    if (
      this.through !== undefined &&
      (!this.worker || this.sampled > this.through)
    )
      return;
    const phase = this.worker
      ? (this.phases.findLast((part) => part.at <= this.sampled)?.name ?? "")
      : this.phase;
    const peak = TtscBenchmarkPerformanceReleaseMemory.maximum(
      this.largest,
      this.root,
      this.current,
      phase,
    );
    if (this.before && peak !== this.largest) this.atPeak = this.current;
    this.largest = peak;
  }

  /**
   * Returns the entries of a table that belong to a process and everything it
   * started.
   *
   * Windows leaves the identifier of an ended parent in its children and gives
   * it to a later process, which would then count them all. So a child must
   * have started after its parent, and a member is known by its start too.
   *
   * @param root Identifier of the process at the top of the tree.
   * @param members Start of each process of the tree by its identifier, as the
   *   last table left it. Infinity marks a retired launcher PID.
   * @param table Every process of the system.
   */
  public static followed(
    root: number,
    members: Map<number, number>,
    table: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[],
  ): TtscBenchmarkPerformanceReleaseMemory.IProcess[] {
    const alive: Map<number, number> = new Map(
      table.map((entry) => [entry.pid, entry.started]),
    );
    // Keep the launcher's start for a child first seen just after its exit.
    // Once another process owns the PID, even its surviving children can
    // never belong to the original launcher (#3403).
    for (const [pid, started] of members)
      if (pid !== root && alive.get(pid) !== started) members.delete(pid);
    if (!members.has(root)) {
      const started: number | undefined = alive.get(root);
      if (started === undefined) return [];
      members.set(root, started);
    } else if (alive.has(root) && alive.get(root) !== members.get(root))
      members.set(root, Infinity);
    for (let grown: boolean = true; grown; ) {
      grown = false;
      for (const entry of table) {
        const since: number | undefined = members.get(entry.parent);
        if (
          since !== undefined &&
          (alive.get(entry.parent) ?? since) === since &&
          entry.started >= since &&
          !members.has(entry.pid)
        ) {
          members.set(entry.pid, entry.started);
          grown = true;
        }
      }
    }
    return table.filter((entry) => members.get(entry.pid) === entry.started);
  }

  private static sum(
    processes: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[],
  ): number {
    return processes.reduce((total, entry) => total + entry.resident, 0);
  }

  /** Open the platform collector. Linux reads /proc directly. */
  private static open(): ChildProcess | undefined {
    if (process.platform === "linux") return undefined;
    const start = (command: string, args: string[]) =>
      spawn(command, args, {
        stdio: ["ignore", "pipe", "inherit"],
        windowsHide: true,
      });
    if (process.platform === "darwin") return start(this.macos(), []);
    if (process.platform === "win32")
      return start("powershell", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "while ($true) { " +
          "$rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,CreationDate | " +
          'ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.CreationDate.Ticks)" }; ' +
          '[Console]::Out.WriteLine(($rows -join "`n") + "`n."); ' +
          "Start-Sleep -Milliseconds 20 }",
      ]);
    throw new Error(`no process table can be read on ${process.platform}`);
  }

  /** Reads /proc, which starts no process beside the measured ones. */
  private static linux(): TtscBenchmarkPerformanceReleaseMemory.IProcess[] {
    const pageBytes = (this.pageBytes ??= this.linuxPageSize(
      fs.readFileSync("/proc/self/auxv"),
      process.arch.endsWith("64") || process.arch === "s390x" ? 8 : 4,
      os.endianness(),
    ));
    const table: TtscBenchmarkPerformanceReleaseMemory.IProcess[] = [];
    for (const name of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      let text: string;
      try {
        text = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      } catch {
        // The process ended after the directory was listed.
        continue;
      }
      table.push(this.linuxRow(Number(name), text, pageBytes));
    }
    return table;
  }

  /**
   * Read AT_PAGESZ from the native unsigned long pairs in proc_pid_auxv(5).
   * Linux uapi/linux/auxvec.h assigns it tag 6. The zero tag ends the list.
   * Guessing 4096 here would undercount larger pages (#3405).
   */
  public static linuxPageSize(
    vector: Buffer,
    wordBytes: 4 | 8,
    order: "BE" | "LE",
  ): number {
    const view = new DataView(vector.buffer, vector.byteOffset, vector.length);
    const read = (offset: number) =>
      wordBytes === 8
        ? Number(view.getBigUint64(offset, order === "LE"))
        : view.getUint32(offset, order === "LE");
    for (let i = 0; i + 2 * wordBytes <= vector.length; i += 2 * wordBytes) {
      const tag = read(i);
      if (tag === 0) break;
      if (tag === 6) {
        const size = read(i + wordBytes);
        if (size > 0 && Number.isSafeInteger(size)) return size;
        break;
      }
    }
    throw new Error("Missing or invalid Linux page size");
  }

  /** Convert stat field 24 from pages to MiB, allowing parentheses in comm. */
  public static linuxRow(
    pid: number,
    text: string,
    pageBytes: number,
  ): TtscBenchmarkPerformanceReleaseMemory.IProcess {
    const end = text.lastIndexOf(")");
    const fields = text.slice(end + 2).split(" ");
    return {
      pid,
      command: text.slice(text.indexOf("(") + 1, end),
      parent: Number(fields[1]),
      started: Number(fields[19]),
      resident: (Number(fields[21]) * pageBytes) / 1_048_576,
    };
  }

  /**
   * Returns the program that writes the tables of macOS. The first call
   * compiles it into a temporary directory, which goes when this process ends.
   */
  private static macos(): string {
    if (this.program === undefined) {
      const directory: string = fs.mkdtempSync(
        path.join(os.tmpdir(), "ttsc-memory-"),
      );
      process.once("exit", () =>
        fs.rmSync(directory, { force: true, recursive: true }),
      );
      const program: string = path.join(directory, "memory");
      execFileSync(
        "cc",
        [
          "-O2",
          "-o",
          program,
          fileURLToPath(
            new URL(
              "TtscBenchmarkPerformanceReleaseMemory.macos.c",
              import.meta.url,
            ),
          ),
        ],
        { stdio: "inherit" },
      );
      this.program = program;
    }
    return this.program;
  }

  /**
   * Fold each complete table into the peak before reading another (#3259).
   *
   * Several tables in one chunk count as one delivery for idle reads.
   */
  private async stream(child: ChildProcess): Promise<void> {
    const stopped = Promise.withResolvers<void>();
    this.loop = stopped.promise;
    let finished = false;
    let deadline: NodeJS.Timeout | undefined;
    const finish = () => {
      finished = true;
      clearTimeout(deadline);
      stopped.resolve();
    };
    const refused = (error: unknown) => {
      if (finished) return;
      finish();
      this.failure ??= error;
      child.stdout?.destroy();
      if (child.pid !== undefined) child.unref();
    };
    this.stopCollector = () => {
      if (finished) return;
      try {
        // Signal delivery can succeed without an exit event (#3406). Use the
        // watch shutdown budget only while termination remains unconfirmed.
        if (!child.kill("SIGKILL"))
          refused(new Error("Cannot stop memory collector"));
        else if (!finished)
          deadline = setTimeout(
            () => refused(new Error("Memory collector stop timed out")),
            TtscBenchmarkPerformanceReleaseMemory.WAIT_MS,
          ).unref();
      } catch (error) {
        refused(error);
      }
    };
    const fail = (error: Error) => {
      if (!this.running) return;
      this.running = false;
      this.failure ??= error;
      first.finish();
      this.stopCollector?.();
    };
    const first = TtscBenchmarkPerformanceReleaseMemory.startup(fail);
    const exit = () => {
      if (finished) return;
      finish();
      if (this.running) fail(new Error("Memory collector exited"));
    };
    child.on("error", (error) => {
      if (this.running) fail(error);
      else refused(error);
    });
    child.once("exit", exit);
    child.once("close", exit);
    const output = child.stdout;
    if (!output) {
      fail(new Error("Memory collector has no output"));
      await stopped.promise;
      throw this.failure;
    }
    output.on("error", fail);
    const ended = () => fail(new Error("Memory collector output ended"));
    output.once("end", ended);
    output.once("close", ended);
    let complete = false;
    const read = TtscBenchmarkPerformanceReleaseMemory.tables((table) => {
      complete = true;
      if (this.root) this.observe(table);
    });
    output.setEncoding("utf8").on("data", (chunk: string) => {
      if (!this.running) return;
      complete = false;
      read(chunk);
      if (!complete) return;
      if (this.root) ++this.taken;
      else first.finish();
    });
    await first.promise;
    if (this.failure !== undefined) {
      await stopped.promise;
      throw this.failure;
    }
  }

  /**
   * Returns a function that takes the output of such a program piece by piece.
   *
   * A line has the identifier, the identifier of the parent, the memory in
   * bytes and the start, which Windows leaves out for its idle process. A dot
   * ends a table.
   *
   * @param receive Takes each table when its end was read.
   */
  public static tables(
    receive: (table: TtscBenchmarkPerformanceReleaseMemory.IProcess[]) => void,
  ): (chunk: string) => void {
    let table: TtscBenchmarkPerformanceReleaseMemory.IProcess[] = [];
    let rest: string = "";
    return (chunk) => {
      const lines: string[] = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (line.trim() === ".") {
          receive(table);
          table = [];
          continue;
        }
        const [pid, parent, bytes, started] = line.split(" ").map(Number);
        table.push({
          pid: pid!,
          parent: parent!,
          started: started!,
          resident: bytes! / 1_048_576,
        });
      }
    };
  }
}

/** Values the memory follower reads. */
export namespace TtscBenchmarkPerformanceReleaseMemory {
  /** One Linux watch reading, delivered in collection order. */
  export interface ISample {
    /** Monotonic nanoseconds at collection start. */
    at: bigint;
    /** The process table at this reading. */
    table: IProcess[];
  }

  /** One row of the system's process table. */
  export interface IProcess {
    /** Process identifier. */
    pid: number;

    /** Short kernel command name when available, absent outside Linux. */
    command?: string;

    /** Identifier of the process that started it. */
    parent: number;

    /** When it started, in a unit of the system that only grows. */
    started: number;

    /**
     * Resident memory in MiB. On macOS it is the physical footprint, because
     * there the resident memory counts pages that the process has returned.
     */
    resident: number;
  }
}
