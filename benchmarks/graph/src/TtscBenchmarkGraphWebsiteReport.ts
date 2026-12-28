import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import { TtscBenchmarkGraphWebsiteCell } from "./TtscBenchmarkGraphWebsiteCell.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/** The served file in which every graph benchmark publishes its results. */
export namespace TtscBenchmarkGraphWebsiteReport {
  /** Absolute path of the served file. */
  export const FILE = path.join(
    TtscBenchmarkConstant.REPOSITORY_ROOT,
    "website",
    "public",
    "benchmark",
    "graph.json",
  );

  /** Content of the served file, with the blocks this module does not read. */
  export interface IDocument {
    [key: string]: unknown;

    /** Version of the document form. */
    schemaVersion: number;

    /** Time of the last publication. */
    generatedAt: string;

    /** Structural benchmark, or `null` before its first publication. */
    structural: unknown;

    /** Published agent measurements. */
    agent: { cells: ITtscBenchmarkGraphWebsiteAgentCell.IStored[] };
  }

  /**
   * Reads the published report that a publication extends.
   *
   * The report holds the results of every graph benchmark. A file that exists
   * but cannot be read must therefore stop the publication, not count as missing
   * (#3694).
   *
   * @param file Website report.
   * @returns The report, or `undefined` if there is none yet.
   */
  export function read(file: string): Record<string, unknown> | undefined {
    if (!fs.existsSync(file)) return undefined;
    let value: unknown;
    try {
      value = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (cause) {
      throw new TypeError(`invalid graph website report: ${file}`, { cause });
    }
    if (!TtscBenchmarkObject.isRecord(value))
      throw new TypeError(`invalid graph website report: ${file}`);
    return value;
  }

  /**
   * Opens the published report for new agent cells.
   *
   * Every block that the caller does not change stays, so one benchmark never
   * removes the results of another.
   *
   * @param file Website report.
   * @param reset Whether to leave the published agent cells out.
   */
  export function open(file: string, reset: boolean = false): IDocument {
    const prior = read(file);
    return {
      ...prior,
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      structural: prior?.structural ?? null,
      agent: {
        cells: prior === undefined || reset ? [] : cellsOf(prior, file),
      },
    };
  }

  /** Writes the report, and makes its folder if there is none yet. */
  export function write(
    file: string,
    document: Readonly<Record<string, unknown>>,
  ): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(document)}\n`);
  }

  function cellsOf(
    report: Record<string, unknown>,
    file: string,
  ): ITtscBenchmarkGraphWebsiteAgentCell.IStored[] {
    const cells = TtscBenchmarkObject.isRecord(report.agent)
      ? report.agent.cells
      : undefined;
    if (
      !Array.isArray(cells) ||
      !cells.every(TtscBenchmarkGraphWebsiteCell.isStored)
    )
      throw new TypeError(`invalid graph website report: ${file}`);
    return cells;
  }
}
