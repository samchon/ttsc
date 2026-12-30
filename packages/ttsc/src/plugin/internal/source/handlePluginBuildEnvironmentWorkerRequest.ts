import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import { PluginBuildEnvironmentWitness } from "./PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "./PluginContentIdentities";
import { pluginBuildEnvironment } from "./pluginBuildEnvironment";

/**
 * Request payload handled by `pluginBuildEnvironmentWorker`.
 *
 * @evidence contracts/common.md#principled-implementation Carries explicit directory, environment, optional project root and batch flags without reading caller globals.
 * @evidence contracts/common.md#clear-and-simple-design Plain four-field request interface.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface only.
 * @evidence contracts/common.md#meaningful-documentation Names request fields.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface only.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Interface only.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface only.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface only.
 */
export interface PluginBuildEnvironmentWorkerRequest {
  readonly directory: string;
  readonly env: NodeJS.ProcessEnv;
  readonly projectRoot?: string;
  readonly batchFlags: string | null;
}

/**
 * Observe one requested native toolchain environment and return either its `{
 * environment, witness }` payload or `{ thrown }` on failure.
 *
 * @evidence contracts/common.md#principled-implementation Opens project content identities only when `projectRoot` is supplied, threads an explicit witness map, and serializes real errors into `{ thrown }`.
 * @evidence contracts/common.md#clear-and-simple-design Separates pure worker request execution from `worker_threads.parentPort` binding for direct unit testing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never reads or mutates caller globals; failures preserve real serialized error details.
 * @evidence contracts/common.md#meaningful-documentation States optional identity opening and reply framing.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates OS toolchain/path observation to `pluginBuildEnvironment`.
 * @evidence contracts/performance.md#efficient-algorithms Single `pluginBuildEnvironment` pass per request.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work `PluginContentIdentities` owns record reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns one caller-owned reply object.
 */
export function handlePluginBuildEnvironmentWorkerRequest(
  request: PluginBuildEnvironmentWorkerRequest,
  edges: {
    readonly openIdentities?: typeof PluginContentIdentities.open;
    readonly readEnvironment?: typeof pluginBuildEnvironment;
  } = {},
):
  | {
      readonly environment: ReturnType<typeof pluginBuildEnvironment>;
      readonly witness: PluginBuildEnvironmentWitness.Record;
    }
  | { readonly thrown: ReturnType<typeof serializeCompilerError> } {
  try {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const identities =
      request.projectRoot === undefined
        ? undefined
        : (edges.openIdentities ?? PluginContentIdentities.open)({
            projectRoot: request.projectRoot,
            env: request.env,
            sources: [request.directory],
          });
    return {
      environment: (edges.readEnvironment ?? pluginBuildEnvironment)(
        request.directory,
        request.env,
        witness,
        identities,
        undefined,
        request.projectRoot,
        request.batchFlags,
      ),
      witness,
    };
  } catch (error) {
    return { thrown: serializeCompilerError(error) };
  }
}
