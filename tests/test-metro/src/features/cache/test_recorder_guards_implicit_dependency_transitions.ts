import { assertRecorderGuardsImplicitDependencyTransitions } from "../../internal/metro-cache";

/**
 * Verifies what a worker may leave unrecorded, and which selections and links
 * the key and the evidence tell apart.
 *
 * An unchanged set of names and texts can conceal a different selected project
 * or link target, and a baseline that is not the run's own proves no walk.
 *
 * 1. Deliver from a config above the Metro root and require no record.
 * 2. Swap the targets of two linked projects that are equal in names and texts,
 *    and restore them.
 * 3. Select a project while a nearer config is unavailable, and ask whether the
 *    selection holds once it is back.
 * 4. Change one field of a run baseline at a time, then key the run again over the
 *    same and over other projects.
 *
 * @evidence contracts/testing.md#behavioral-verification Authored recorder and fingerprint operations run over real links, configs and baseline files; the documents on disk, the keys and the evidence comparison are the results.
 * @evidence contracts/testing.md#independent-expectations Authored paths decide which project a file belongs to and which targets differ. Each baseline mutation breaks one documented rule, and an unproven walk must be recorded.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged ancestor delivery, swapped and restored link targets, an unavailable config against a present one, and an unchanged baseline against another version, another run, a non-string and a repeated project and a value that is no list. An equal second key contrasts with one over other projects.
 * @evidence contracts/testing.md#execution-ownership This named src/features/cache export directly loads authored Metro fingerprint and Unplugin API owners. It uses resolver fixture directories and declared filesystem callbacks in one Node process, with no installation, native compiler or product host.
 */
export const test_recorder_guards_implicit_dependency_transitions =
  async () => {
    await assertRecorderGuardsImplicitDependencyTransitions();
  };
