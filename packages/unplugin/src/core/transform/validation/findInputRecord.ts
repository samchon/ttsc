import path from "node:path";

import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import type { TtscEnvelopeDerivation } from "../envelope/TtscEnvelopeDerivation";
import { derivationIdentity } from "../envelope/derivationIdentity";
import { InputStateHash } from "../inputs/InputStateHash";
import { toProjectKey } from "../project/toProjectKey";
import type { TtscInputRecord } from "./TtscInputRecord";

/**
 * Find what a generation recorded about one input.
 *
 * An input can have several records. The predicates that the compiler observed
 * under this very spelling come first, then the record of an input outside of
 * the walk, then the bytes that the project walk read. A link outside of the
 * project can lead to a file inside of it. The walk recorded the bytes of that
 * file, and the compiler the text it read through the link, so the record of
 * the spelling has to win.
 *
 * A package manifest that plugin discovery alone read carries the projection of
 * the members it read.
 *
 * @param earlier Hashes of a walk that come before the ones of the generation,
 *   under the same project keys.
 * @returns The record, or undefined for an input that the generation never
 *   recorded. Such an input gives no authority to reuse anything.
 * @evidence contracts/common.md#principled-implementation The order follows who observed the spelling itself. Every lookup asks for an own entry, so an absent record is told from a recorded absence.
 * @evidence contracts/common.md#clear-and-simple-design The comparison, the watch input and the metadata signature ask here for the record, and none has an order of its own.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No current read stands for a record that is missing.
 * @evidence contracts/common.md#meaningful-documentation The prose gives the order with its reason, and the tags describe the optional walk and the absent record.
 * @evidence contracts/portability.md#os-neutral-implementation The identity context of the generation decides about aliases and letter case, and the native spelling selects the predicates.
 * @evidence contracts/performance.md#efficient-algorithms At most five keyed lookups follow the resolution of the names, and the project key is resolved only for an input without a record of its own.
 * @evidence contracts/performance.md#reuse-equivalent-work The identity queries share the context of the generation, and the recorded observation is handed out without a copy.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function findInputRecord(
  cached: TtscCachedProjectTransform,
  state: TtscEnvelopeDerivation,
  input: string,
  earlier?: Readonly<Record<string, string>>,
): TtscInputRecord | undefined {
  const spelling = path.resolve(input);
  const observation = cached.externalInputObservations?.[spelling];
  if (observation !== undefined)
    return { state: { codec: "predicates", observation } };

  const projection =
    cached.result.type === "exception"
      ? undefined
      : cached.result.discoveryManifestProjections?.[spelling];
  const manifest = projection === undefined ? {} : { manifest: projection };
  const identity = derivationIdentity(state, input);
  const external = ownEntry(cached.externalInputHashes, identity);
  if (external !== undefined) {
    const realpath = ownEntry(cached.externalInputRealpaths, identity);
    return {
      state:
        realpath === undefined
          ? { codec: "host", hash: external, ...manifest }
          : { codec: "graph", hash: external, realpath },
    };
  }

  const projectKey = toProjectKey(
    cached.projectRoot,
    input,
    state.identityContext,
  );
  const walked =
    ownEntry(earlier, projectKey) ?? ownEntry(cached.inputHashes, projectKey);
  return walked === undefined
    ? undefined
    : {
        projectKey,
        state: {
          codec: "host",
          hash: InputStateHash.file(walked),
          ...manifest,
        },
      };
}

/** The entry that a record itself holds, never one of its prototype. */
function ownEntry<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  return record !== undefined && Object.hasOwn(record, key)
    ? record[key]
    : undefined;
}
