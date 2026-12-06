import { TsconfigReadTransaction } from "../../tsconfig/TsconfigReadTransaction";
import { readEffectiveTsconfigPaths } from "../../tsconfig/readEffectiveTsconfigPaths";
import { readEffectiveTsconfigTemplateCompilerOptions } from "../../tsconfig/readEffectiveTsconfigTemplateCompilerOptions";
import { readEffectiveTsconfigTemplateFileSpecs } from "../../tsconfig/readEffectiveTsconfigTemplateFileSpecs";
import { readProjectMembershipPolicy } from "../../tsconfig/readProjectMembershipPolicy";
import { readTsconfigSourceSnapshot } from "../../tsconfig/readTsconfigSourceSnapshot";
import { hashText } from "../utils/hashText";
import type { ITransformTsconfigState } from "./ITransformTsconfigState";

/**
 * Assemble membership and wrapper-dependent views with a config-chain digest
 * from one shared `TsconfigReadTransaction`.
 *
 * Sharing one transaction reads, JSONC-parses, realpaths and resolves each
 * `extends` edge at most once across membership policy, effective paths,
 * template compiler options, template file specs and the raw source snapshot,
 * keeping all five views consistent within a single observation.
 *
 * @param compilerConfigDir The project's config directory as the compiler
 *   spells it, which the wrapper's re-stated `${configDir}` values are anchored
 *   at (samchon/ttsc#1456); the config's own directory as named when absent.
 * @param configs Optional caller-owned transaction to share observations with
 *   sibling pre-compile reads.
 * @evidence contracts/common.md#principled-implementation Membership policy is always read; materialized wrappers additionally combine effective paths/templates and the same transaction's observed source bytes into capture's before/after digest. A separate post-compile call uses a fresh transaction to detect changes during compilation.
 * @evidence contracts/common.md#clear-and-simple-design Existing readers own configuration interpretation; this operation coordinates one shared `TsconfigReadTransaction` and skips wrapper-only work when no wrapper is needed.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The signature includes source bytes as well as derived views, rather than letting a quiet watcher or one unchanged option stand in for the entire configuration chain.
 * @evidence contracts/common.md#meaningful-documentation The native comment identifies wrapper-dependent state and single-transaction sharing, and parameter paragraphs explain template anchoring and transaction ownership.
 * @evidence contracts/portability.md#os-neutral-implementation Existing readers own native resolution and filesystem observations; the optional compilerConfigDir is a supplied best-effort template anchor, not certified physical identity or proof adapter and compiler spellings coincide.
 * @evidence contracts/performance.md#efficient-algorithms
 *   One `TsconfigReadTransaction` reads, parses and resolves each lexical config
 *   and `extends` edge once across membership, paths, compiler-template,
 *   file-template and raw-source views, eliminating five-way redundant disk IO
 *   and JSONC parsing. Materialization additionally serializes and hashes B
 *   composite bytes.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   One returned bundle serves membership, wrapper construction and capture's
 *   digest comparison, and all five constituent views share one transaction. A
 *   later before/after question constructs a fresh transaction rather than
 *   retaining old bytes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Acquires no handle, timer or retained state of its own; the local
 *   transaction becomes reclaimable on return.
 */
export function readTransformTsconfigState(
  tsconfig: string,
  materializesConfig: boolean,
  compilerConfigDir?: string,
  configs: TsconfigReadTransaction = new TsconfigReadTransaction(),
): ITransformTsconfigState {
  const membershipPolicy = readProjectMembershipPolicy(tsconfig, configs);
  if (!materializesConfig) {
    return {
      effectivePaths: {},
      membershipPolicy,
      templateCompilerOptions: {},
      templateFileSpecs: {},
    };
  }
  const effectivePaths = readEffectiveTsconfigPaths(tsconfig, configs);
  const templateCompilerOptions = readEffectiveTsconfigTemplateCompilerOptions(
    tsconfig,
    compilerConfigDir,
    configs,
  );
  const templateFileSpecs = readEffectiveTsconfigTemplateFileSpecs(
    tsconfig,
    compilerConfigDir,
    configs,
  );
  const sources = readTsconfigSourceSnapshot(tsconfig, configs);
  return {
    effectivePaths,
    membershipPolicy,
    signature: hashText(
      JSON.stringify({
        effectivePaths,
        membershipPolicy,
        sources,
        templateCompilerOptions,
        templateFileSpecs,
      }),
    ),
    templateCompilerOptions,
    templateFileSpecs,
  };
}
