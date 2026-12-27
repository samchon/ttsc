import type { IUnitCoverage } from "./IUnitCoverage.ts";

/**
 * Count the statements of Go packages that no test executed.
 *
 * `go tool covdata textfmt` prints one line per block: its file by import path,
 * its place, its number of statements and how often it ran. Several test
 * binaries can hold the same block, so a block ran if any line says so. A
 * bridge is compiled below the import path of its shim.
 *
 * @param text The whole output, with the line that names the counting mode.
 * @returns The statements of each package by its folder in the checkout, in the
 *   order of the output. Helpers of tests, below a folder `test`, are left out,
 *   and so are the facades below `shim`. A generator writes them, and they only
 *   pass on to the bridges.
 */
export function readGoCoverage(text: string): Record<string, IUnitCoverage> {
  const blocks = new Map<string, IBlock>();
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("mode: ")) continue;
    const match = /^(.+):(\d+)\.\d+,\d+\.\d+ (\d+) (\d+)$/.exec(line);
    if (match === null) throw new Error(`Not a coverage block: ${line}`);
    const place = line.slice(0, line.indexOf(" "));
    const known = blocks.get(place);
    const ran = match[4] !== "0";
    if (known !== undefined) known.ran ||= ran;
    else
      blocks.set(place, {
        file: pathOf(match[1]!),
        line: Number(match[2]),
        statements: Number(match[3]),
        ran,
      });
  }

  const packages: Record<string, IUnitCoverage> = {};
  for (const { file, line, statements, ran } of blocks.values()) {
    const owner = file.slice(0, file.lastIndexOf("/"));
    if (owner.split("/").includes("test") || owner.startsWith(FACADES))
      continue;
    const coverage = (packages[owner] ??= { statements: 0, missed: [] });
    coverage.statements += statements;
    if (!ran && statements > 0)
      coverage.missed.push({ file, line, statements });
  }
  return packages;
}

interface IBlock {
  /** Path in the checkout. */
  file: string;
  /** Line the block begins in. */
  line: number;
  statements: number;
  /** Whether any test binary ran it. */
  ran: boolean;
}

/** Folders of the checkout by the import path of the modules in them. */
const MODULES = [
  ["github.com/samchon/ttsc/", ""],
  ["github.com/microsoft/TypeScript/tsc/shim/", "packages/ttsc/bridge/"],
  ["github.com/microsoft/typescript-go/shim/", "packages/ttsc/shim/"],
] as const;

const FACADES = "packages/ttsc/shim/";

function pathOf(file: string): string {
  for (const [module, folder] of MODULES)
    if (file.startsWith(module)) return folder + file.slice(module.length);
  throw new Error(`No folder is known for the Go file ${file}`);
}
