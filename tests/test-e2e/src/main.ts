import util from "node:util";

import { CompanionBoundaries } from "./batch/CompanionBoundaries";
import { runCandidateBoundaries } from "./batch/runCandidateBoundaries";

const option = (name: string): string | undefined =>
  process.argv
    .find((argument) => argument.startsWith(name))
    ?.slice(name.length);

const boundaryOption = "--boundary-cell=";
const boundary = option(boundaryOption);
if (boundary === undefined)
  throw new Error(
    `Select one compatibility cell with ${boundaryOption}<cell>; package units own every other assertion`,
  );
try {
  await runCandidateBoundaries(boundary, option(CompanionBoundaries.OPTION));
} catch (error) {
  // Node prints an uncaught error two levels deep, which hides each case's
  // own assertion below the cell and coverage aggregates.
  console.error(util.inspect(error, { depth: Infinity }));
  process.exitCode = 1;
}
