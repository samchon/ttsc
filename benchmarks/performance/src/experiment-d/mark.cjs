// Temporary experiment. Runs a launcher and notes its memory and the time
// whenever it starts or joins a process.
const processes = require("node:child_process");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

const [node, , file, launcher, ...rest] = process.argv;
process.argv = [node, launcher, ...rest];
const marks = [];
const note = (name) => {
  const { rss, heapTotal, heapUsed, external } = process.memoryUsage();
  const mib = 1_048_576;
  marks.push({
    name,
    values: {
      ms: performance.now(),
      resident: rss / mib,
      "resident peak": process.resourceUsage().maxRSS / 1024,
      "heap total": heapTotal / mib,
      "heap used": heapUsed / mib,
      external: external / mib,
    },
  });
};
const describe = (command, arguments_) => {
  const base = path.basename(String(command)).replace(/\.exe$/, "");
  if (base !== "node" || !Array.isArray(arguments_)) return base;
  const script = arguments_.find((entry) => /\.[cm]?[jt]s$/.test(entry));
  return `node ${script === undefined ? "-" : path.basename(script)}`;
};
for (const name of ["spawnSync", "execFileSync"]) {
  const original = processes[name];
  processes[name] = function (command, arguments_, ...others) {
    const label = describe(command, arguments_);
    note(`before ${label}`);
    try {
      return original.call(this, command, arguments_, ...others);
    } finally {
      note(`after ${label}`);
    }
  };
}
const spawn = processes.spawn;
processes.spawn = function (command, arguments_, ...others) {
  const label = describe(command, arguments_);
  note(`before ${label}`);
  const child = spawn.call(this, command, arguments_, ...others);
  child.once("close", () => note(`after ${label}`));
  return child;
};
process.once("exit", () => {
  note("exit");
  fs.writeFileSync(file, JSON.stringify(marks));
});
Module.runMain();
