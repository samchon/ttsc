import fs from "node:fs";
import path from "node:path";

import type { CompilerTarget } from "../../../plugin/internal/source/CompilerTarget";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import { compilerInputTextHash } from "./compilerInputTextHash";
import { packageManifestProjection } from "./packageManifestProjection";

/**
 * Record, beside each `package.json` read the compiler alone made of a
 * Program's graph, the projection of the members its decoder reads.
 *
 * A graph's read observation of a `package.json` names the manifest's whole
 * text, so editing `description` or `scripts` failed the read and the consumer
 * compiled the whole project again, though the compiler read nothing that
 * changed. The compiler reads a manifest it resolves through as package
 * metadata, and only the members its decoder declares
 * (`packageManifestProjection`). This adds that projection to the read
 * (`readFile.manifestProjection`), so the replay holds the read while those
 * members hold.
 *
 * A read gets no projection wherever another rule reads the same text: a file
 * the Program lists (a source, an imported JSON module, a global), a
 * configuration of its chain, or a content mapper's manifest, which its mapper
 * reads under rules of its own. The caller passes only a graph whose Program
 * ran no plugin code, since a plugin reads through the same observed filesystem
 * under no known member set, and only the line of a compiler whose decoder a
 * target pins. The projection is taken from bytes read now whose compiler-text
 * hash is the recorded one, so it describes the text the compiler read; a
 * manifest that moved since gets none.
 *
 * @param graph The graph the built-in compiler host reported.
 * @param root The directory the graph's relative keys are spelled from.
 * @param line The line of the compiler that produced the graph.
 * @returns The graph with projections added, or the same graph when none
 *   applies.
 * @evidence contracts/common.md#principled-implementation Only reads the compiler alone made as package metadata get the compiler decoder's member projection, from the very bytes the recorded hash names; every other reader keeps the whole text.
 * @evidence contracts/common.md#clear-and-simple-design The producer adds one optional member to the existing read predicate, so every replay of that predicate meets it without a second map to thread.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No manifest is projected by name or location alone; a listed, configuration or mapper manifest, an unreadable or moved one, or one whose text cannot be projected keeps its whole-text proof.
 * @evidence contracts/common.md#meaningful-documentation The prose states the cost removed, the eligible reads, each exclusion and the caller's obligations.
 * @evidence contracts/portability.md#os-neutral-implementation Keys resolve against the producer's directory with node:path, and the graph's reported case policy decides membership comparison.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the graph's members and observations; only eligible manifests are read and hashed once each.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A producer step run once per generation; the projection it records is what later replays reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The member set and read buffers are call-local; only the copied observations escape with the graph.
 */
export function graphManifestProjections(
  graph: ITtscCompilerTransformation.IReferenceGraph,
  root: string,
  line: CompilerTarget.Line,
): ITtscCompilerTransformation.IReferenceGraph {
  if (graph.inputObservations === undefined) return graph;
  const identity = (file: string): string => {
    const absolute = path.resolve(root, file);
    return graph.useCaseSensitiveFileNames === false
      ? absolute.toLowerCase()
      : absolute;
  };
  const otherReaders = new Set(
    [
      ...Object.keys(graph.edges),
      ...Object.values(graph.edges).flat(),
      ...graph.globals,
      ...graph.configs,
      ...(graph.contentMapperInputs ?? []),
    ].map(identity),
  );
  let observations:
    | Record<string, ITtscCompilerTransformation.IInputObservation>
    | undefined;
  for (const [file, observation] of Object.entries(graph.inputObservations)) {
    const read = observation.readFile;
    if (
      read?.ok !== true ||
      path.basename(file) !== "package.json" ||
      otherReaders.has(identity(file))
    )
      continue;
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(path.resolve(root, file));
    } catch {
      continue;
    }
    if (compilerInputTextHash(bytes) !== read.hash) continue;
    const projection = packageManifestProjection(bytes, line);
    if (projection === undefined) continue;
    observations ??= { ...graph.inputObservations };
    observations[file] = {
      ...observation,
      readFile: { ...read, manifestProjection: projection },
    };
  }
  return observations === undefined
    ? graph
    : { ...graph, inputObservations: observations };
}
