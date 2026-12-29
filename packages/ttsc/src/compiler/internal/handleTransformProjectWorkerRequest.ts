import { CompilerContextSnapshot } from "../../internal/CompilerContextSnapshot";
import { serializeCompilerError } from "../../internal/serializeCompilerError";
import type { TransformProjectWorkerReply } from "./TransformProjectWorkerReply";
import type { TransformProjectWorkerRequest } from "./TransformProjectWorkerRequest";
import { SidecarEnvironment } from "./sharedHost/SidecarEnvironment";
import { transformProjectInMemory } from "./transformProjectInMemory";

/**
 * Execute one `TransformProjectWorkerRequest` by adopting its environment,
 * restoring serialized plugins, running `transform`, and returning a structured
 * reply capturing either `output` or `thrown`.
 *
 * @evidence contracts/common.md#principled-implementation Adopts the exact request environment before invoking `transform` and serializes thrown errors losslessly into the wire reply.
 * @evidence contracts/common.md#clear-and-simple-design Isolates pure worker request execution from `worker_threads.parentPort` wiring so unit tests verify both success and failure replies directly.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never fabricates empty outputs on error; restores serialized plugins through `CompilerContextSnapshot.restorePlugins`.
 * @evidence contracts/common.md#meaningful-documentation States environment adoption, plugin restoration and reply framing.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates Windows/POSIX environment replacement to `SidecarEnvironment.replace`.
 * @evidence contracts/performance.md#efficient-algorithms Single environment adoption and single transform invocation per request.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each worker request carries its own transform inputs; warm worker threads own module cache reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns one reply value and retains no request references.
 */
export function handleTransformProjectWorkerRequest(
  request: TransformProjectWorkerRequest,
  edges: {
    readonly adoptEnvironment?: (
      env: Record<string, string | undefined>,
    ) => void;
    readonly transform?: typeof transformProjectInMemory;
  } = {},
): TransformProjectWorkerReply {
  (
    edges.adoptEnvironment ??
    ((env) => SidecarEnvironment.replace(process.env, env))
  )(request.env);
  try {
    return {
      output: (edges.transform ?? transformProjectInMemory)(
        CompilerContextSnapshot.restorePlugins(
          request.context,
          request.serializedPlugins,
        ),
        request.resident,
      ),
    };
  } catch (error) {
    return {
      thrown: serializeCompilerError(error),
    };
  }
}
