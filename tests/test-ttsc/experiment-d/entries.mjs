// Temporary experiment. Starts every entry point three times on an empty cache
// and tells whether the later starts find the digests that the first one kept.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const launcher = (name) =>
  path.resolve(here, "../../../packages/ttsc/lib/launcher", `${name}.js`);
const ttsc = launcher("ttsc");
const ttsx = launcher("ttsx");

const ENTRIES = [
  ["ttsc --noEmit", [ttsc, "--noEmit", "-p", "tsconfig.json"], 0],
  ["ttsc", [ttsc, "-p", "tsconfig.json"], 0],
  ["ttsc with a plugin", [ttsc, "-p", "tsconfig.banner.json"], 0],
  [
    "ttsc --watch, ended by a signal",
    [ttsc, "--noEmit", "--watch", "-p", "tsconfig.json"],
    undefined,
    /watch build (?:complete|failed)/,
  ],
  ["ttsx", [ttsx, "main.ts"], 0],
  ["ttsx, the program calls process.exit", [ttsx, "exit.ts"], 7],
  ["ttsx, the program throws", [ttsx, "throw.ts"], 1],
  ["ttsx, a thread calls process.exit", [ttsx, "thread.ts"], 0],
  ["ttsx, a script calls process.exit", [ttsx, "script.mjs"], 7],
  ["ttsc/register, process.exit", ["-r", "ttsc/register", "exit.ts"], 7],
  ["ttscserver", [launcher("ttscserver"), "--version"], 0],
];

let failed = 0;
for (const [name, arguments_, status, ready] of ENTRIES) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "d-entries-"));
  const kept = [];
  const said = [];
  for (let start = 0; start < 3; ++start) {
    said.push(await run(arguments_, cache, ready));
    kept.push(record(cache));
  }
  // A start that read a file nobody kept writes the record again.
  const found =
    kept[0].files !== 0 &&
    kept[1].stamp === kept[0].stamp &&
    kept[2].stamp === kept[0].stamp;
  const ended = said.every(
    (entry) => !entry.late && (status === undefined || entry.end === status),
  );
  if (!found || !ended) ++failed;
  console.log(
    `${found ? "found" : "NOT FOUND"} | ${ended ? "ended" : "NOT ENDED"} | ${name} | files kept after each start: ${kept
      .map((entry) => entry.files)
      .join(", ")} | exits: ${said.map((entry) => entry.end).join(", ")}`,
  );
  if (!found || !ended)
    console.log(said[0].text.split("\n").slice(-20).join("\n"));
  fs.rmSync(cache, { recursive: true, force: true, maxRetries: 10 });
}
process.exitCode = failed === 0 ? 0 : 1;

function record(cache) {
  const directory = path.join(cache, "identities");
  const names = fs.existsSync(directory)
    ? fs.readdirSync(directory).filter((name) => /^package\..*\.json$/.test(name))
    : [];
  if (names.length !== 1) return { files: 0, stamp: names.join() };
  const file = path.join(directory, names[0]);
  const { mtimeNs, ino } = fs.statSync(file, { bigint: true });
  return {
    files: Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).files).length,
    stamp: `${ino}:${mtimeNs}`,
  };
}

function run(arguments_, cache, ready) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, arguments_, {
      cwd: here,
      env: { ...process.env, TTSC_CACHE_DIR: cache },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let text = "";
    let ending = false;
    let late = false;
    const limit = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
    }, 120_000);
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (chunk) => {
        text += chunk;
        if (!ready?.test(text) || ending) return;
        ending = true;
        setTimeout(() => child.kill("SIGTERM"), 3_000);
      });
    child.once("close", (code, signal) => {
      clearTimeout(limit);
      resolve({ end: signal ?? code, text, late });
    });
  });
}
