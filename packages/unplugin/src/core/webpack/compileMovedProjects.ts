import fs from "node:fs";

import type { TtscProjectRecord } from "../bridge/TtscProjectRecord";
import { projectRecordMoved } from "../bridge/projectRecordMoved";
import { projectSignals } from "../bridge/projectSignals";
import { readProjectRecordFile } from "../bridge/readProjectRecordFile";
import { shareInputProofs } from "../bridge/shareInputProofs";

/**
 * Compile the projects that changed while nothing ran, before a host asks its
 * persistent cache about any module (samchon/ttsc#2855).
 *
 * The proof of a record says that some input moved, not which modules it
 * reaches, so a build start can only run them all (`refreshProjectRecordFile`).
 * The compile knows. Its delivery writes the new record and first moves the
 * signals of the modules the difference reaches (`restoredModules.tell`), and
 * the host restores the others. The build needs this compile in any case, since
 * it runs one module at least.
 *
 * The caller proves every record afterwards. A project whose delivery failed to
 * write its record is still found moved there, and all its modules run.
 *
 * @param props.records The projects the host's last build depended on
 *   (`hostProjects`).
 * @param props.deliver Transforms one module as the host would.
 * @returns The records found unchanged, for the caller to prove no second time,
 *   or none once a compile gave the disk time to change.
 * @evidence contracts/common.md#principled-implementation The reach of a change comes from the generation that read it, because the older graph names neither a new global nor a new import.
 * @evidence contracts/common.md#clear-and-simple-design Prove each record, choose one module of each moved project, and deliver these.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed delivery claims nothing. The later proof decides from the disk and the build reports the error of its own delivery.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the proof lacks, what the compile adds and what remains when it fails.
 * @evidence contracts/portability.md#os-neutral-implementation Modules keep the spelling their record holds, and native existence checks choose among them.
 * @evidence contracts/performance.md#efficient-algorithms One proof per project the host used, and one compile per project that moved.
 * @evidence contracts/performance.md#reuse-equivalent-work The build serves its modules from the generation compiled here, and unchanged records are proven once a start.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The verdicts and choices end with the call.
 */
export async function compileMovedProjects(props: {
  records: readonly string[];
  compilerArgumentsIdentity: string;
  deliver: (module: string) => Promise<unknown>;
}): Promise<ReadonlySet<string>> {
  const proven = new Set<string>();
  const modules: string[] = [];
  const holds = shareInputProofs();
  for (const file of props.records) {
    const record = readProjectRecordFile(file);
    // These have an answer of their own at the start's proof.
    if (
      record === undefined ||
      record.workspaceReplayRequired === true ||
      !fs.existsSync(record.tsconfig)
    )
      continue;
    if (!moved(record, props.compilerArgumentsIdentity, holds)) {
      proven.add(file);
      continue;
    }
    const module = moduleOf(file, record);
    if (module !== undefined) modules.push(module);
  }
  if (modules.length === 0) return proven;
  await Promise.allSettled(modules.map(props.deliver));
  return new Set();
}

/** A proof that cannot run has found nothing unchanged. */
function moved(
  record: TtscProjectRecord,
  compilerArgumentsIdentity: string,
  holds: Parameters<typeof projectRecordMoved>[3],
): boolean {
  try {
    return (
      projectRecordMoved(
        record,
        undefined,
        compilerArgumentsIdentity,
        holds,
      ) !== undefined
    );
  } catch {
    return true;
  }
}

/** A module of the project that a host may hold and that still exists. */
function moduleOf(file: string, record: TtscProjectRecord): string | undefined {
  return Object.keys(record.inputs).find(
    (input) =>
      fs.existsSync(projectSignals.ofModule(file, input)) &&
      fs.existsSync(input),
  );
}
