"use strict";
const path = require("node:path");
const { Worker } = require("node:worker_threads");

/** The thread that names open work, in a process that asked for it. */
let reporter;
let ordinal = 0;

/** Longest label a line of the log holds. */
const LABEL_LIMIT = 400;

/**
 * Names what a test process still waits for.
 *
 * A thread of its own writes the lines, because a synchronous command stops
 * every timer of the thread that waits for it. Without `start` nothing is
 * recorded, so a fixture or a unit case pays nothing.
 */
const OpenWorkRuntime = {
  /** Let a thread name the work of this process. It keeps no process alive. */
  start() {
    if (reporter !== undefined) return;
    reporter = new Worker(path.join(__dirname, "openWorkReporter.cjs"), { execArgv: [] });
    // Work that can no longer be named still runs to its own result.
    reporter.on("error", (error) => console.error("Open work is no longer named:", error));
    reporter.unref();
  },

  /** Record one piece of work, and return how to end it. */
  begin(label) {
    if (reporter === undefined) return () => {};
    const id = ++ordinal;
    reporter.postMessage({ id, label });
    return () => reporter.postMessage({ id });
  },

  /** Name a command as a call to `node:child_process` states it. */
  command(args) {
    const listed = Array.isArray(args[1]);
    const cwd = (listed ? args[2] : args[1])?.cwd;
    const words = [args[0], ...(listed ? args[1] : [])].join(" ").replace(/\s+/g, " ");
    const shown = words.length > LABEL_LIMIT ? `${words.slice(0, LABEL_LIMIT)}...` : words;
    return cwd === undefined ? shown : `${shown} (in ${cwd})`;
  },

  /**
   * The open work of one process, and when to name it.
   *
   * Work is named after two minutes and again each time its age has doubled, so
   * a hang names itself and a long case writes a few lines.
   */
  Log: class OpenWorkLog {
    open = new Map();

    /** Take a message of `begin` or of its end. */
    accept({ id, label }, now) {
      if (label === undefined) this.open.delete(id);
      else this.open.set(id, { label, since: now, due: now + 2 * MINUTE });
    }

    /** The lines that are due now, the oldest work first. */
    lines(now) {
      const lines = [];
      for (const work of this.open.values()) {
        if (now < work.due) continue;
        const age = now - work.since;
        work.due = work.since + 2 * age;
        lines.push(`Still open after ${Math.floor(age / MINUTE)} min: ${work.label}`);
      }
      return lines;
    }
  },
};
const MINUTE = 60_000;
module.exports = OpenWorkRuntime;
