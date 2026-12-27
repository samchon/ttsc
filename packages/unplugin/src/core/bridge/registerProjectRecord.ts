import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";
import type { HostWatchBridge } from "./HostWatchBridge";
import { MANAGED_PROJECT_RECORDS } from "./MANAGED_PROJECT_RECORDS";
import { PROJECT_BATCH_MATCHERS } from "./PROJECT_BATCH_MATCHERS";
import { projectSignals } from "./projectSignals";
import { signalProjectRecordFile } from "./signalProjectRecordFile";

/**
 * Hand one delivery's dependency files to a build host, and its inputs to the
 * session's bridge when the host is watching.
 *
 * This is the whole of what a build host learns from a delivery: the files go
 * through the host's own file channel, the same one that watches the module
 * itself, requesting the host's watcher or persistent-cache dependency. This
 * handoff does not certify host receipt or a subsequent rebuild. A watching
 * session's bridge observes the generation's inputs and moves a file when one
 * changes (`openHostWatchBridge`); a one-shot build has no bridge, and its next
 * start proves the record against the disk (`refreshProjectRecordFiles`).
 *
 * A host that names the delivered `module` depends on signals
 * (`projectSignals`), never on the record itself, which this very delivery may
 * have written while the host builds. `watchProject` takes the project's
 * signal, and `watchModule`, for a host that relates files to modules, the
 * module's own. Where they cannot be created the module depends on the record,
 * and so does every module of a host that names none.
 *
 * Its place in the adapter's invalidation model, and the units beside it, are
 * mapped in the maintainer page
 * `website/src/content/docs/development/reference/unplugin-invalidation.mdx`.
 *
 * @returns The state the module was delivered under (`HostWatchBridge.owes`),
 *   when a bridge gave one.
 * @evidence contracts/common.md#principled-implementation
 *   Watching sessions register generation inputs with the bridge before the
 *   host is handed the files; one-shot hosts need only those persisted
 *   dependencies for their next-start proof. The bridge owns immutable
 *   batches, so it can use the grouped predicate for this registration.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One operation coordinates the two ownership boundaries without embedding
 *   filesystem validation or bundler-specific watcher behavior.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Supported channels and adapter-owned observation replace direct compiler
 *   input registration. A signal that cannot be created is never reported as
 *   handed over.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs identify the delivery and bridge roles, the files each
 *   host takes, the fallback and the maintainer map.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing; the bridge and the host own what the registration keeps.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A delivery pays one metadata read per signal. With a bridge, inputs()
 *   derives its evidence population before delegated observer registration;
 *   without one that producer is not called. Host channels own their cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A registration is an effect run for every delivery; identical input arrays are deduplicated by the bridge, not here.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Native record, module and input spellings cross the host and bridge
 *   boundary unchanged. Forwarding itself proves no host watch coverage.
 */
export function registerProjectRecord(props: {
  /** The host's own file channel, for the record. */
  addWatchFile: (file: string) => void;

  /** The session's bridge, present only while the host is watching. */
  bridge?: { instance: HostWatchBridge; startedAt: number };

  /** What the delivery handed over (`TtscTransformHooks.project`). */
  registration: TtscProjectRegistration;

  /** The delivery's module, for a host that takes signals. */
  module?: {
    file: string;
    watchModule?: (file: string) => void;
    watchProject: (file: string) => void;
  };

  /** Reads a signal's metadata; the native file system if omitted. */
  look?: Parameters<typeof projectSignals.ensure>[4];
}): string | undefined {
  const { module, registration } = props;
  const { digest, failed, inputs, record } = registration;
  const affected =
    registration.affected === undefined
      ? undefined
      : (PROJECT_BATCH_MATCHERS.get(registration.affected) ??
        registration.affected);
  const privateStorage = registration[MANAGED_PROJECT_RECORDS] === true;
  const files =
    module === undefined
      ? undefined
      : openSignals(record, module, privateStorage, props.look);
  const state = props.bridge?.instance.register(
    record,
    inputs(),
    failed,
    props.bridge.startedAt,
    privateStorage,
    false,
    module === undefined || files === undefined
      ? undefined
      : {
          ...(affected === undefined ? {} : { affected }),
          ...(digest === undefined ? {} : { digest }),
          file: module.file,
          signal: files.module,
        },
  );
  if (module === undefined || files === undefined) {
    props.addWatchFile(record);
    return undefined;
  }
  module.watchProject(files.project);
  module.watchModule?.(files.module);
  return state;
}

/** Create what the module's host is to depend on, or nothing if it cannot. */
function openSignals(
  record: string,
  module: { file: string; watchModule?: unknown },
  privateStorage: boolean,
  look: Parameters<typeof projectSignals.ensure>[4],
): { module: string; project: string } | undefined {
  const files = {
    module: projectSignals.ofModule(record, module.file),
    project: projectSignals.ofProject(record),
  };
  try {
    // A host may still restore modules that an adapter without signals
    // delivered. They depend on the record alone, so they run once more now and
    // are never left behind by a change that moves signals only. The record
    // moves before the signal exists, since both would move together.
    projectSignals.ensure(
      files.project,
      "",
      privateStorage,
      module.watchModule === undefined
        ? undefined
        : () => void signalProjectRecordFile(record, privateStorage),
      look,
    );
    if (module.watchModule !== undefined)
      projectSignals.ensure(
        files.module,
        module.file,
        privateStorage,
        undefined,
        look,
      );
    return files;
  } catch {
    return undefined;
  }
}
