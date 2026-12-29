"use strict";

const fs = require("node:fs");
const path = require("node:path");

/** One variant's runs share native builds but never another variant's objects. */
function measurementCache(root) {
  const cache = path.join(root, "cache");
  const temp = path.join(root, "build");
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(temp, { recursive: true });
  return { TTSC_CACHE_DIR: path.join(root, "plugin"), TTSC_GO_CACHE_DIR: cache, GOCACHE: cache, GOTMPDIR: temp };
}

/** Every descendant of `root` with its resident set size, from /proc. */
function sampleTree(root) {
  const parents = new Map();
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    let stat;
    try {
      stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
    } catch {
      continue;
    }
    const close = stat.lastIndexOf(")");
    parents.set(Number(name), {
      comm: stat.slice(stat.indexOf("(") + 1, close),
      ppid: Number(stat.slice(close + 2).split(" ")[1]),
    });
  }
  const children = new Map();
  for (const [pid, { ppid }] of parents) {
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  const processes = [];
  let totalKiB = 0;
  const visited = new Set();
  for (const queue = [root]; queue.length !== 0; ) {
    const pid = queue.pop();
    if (visited.has(pid) || !parents.has(pid)) continue;
    visited.add(pid);
    queue.push(...(children.get(pid) ?? []));
    let rssKiB = 0;
    let command = parents.get(pid).comm;
    try {
      rssKiB = Number(/^VmRSS:\s+(\d+) kB$/m.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0);
      const argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      command = [path.basename(argv[0]), ...argv.slice(1, 3)].join(" ").slice(0, 120);
    } catch {
      // The process exited between listing and reading.
    }
    totalKiB += rssKiB;
    processes.push({ pid, command, rssKiB });
  }
  return { totalKiB, processes };
}

/** Compare two counterbalanced runs per variant. Keep unrounded values in JSON. */
function compareSamples(metrics, release, candidate) {
  if (release.length !== 2 || candidate.length !== 2) throw new Error("expected two samples per variant");
  return metrics.map(({ name, unit, read, scale = 1, allowZero = false }) => {
    const sample = (group) => group.map(({ report }) => {
      const value = read(report);
      if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0))
        throw new Error(`missing measurement for ${name}`);
      return value / scale;
    }).sort((a, b) => a - b);
    const before = sample(release);
    const after = sample(candidate);
    const median = ([low, high]) => (low + high) / 2;
    return { name, unit, before, after, base: median(before), current: median(after) };
  });
}

const fmt = (value) => value.toFixed(2);
const change = (before, after) => `${fmt(after - before)} (${before === 0 ? "n/a" : fmt((after / before - 1) * 100) + "%"})`;
const spread = (median, [low, high]) => `${fmt(median)} [${fmt(low)}, ${fmt(high)}]`;

function comparisonRows(values) {
  return values.map(({ name, unit, before, after, base, current }) =>
    `| ${name} (${unit}) | ${spread(base, before)} | ${spread(current, after)} | ${change(base, current)} |`);
}

module.exports = { measurementCache, sampleTree, compareSamples, comparisonRows };
