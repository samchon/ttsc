import path from "node:path";

import { GenerationAuthority } from "../cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import type { TtscEnvelopeDerivation } from "../envelope/TtscEnvelopeDerivation";
import { derivationIdentity } from "../envelope/derivationIdentity";
import { envelopeGraphIndexes } from "../envelope/envelopeGraphIndexes";
import { selectPluginSourceInputs } from "../envelope/selectPluginSourceInputs";
import { MISSING_INPUT_STATE } from "../validation/MISSING_INPUT_STATE";
import type { TtscInputRecord } from "../validation/TtscInputRecord";
import { findInputRecord } from "../validation/findInputRecord";
import type { TtscWatchInput } from "./TtscWatchInput";

/**
 * One input as a watch input, carrying identity from the generation's qualified
 * native context and the state it recorded for the path (`findInputRecord`), or
 * the state of a plugin source directory.
 *
 * State payloads are retained generation observations; identity queries share
 * the generation context but a first spelling can still require native reads. A
 * plugin source state takes precedence over other recorded codecs. An input
 * with no recorded state returns `state` absent, leaving its caller to decide
 * whether another observation is appropriate. No current byte read here
 * manufactures evaluation-time state.
 *
 * An error that the project overtook is about the state before its compile
 * (`TtscOvertakenState`), so that state is recorded and a later repair differs
 * from it (samchon/ttsc#4035).
 *
 * @param spell The registration spelling callback. Predicate lookup uses the
 *   native absolute lexical input; hash dictionaries use physical identity or
 *   project keys without discarding the predicate's original spelling.
 * @evidence contracts/common.md#principled-implementation Recorded plugin tree state takes precedence, then exact lexical predicates, external graph/host state and project host bytes. Own-entry hash guards preserve absent baselines; unknown state stays absent, with physical target/availability separate from registration spelling.
 * @evidence contracts/common.md#clear-and-simple-design One derivation maps retained generation facts into the documented watch carrier while the caller supplies its spelling policy.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown codec state stays absent; the missing marker is a supported observation value rather than a guessed content hash.
 * @evidence contracts/common.md#meaningful-documentation Native prose describes generation evidence and spelling ownership, followed by separated acknowledgment tags under documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation Native path.resolve and the generation's identity context preserve actual filesystem identity separately from caller-selected lexical spelling.
 * @evidence contracts/performance.md#efficient-algorithms Each call allocates one carrier and performs lexical/identity queries plus a plugin-source lookup; a first plugin lookup may parse the full declared source record. Only an input without a record of its own resolves its project key. Snapshot-only delivery initializes the shared graph index on first use. Cost includes key/path text, any cold native path/ancestor/case observations and one caller spelling callback, while recorded byte hashes are not reread. Shared context/plugin populations remain owner costs beyond this fixed carrier allocation.
 * @evidence contracts/performance.md#reuse-equivalent-work Recorded hashes/predicates and plugin state come from one immutable generation. Identity and project-key queries share its context under a still-valid native view and fixed root; this operation creates a fresh carrier rather than memoizing it, and cannot certify those premises independently.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This mapping stores no new persistent cache or handle; retained generation facts belong to the generation owner.
 */
export function evidencedWatchInput(
  cached: TtscCachedProjectTransform,
  state: TtscEnvelopeDerivation,
  input: string,
  spell: (input: string) => string,
): TtscWatchInput {
  const identity = derivationIdentity(state, input);
  const spelling = path.resolve(input);
  const workspace =
    cached.result.type === "exception"
      ? undefined
      : cached.result.workspaceInputs?.[spelling];
  const workspaceEvidence = workspace === undefined ? {} : { workspace };
  // A plugin's source directory is proven by the state its binary was built
  // from, whatever else observed the path (samchon/ttsc#1487).
  const digest = selectPluginSourceInputs(cached.result).get(spelling);
  if (digest !== undefined) {
    return {
      file: spell(input),
      evidence: {
        ...workspaceEvidence,
        identity,
        missing: false,
        state: { codec: "tree", digest },
      },
    };
  }
  // The project left the state of these two during the compile, so what the
  // compiler read counts, and not what the capture read after it.
  const { overtaken } = cached;
  const compiled =
    GenerationAuthority.isSnapshotOnly(cached) || overtaken !== undefined
      ? envelopeGraphIndexes(state, cached).inputObservations.get(spelling)
      : undefined;
  const dependency = overtaken?.dependencies.get(spelling);
  const record: TtscInputRecord | undefined =
    compiled !== undefined
      ? { state: { codec: "predicates", observation: compiled } }
      : dependency !== undefined
        ? {
            state: {
              codec: "host",
              hash: dependency.hash ?? MISSING_INPUT_STATE,
            },
          }
        : findInputRecord(cached, state, input, overtaken?.inputHashes);
  const observation =
    record?.state.codec === "predicates" ? record.state.observation : undefined;
  const missing =
    observation?.fileExists === false ||
    state.graph?.inputProofs.get(spelling)?.hash === null ||
    (record !== undefined &&
      record.state.codec !== "predicates" &&
      record.projectKey === undefined &&
      record.state.hash === MISSING_INPUT_STATE);
  return {
    file: spell(input),
    evidence: {
      ...workspaceEvidence,
      identity,
      missing,
      ...(record === undefined ? {} : { state: record.state }),
      unavailable:
        observation?.fileExists === false
          ? "not-file"
          : missing
            ? "missing"
            : undefined,
    },
  };
}
