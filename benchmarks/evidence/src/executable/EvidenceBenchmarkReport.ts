import path from "node:path";

import { EvidenceBenchmarkArgument } from "../EvidenceBenchmarkArgument";
import { EvidenceBenchmarkLayout } from "../EvidenceBenchmarkLayout";
import { writeEvidenceBenchmarkReport } from "../EvidenceBenchmarkReport";
import type { ITtscEvidenceBenchmarkReport } from "../structures/ITtscEvidenceBenchmarkReport";

const repository: string = EvidenceBenchmarkLayout.repositoryRoot;
const { runIds, paths } = EvidenceBenchmarkArgument.selection(
  "report",
  process.argv.slice(2),
  1,
);
const output: string =
  paths[0] === undefined
    ? path.join(EvidenceBenchmarkLayout.assetsRoot(repository), "aggregate")
    : path.resolve(process.cwd(), paths[0]);

const report: ITtscEvidenceBenchmarkReport = writeEvidenceBenchmarkReport({
  repository,
  output,
  ...(runIds.length === 0 ? {} : { runIds }),
});
process.stdout.write(
  `Wrote ${report.cells.length} benchmark cells to ${output}.\n`,
);
