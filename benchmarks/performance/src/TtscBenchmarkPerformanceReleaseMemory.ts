import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Follows the resident memory of one process and everything it starts.
 *
 * The sum counts a page that two processes share once for each. Both variants
 * are counted alike. A process stays followed when its parent ends before it.
 */
export class TtscBenchmarkPerformanceReleaseMemory {
  private readonly members: Map<number, number> = new Map();
  private root: number = 0;
  private running: boolean = true;
  private failure: unknown;
  private taken: number = 0;
  private current: readonly TtscBenchmarkPerformanceReleaseMemory.IProcess[] =
    [];
  private largest: number = 0;
  private loop: Promise<void> = Promise.resolve();

  private constructor(
    private readonly source: TtscBenchmarkPerformanceReleaseMemory.ISource,
  ) {}

  /**
   * Returns a follower that has read one process table. A process started after
   * that is seen from its start: on Windows the reader itself needs longer to
   * start than a short command runs.
   */
  public static async ready(): Promise<TtscBenchmarkPerformanceReleaseMemory> {
    const memory = new TtscBenchmarkPerformanceReleaseMemory(this.open());
    await memory.source.read();
    return memory;
  }

  /**
   * Starts to follow a process.
   *
   * @param root Identifier of the process at the top of the tree.
   */
  public follow(root: number): void {
    this.root = root;
    this.loop = this.repeat().catch((error: unknown): void => {
      // Closing the source ends the read that waits for it.
      if (this.running) this.failure = error;
    });
  }

  /**
   * Largest sum since the start or the last reset, in MiB, or undefined when no
   * table had the process.
   */
  public get peak(): number | undefined {
    return this.largest === 0 ? undefined : this.largest;
  }

  /**
   * Returns the sum of a table that was read after this call, in MiB.
   *
   * @param except Identifiers of the processes that do not count.
   */
  public async now(except: readonly number[] = []): Promise<number> {
    // The table being read now may have begun before the call.
    const wanted: number = this.taken + 2;
    while (this.taken < wanted) {
      if (this.failure !== undefined) throw this.failure;
      await sleep(5);
    }
    return TtscBenchmarkPerformanceReleaseMemory.sum(
      this.current.filter((entry) => !except.includes(entry.pid)),
    );
  }

  /** Forgets the peak, so that the next one belongs to what follows. */
  public reset(): void {
    this.largest = 0;
  }

  /** Stops following and returns the {@link peak}. */
  public async stop(): Promise<number | undefined> {
    this.running = false;
    this.source.close();
    await this.loop;
    if (this.failure !== undefined) throw this.failure;
    return this.peak;
  }

  private async repeat(): Promise<void> {
    while (this.running) {
      const table: TtscBenchmarkPerformanceReleaseMemory.IProcess[] =
        await this.source.read();
      if (!this.running) return;
      this.current = TtscBenchmarkPerformanceReleaseMemory.followed(
        this.root,
        this.members,
        table,
      );
      this.largest = Math.max(
        this.largest,
        TtscBenchmarkPerformanceReleaseMemory.sum(this.current),
      );
      ++this.taken;
      await sleep(this.source.pause);
    }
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
   *   last table left it. It is brought up to date.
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
    // The root stays, because it may start a process right before it ends.
    for (const [pid, started] of members)
      if (pid !== root && alive.get(pid) !== started) members.delete(pid);
    if (!members.has(root)) {
      const started: number | undefined = alive.get(root);
      if (started === undefined) return [];
      members.set(root, started);
    }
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

  private static open(): TtscBenchmarkPerformanceReleaseMemory.ISource {
    if (process.platform === "linux")
      return { pause: 20, close: () => {}, read: async () => this.linux() };
    if (process.platform === "win32") return this.windows();
    return { pause: 20, close: () => {}, read: () => this.portable() };
  }

  /** Reads /proc, which starts no process beside the measured ones. */
  private static linux(): TtscBenchmarkPerformanceReleaseMemory.IProcess[] {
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
      // The name in parentheses may hold spaces, so the fields start after it:
      // the state, the parent, 18 fields later the start, and two fields later
      // the resident pages.
      const fields: string[] = text.slice(text.lastIndexOf(")") + 2).split(" ");
      table.push({
        pid: Number(name),
        parent: Number(fields[1]),
        started: Number(fields[19]),
        resident: (Number(fields[21]) * 4096) / 1_048_576,
      });
    }
    return table;
  }

  private static async portable(): Promise<
    TtscBenchmarkPerformanceReleaseMemory.IProcess[]
  > {
    const text: string = await new Promise((resolve, reject) => {
      execFile(
        "ps",
        ["-A", "-o", "pid=,ppid=,rss="],
        { maxBuffer: 1 << 26 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
    });
    return this.parse(text.split("\n"), 1024);
  }

  /** Reads tables from one PowerShell, whose start alone takes too long. */
  private static windows(): TtscBenchmarkPerformanceReleaseMemory.ISource {
    const child: ChildProcess = spawn(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "while ($true) { " +
          "$rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,CreationDate | " +
          'ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.CreationDate.Ticks)" }; ' +
          '[Console]::Out.WriteLine(($rows -join "`n") + "`n."); ' +
          "Start-Sleep -Milliseconds 20 }",
      ],
      { stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
    );
    let ended: boolean = false;
    let lines: string[] = [];
    let rest: string = "";
    let latest: TtscBenchmarkPerformanceReleaseMemory.IProcess[] | undefined;
    child.on("exit", () => (ended = true));
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      const parts: string[] = (rest + chunk).split(/\r?\n/);
      rest = parts.pop()!;
      for (const line of parts)
        if (line === ".") {
          latest = this.parse(lines, 1);
          lines = [];
        } else lines.push(line);
    });
    return {
      pause: 0,
      close: () => void child.kill(),
      read: async () => {
        while (latest === undefined) {
          if (ended) throw new Error("the process table can no longer be read");
          await sleep(5);
        }
        const table: TtscBenchmarkPerformanceReleaseMemory.IProcess[] = latest;
        latest = undefined;
        return table;
      },
    };
  }

  private static parse(
    lines: readonly string[],
    unit: number,
  ): TtscBenchmarkPerformanceReleaseMemory.IProcess[] {
    return lines.flatMap((line) => {
      const [pid, parent, resident, started] = line
        .trim()
        .split(/\s+/)
        .map(Number);
      return resident === undefined
        ? []
        : [
            {
              pid: pid!,
              parent: parent!,
              started: started ?? 0,
              resident: (resident * unit) / 1_048_576,
            },
          ];
    });
  }
}

/** Values the memory follower reads. */
export namespace TtscBenchmarkPerformanceReleaseMemory {
  /** One row of the system's process table. */
  export interface IProcess {
    /** Process identifier. */
    pid: number;

    /** Identifier of the process that started it. */
    parent: number;

    /**
     * When it started, in a unit of the system that only grows, or 0 when the
     * table does not say. `ps` of macOS does not, and there an ended process is
     * the parent of none.
     */
    started: number;

    /** Resident memory in MiB. */
    resident: number;
  }

  /** Repeated reading of the process table on one operating system. */
  export interface ISource {
    /** Rest between two tables, in milliseconds. */
    pause: number;

    /** Reads the next table. */
    read: () => Promise<IProcess[]>;

    /** Ends whatever the source started. */
    close: () => void;
  }
}
