import { judgeUnitSkip } from "../tests/utils/src/internal/judgeUnitSkip.ts";
import { unitPopulation } from "../tests/utils/src/internal/unitPopulation.ts";

// Reads the -json event streams of `go test` and prints them like plain
// `go test`: package lines as they arrive, and a test's own output only when it
// fails. finish() names every skipped test with its reason and the slowest
// tests. It returns what contradicts the plan of skips, which unitPopulation.ts
// holds for both languages: an unplanned skip and a planned one that ran.
export function createGoTestReport({
  print = (text) => void process.stdout.write(text),
  platform = process.platform,
  skips = unitPopulation.skips,
} = {}) {
  // The time of every top-level test, known only from the event stream.
  const tests = [];
  const skipped = [];
  const failures = [];

  // Each `go test` command has a stream of its own.
  function open() {
    const pending = new Map();
    return {
      end() {
        for (const output of pending.values()) print(output);
        pending.clear();
      },
      line(line) {
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          print(line + "\n");
          return;
        }
        if (row.Test === undefined) {
          // A test binary that dies mid-test (a panic or timeout) reports no
          // terminal event for its running tests, only the package's own lines.
          // Plain `go test` shows their output first, so print it before them.
          for (const [key, output] of pending)
            if (key.startsWith(`${row.Package}\0`)) {
              print(output);
              pending.delete(key);
            }
          if (typeof row.Output === "string") print(row.Output);
          return;
        }
        const key = `${row.Package}\0${row.Test}`;
        const output = pending.get(key) ?? "";
        if (row.Action === "output") {
          pending.set(key, output + row.Output);
          return;
        }
        if (!["pass", "fail", "skip"].includes(row.Action)) return;
        pending.delete(key);
        // A parent's time already holds its subtests.
        if (!row.Test.includes("/")) tests.push(row);
        if (row.Action === "fail") {
          print(output);
          return;
        }
        if (row.Action === "skip")
          skipped.push({ ...row, reason: reasonOf(output) });
        const unplanned = judgeUnitSkip(
          skips,
          row.Test,
          row.Action === "skip",
          platform,
        );
        if (unplanned !== undefined) failures.push(unplanned);
      },
    };
  }

  function finish() {
    if (skipped.length) print("Skipped Go tests\n");
    for (const { Package, Test, reason } of skipped)
      print(`  ${Package} ${Test}: ${reason}\n`);
    if (tests.length) print("Slowest Go tests\n");
    for (const { Package, Test, Elapsed } of tests
      .sort((left, right) => right.Elapsed - left.Elapsed)
      .slice(0, 40))
      print(`  ${Elapsed.toFixed(2)}s ${Package} ${Test}\n`);
    return failures;
  }

  return { finish, open };
}

// What the test said, without the lines Go puts around it.
function reasonOf(output) {
  return (
    output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !/^(===|---) /.test(line))
      .join(" ") || "no reason given"
  );
}
