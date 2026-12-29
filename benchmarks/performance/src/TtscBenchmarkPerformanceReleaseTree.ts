import { spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";

/** Ends a measured command together with every process that it started. */
export class TtscBenchmarkPerformanceReleaseTree {
  /** The system that this process runs on. */
  private static readonly SYSTEM = {
    platform: process.platform as NodeJS.Platform,
    /** Runs a program to its end and returns its exit code and output. */
    run: (
      command: string,
      arguments_: readonly string[],
    ): { status: number | null; stdout: string } =>
      spawnSync(command, arguments_, { encoding: "utf8", windowsHide: true }),
    /** Kills one process, and throws when it cannot. */
    kill: (pid: number): void => {
      process.kill(pid, "SIGKILL");
    },
  };

  /**
   * Kills a command that still runs, and its descendants.
   *
   * A process whose parent ended before has no known ancestor and stays. The
   * command does not lead a process group, because ttsx starts groups of its
   * own and an interrupt from the terminal has to reach the command.
   *
   * @param child Command that was started and has not ended.
   * @param system The system to ask, by default the real one.
   * @returns Whether the command itself was killed.
   */
  public static end(
    child: Pick<ChildProcess, "kill" | "pid">,
    system: typeof TtscBenchmarkPerformanceReleaseTree.SYSTEM = this.SYSTEM,
  ): boolean {
    if (child.pid === undefined) return child.kill("SIGKILL");
    if (system.platform === "win32")
      return (
        system.run("taskkill", ["/PID", String(child.pid), "/T", "/F"])
          .status === 0 || child.kill("SIGKILL")
      );
    // The list has to be read while the command is still their parent.
    const descendants: number[] = this.descendants(
      child.pid,
      system.run("ps", ["-A", "-o", "pid=", "-o", "ppid="]).stdout,
    );
    const killed: boolean = child.kill("SIGKILL");
    for (const pid of descendants)
      try {
        system.kill(pid);
      } catch {
        // It ended by itself.
      }
    return killed;
  }

  /** Processes below one, from lines that hold an id and its parent's id. */
  private static descendants(root: number, table: string): number[] {
    const children = new Map<number, number[]>();
    for (const line of (table ?? "").split("\n")) {
      const [pid, parent] = line.trim().split(/\s+/).map(Number);
      if (!pid || parent === undefined || pid === parent) continue;
      const siblings: number[] | undefined = children.get(parent);
      if (siblings === undefined) children.set(parent, [pid]);
      else siblings.push(pid);
    }
    const visited = new Set<number>([root]);
    const found: number[] = [];
    const enqueue = (parent: number): void => {
      for (const pid of children.get(parent) ?? []) {
        if (visited.has(pid)) continue;
        visited.add(pid);
        found.push(pid);
      }
    };
    enqueue(root);
    for (const pid of found) enqueue(pid);
    return found;
  }
}
