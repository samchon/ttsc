// Temporary experiment. The follower of the benchmark on a real process table:
// it finds the child of a command, and knows when each started.
import { spawn } from "node:child_process";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../TtscBenchmarkPerformanceReleaseMemory.ts";

const rest = "setTimeout(() => {}, 20_000)";
const memory = await Memory.ready();
const child = spawn(process.execPath, [
  "-e",
  `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(rest)}]); ${rest}`,
]);
memory.follow(child.pid!);
const { members } = memory as unknown as { members: Map<number, number> };
for (let reading = 0; reading < 200 && members.size < 2; ++reading)
  await memory.now();
const held = await memory.now();
process.stdout.write(
  `FOLLOWED ${process.platform}, ${held.toFixed(1)} MiB: ${JSON.stringify([...members])}\n`,
);
const starts = [...members.values()];
await memory.stop();
child.kill();
if (starts.length < 2) throw new Error("the child is not followed");
if (process.platform !== "darwin" && !starts.every((start) => start > 0))
  throw new Error("a start is not known");
