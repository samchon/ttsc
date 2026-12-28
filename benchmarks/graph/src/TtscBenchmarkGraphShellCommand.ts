/** Judges the shell commands that a benchmark agent ran. */
export namespace TtscBenchmarkGraphShellCommand {
  /**
   * Tells whether a command looks at source files.
   *
   * A search and a read count always. A listing counts when it names a common
   * source folder or a TypeScript or JavaScript file. Every agent is judged by
   * this one rule, because their samples stand side by side (#3908).
   *
   * @param command Command line as the agent wrote it.
   */
  export function inspectsSource(command: string): boolean {
    return (
      /\b(git\s+grep|rg|grep|Select-String|findstr)\b/i.test(command) ||
      /\b(Get-Content|gc|cat|type|sed|awk|head|tail)\b/i.test(command) ||
      (/\b(git\s+ls-files|Get-ChildItem|gci|ls|dir)\b/i.test(command) &&
        /\b(src|packages|apps|lib|server|client|test|\.[cm]?[tj]sx?)\b/i.test(
          command,
        ))
    );
  }
}
