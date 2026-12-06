import util from "node:util";

import { runCandidateBoundaries } from "./batch/runCandidateBoundaries";

const boundaryOption = "--boundary-cell=";
const boundary = process.argv.find((argument) =>
  argument.startsWith(boundaryOption),
);
if (boundary === undefined)
  throw new Error(
    `Select one compatibility cell with ${boundaryOption}<cell>; package units own every other assertion`,
  );
try {
  await runCandidateBoundaries(boundary.slice(boundaryOption.length));
} catch (error) {
  // Node prints an uncaught error two levels deep, which hides each case's
  // own assertion below the cell and coverage aggregates.
  console.error(util.inspect(error, { depth: Infinity }));
  process.exitCode = 1;
}
