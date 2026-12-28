import path from "node:path";

import { EvidenceBenchmarkArgument } from "../EvidenceBenchmarkArgument";
import { EvidenceBenchmarkLayout } from "../EvidenceBenchmarkLayout";
import { auditWindowsEvidenceBenchmarkSuspensions } from "../EvidenceBenchmarkSuspensionAudit";
import type { ITtscEvidenceBenchmarkSuspensionAuditResult } from "../EvidenceBenchmarkSuspensionAudit";

const repository: string = EvidenceBenchmarkLayout.repositoryRoot;
const { runIds } = EvidenceBenchmarkArgument.selection(
  "suspension-audit",
  process.argv.slice(2),
  0,
);

const result: ITtscEvidenceBenchmarkSuspensionAuditResult =
  auditWindowsEvidenceBenchmarkSuspensions(
    repository,
    runIds.length === 0 ? undefined : runIds,
  );
process.stdout.write(
  `Audited ${result.runs} benchmark runs across ${result.intervals} disconnected intervals; added ${result.added} corrections.\n`,
);
