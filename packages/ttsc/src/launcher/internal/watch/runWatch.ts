import path from "node:path";

import { ResidentCheckProcessPool } from "../../../compiler/internal/ResidentCheckProcessPool";
import { ResidentCheckWatchSession } from "../../../compiler/internal/build/ResidentCheckWatchSession";
import { CompilerProjectSelection } from "../../../compiler/internal/project/CompilerProjectSelection";
import { E2ETrace } from "../../../internal/E2ETrace";
import type { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import type { TtscSingleFileEmitOptions } from "../../../structures/internal/TtscSingleFileEmitOptions";
import { HeldTerminationSignals } from "../../../system/process/HeldTerminationSignals";
import { PendingResidentCheckWatchChanges } from "../PendingResidentCheckWatchChanges";
import type { parseTtscBuildArgs } from "../parseTtscBuildArgs";
import { relativeToCwd } from "../relativeToCwd";
import { AsyncWatchTopology } from "./AsyncWatchTopology";
import { WatchBatch } from "./WatchBatch";
import type { WatchInputChange } from "./WatchInputChange";
import { WatchSettlement } from "./WatchSettlement";
import { WorkspaceProjectWatch } from "./WorkspaceProjectWatch";
import { watchChangeWaited } from "./watchChangeWaited";

/**
 * Build, watch what the build read, and build again for every change, until a
 * signal or the parent process ends the watch.
 *
 * The call returns before the first build finishes. Changes heard while the
 * inputs are first registered join that build, and changes heard during a build
 * start exactly one more after it. A failed or throwing build keeps the watch
 * alive. Closing waits for the running build, the resident hosts and the
 * watchers, and reports the latest completed build's status. A second Ctrl+C or
 * Ctrl+Break ends a closing watch at once; no other signal cuts it short, since
 * a closed terminal may send its own more than once.
 *
 * Output nobody can receive any more, as after its terminal closed, ends the
 * watch as a signal does. Output that fails for another reason, as on a full
 * disk, ends it as a failure.
 *
 * @param options The parsed command line.
 * @param checkOnly Whether no build of this watch may write output.
 * @param buildFile Build the one named file, for a watch of a single file.
 * @param edges The watchers, build owners, signals, process and timer this
 *   watch works through; the real ones by default.
 * @returns The status known so far, which is a failure only when nothing could
 *   be started.
 * @evidence contracts/common.md#principled-implementation A cycle publishes its report at the membership revision it began with. The first change during the cycle starts the wait and the last subsequent arrival can extend it within the limit.
 * @evidence contracts/common.md#clear-and-simple-design One loop owns scheduling, output order and shutdown; the topology hears, the session builds and the workspace watch owns delegated projects.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Silence never stands for idleness: a settle request is answered from the state of every owner. A shutdown failure is reported, not dropped.
 * @evidence contracts/common.md#meaningful-documentation The prose states when the call returns, what joins which build and what closing waits for.
 * @evidence contracts/portability.md#os-neutral-implementation Signals and the parent channel come from the process edge, and messages name paths through the physical path resolver.
 * @evidence contracts/performance.md#efficient-algorithms Only the first change consults system latency. Further changes queued during a build each read the monotonic clock once. Each step asks the root and projects heard since the previous step for queued notifications in parallel. The first build needs no round trip. Each cycle pays for the build and reconciliation.
 * @evidence contracts/performance.md#reuse-equivalent-work Delegated projects share resident processes. A build's Program answers the watch's membership. A single-file report can certify the next failure only across a complete batch without invalidation. After a plugin watch fails, each subsequent cycle selects execution again without scheduling a cycle just for the loss.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A batch retains one callback per contributing project until the build starts or the watch closes. Closing releases the timer, the channel listeners, the watchers, the sessions and the process pool, whichever of them fails, and at last the signals. One listener per output stream stays until the process ends, since a write can fail after all of it.
 */
export function runWatch(
  options: Options,
  checkOnly: boolean,
  buildFile: (
    options: Options &
      Pick<
        TtscSingleFileEmitOptions,
        | "lastProgramFile"
        | "onDescriptorInputs"
        | "onProgramFiles"
        | "onProjectInputs"
        | "onWatchInputs"
        | "watchChange"
      >,
  ) => Promise<number>,
  edges: WatchEdges = NATIVE_EDGES,
): number {
  const { host, now } = edges;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  let topology: AsyncWatchTopology | undefined;
  const invocation = {
    ...(checkOnly ? { ...options, emit: false } : options),
    cwd,
    onWatchInputs: (
      inputs: readonly string[],
      identities?: PluginContentIdentities.Store,
      workspace?: ITtscCompilerTransformation.ISuccess["workspaceInputs"],
      repairedWorkspaceAnchors?: readonly string[],
    ) => {
      return topology?.setExtraInputs(
        inputs,
        identities,
        workspace,
        repairedWorkspaceAnchors,
      );
    },
    onDescriptorInputs: (files: readonly string[], since: number) => {
      return topology?.setDescriptorInputs(files, since);
    },
    onProjectInputs: (inputs: ITtscProjectInputSnapshot) => {
      return topology?.setProjectInputs(inputs);
    },
    quiet: true,
  };
  const root = CompilerProjectSelection.read(invocation).project.root;
  let started = false;
  let running = false;
  let closed = false;
  let active: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let rerunRequestedAt: number | undefined;
  let lastQueuedChangeAt: number | undefined;
  const batch = new WatchBatch(() => deliverBatch(), edges.delay, now);
  const settlement = new WatchSettlement();
  let completedBuilds = 0;
  // The root project and every delegated project share the resident processes
  // of hosts that serve several projects, so a source they all import is
  // parsed once (#2087).
  const residentCheckProcesses = edges.pool();
  const resident =
    invocation.files.length === 0
      ? edges.session(residentCheckProcesses)
      : undefined;
  // The consumer's watch and every delegated project's watch report a lost
  // project-input root with the same line.
  const reportUnobservedProjectInputRoots = (
    roots: readonly string[],
  ): void => {
    for (const root of roots) {
      host.stderr.write(
        `[ttsc] project-input watch unavailable on ${watchMessagePath(cwd, root)}; changes under this root are found late or with the next build\n`,
      );
    }
  };
  const onFailure = (error: unknown) => {
    if (closed) return;
    lastStatus = lastStatus === 0 ? 2 : lastStatus;
    host.stderr.write(`${formatError(error)}\n`);
    void finish();
  };
  // One delivery per contributing port, including a project first heard
  // while another port is answering (#3294). A quiet workspace costs none.
  let contributors: Set<() => Promise<void>> | undefined;
  let delivering = 0;
  // Each cycle checks the delegated workspace projects a one-shot check would,
  // and watches each one so its own edits start a cycle (#1994).
  const workspace =
    invocation.files.length === 0
      ? edges.workspace(
          { ...invocation, residentCheckProcesses },
          {
            onChange: (change, flush) => triggerDelegated(change, flush),
            onError: (location, error) => {
              host.stderr.write(
                `[ttsc] watch error on ${watchMessagePath(cwd, location)}: ${formatError(error)}\n`,
              );
            },
            onFailure,
            onProjectInputWatchUnavailable: reportUnobservedProjectInputRoots,
          },
        )
      : undefined;
  const pendingChanges = new PendingResidentCheckWatchChanges();
  // Tracks the most recent build's exit code so the watch session can exit
  // non-zero when its latest rebuild failed, instead of always reporting 0.
  let lastStatus = 0;
  let completedBuild = false;
  // A project session owns its own proof (#2461, #3540).
  const lastProgramFile: TtscSingleFileEmitOptions["lastProgramFile"] =
    resident === undefined ? {} : undefined;

  const runOnce = async () => {
    const watch = topology!;
    const change = pendingChanges.take();
    // A cycle for delegated projects alone may repeat the root's last result.
    const membershipRevision = watch.beginBuild(change.delegated === true);
    settlement.changed();
    if (host.env.TTSC_WATCH_DEBUG_INPUTS)
      debugWatchInputs(host, `cycle ${JSON.stringify(change)}`);
    let completed = false;
    // The marker that concludes the cycle. It is written only once the cycle's
    // inputs are watched, as tsc reports "Watching for file changes" after its
    // watchers exist: an edit made after it is never taken as a baseline.
    let marker: string | undefined;
    // The root project's membership as this cycle's own producer reported it;
    // the post-build refresh uses it instead of listing again (#1865).
    let programFiles: readonly string[] | undefined;
    // What a build that loaded its Program reported, for the imports it left
    // unresolved.
    let diagnostics: TtscBuildResult["diagnostics"] | undefined;
    try {
      if (!options.preserveWatchOutput) {
        host.stdout.write("\x1bc");
      }
      host.stdout.write(
        `[ttsc] rebuilding at ${new Date().toLocaleTimeString()}\n`,
      );
      // The scheduled rebuild fires from setTimeout, outside runTtsc's
      // top-level try/catch. runBuild/runSingleFile/loadProjectPlugins/
      // readProjectConfig can throw (plugin go-build failure, tsconfig edited
      // to invalid JSON, single-file invariant). Catch here so a throwing
      // rebuild reports a clear failure and the watcher keeps running instead
      // of crashing the process with an uncaught exception.
      const status = await (resident === undefined
        ? buildFile({
            ...invocation,
            lastProgramFile,
            watchChange: change,
            // The project build's Program answers the watch's membership,
            // as it does in project mode.
            onProgramFiles: (files, reported) => {
              programFiles = files;
              diagnostics = reported;
            },
          })
        : (async () => {
            const buildOptions = {
              ...invocation,
              // The build's Program answers the watch's membership (#1865).
              reportProgramFiles: true,
              ...(workspace === undefined
                ? {}
                : {
                    checkWorkspaceProjects: workspace.checks(),
                    checkWorkspaceProjectsAsync: workspace.checksAsync(),
                    onStaleWatchInputs: () => trigger(),
                  }),
            };
            const result = await resident.run(buildOptions, change);
            // A stopped watch concludes this build with no marker, so its
            // diagnostics are not printed either.
            if (closed) return result.status;
            programFiles = result.programFiles;
            diagnostics = result.diagnostics;
            // Watch output is one ordered stream. The diagnostics a build
            // produced and the "[ttsc] watch build …" marker that concludes
            // them reach a single merged reader, and on two pipes the OS may
            // hand it the marker first — a reader that counts the build on the
            // marker then snapshots before the diagnostics land and sees an
            // empty build. The rebuilding banner, the screen clear, and the
            // marker are already on stdout, so the diagnostics join them there,
            // the way tsc --watch prints everything to one place.
            if (result.stdout) host.stdout.write(result.stdout);
            if (result.stderr) host.stdout.write(result.stderr);
            return result.status;
          })());
      if (closed) return;
      lastStatus = status;
      completedBuild = true;
      completed = true;
      marker = status === 0 ? "watch build complete" : "watch build failed";
    } catch (error) {
      if (closed) return;
      // A single-file build throws even after publishing a whole Program
      // with diagnostics. Otherwise it may have missed the edits it took.
      if (resident !== undefined || !programFiles?.length)
        pendingChanges.push(undefined, true);
      // Same ordered-stream rule as the build path: the failure text goes on
      // the stream the marker uses, so a merged reader sees them in order
      // rather than racing two pipes.
      host.stdout.write(`${formatError(error)}\n`);
      lastStatus = lastStatus === 0 ? 2 : lastStatus;
      completedBuild = true;
      marker = "watch build failed";
    } finally {
      watch.endBuild();
      // A single-file build that failed after loading its Program still
      // reported it. A withdrawal drops the old list even if a newer edit
      // already superseded this build's diagnostics (#3522).
      const current = watch.membershipRevision === membershipRevision;
      if (lastProgramFile && (!current || !programFiles?.length))
        lastProgramFile.previous = undefined;
      if (
        (completed || programFiles !== undefined) &&
        !closed &&
        (current || programFiles?.length === 0)
      ) {
        try {
          // A filesystem event can arrive after the build reports completion
          // but before post-build reconciliation reaches its re-resolution.
          // Notify for a membership change here as well, otherwise that new
          // input is silently absorbed into the watch set without a rebuild.
          // The worker can already have observed a change whose notification
          // is still in flight. It checks the same revision before applying
          // this build's report.
          await watch.refresh(true, programFiles, membershipRevision);
          // The files an unresolved import waits for are in no Program, so
          // their places are watched on their own (#2231).
          if (current && diagnostics !== undefined && !closed)
            await watch.followUnresolvedImports(diagnostics);
        } catch (error) {
          pendingChanges.lose();
          host.stderr.write(
            `[ttsc] watch error on ${watchMessagePath(cwd, root)}: ${formatError(error)}\n`,
          );
        }
      } else if (!completed && !closed) {
        try {
          // A build that threw reported no membership, so a registration or a
          // first membership waiting for that report lists (#2016). Otherwise
          // the next build reads whatever this one missed, and its report
          // re-resolves.
          await watch.refresh(
            true,
            undefined,
            membershipRevision,
            "reportFailed",
          );
        } catch (error) {
          pendingChanges.lose();
          host.stderr.write(
            `[ttsc] watch error on ${watchMessagePath(cwd, root)}: ${formatError(error)}\n`,
          );
        }
      }
      // Delegated projects register, publish and verify before the cycle ends,
      // so a change they report afterwards requests the next one.
      try {
        if (!closed) await workspace?.settle(completed);
      } finally {
        if (marker !== undefined) {
          host.stdout.write(`[ttsc] ${marker}\n`);
          ++completedBuilds;
        }
        // A cycle that started no host needs no thread for one. The pool's
        // close joins it.
        void residentCheckProcesses.dismiss();
        running = false;
      }
    }
    // Scheduling the pending batch preserves delegated-only changes.
    if (!closed && rerunRequestedAt !== undefined) schedule();
    settlement.changed();
  };
  const trigger = (change?: WatchInputChange, reload = false) => {
    if (closed) return;
    pendingChanges.push(change, reload);
    schedule(change);
  };
  // A delegated workspace project's own watch reports its edits. Alone, they
  // leave the root project's results standing, so the cycle runs only the
  // delegated checks.
  const triggerDelegated = (
    change?: WatchInputChange,
    flush?: () => Promise<void>,
  ) => {
    if (closed) return;
    if (flush && !contributors?.has(flush)) {
      (contributors ??= new Set()).add(flush);
      if (delivering !== 0) joinDelivery(flush());
    }
    pendingChanges.pushDelegated();
    schedule(change);
  };
  const schedule = (change?: WatchInputChange) => {
    settlement.changed();
    // The first build drains notifications delivered before the refresh reply.
    // A batch that waits already counts from its first change.
    if (!started) return;
    if (batch.open) return batch.hear();
    if (running) {
      // Only the first change sets the deadline. A later notification
      // can fall in the final step while this build still runs (#3443).
      if (rerunRequestedAt === undefined)
        rerunRequestedAt = now() - edges.waited(change);
      else lastQueuedChangeAt = now();
      return;
    }
    if (rerunRequestedAt === undefined)
      return batch.start(edges.waited(change));
    const end = now();
    batch.start(
      end - rerunRequestedAt,
      lastQueuedChangeAt === undefined ? undefined : end - lastQueuedChangeAt,
      end,
    );
    rerunRequestedAt = undefined;
    lastQueuedChangeAt = undefined;
  };

  const close = (): Promise<void> => {
    if (closing !== undefined) return closing;
    E2ETrace.watchShutdown("close-start", {
      residentSelected: resident !== undefined,
      activeSelected: active !== undefined,
    });
    closed = true;
    contributors = undefined;
    settlement.changed();
    batch.close();
    // Whoever interrupts again does not want to wait for the shutdown.
    for (const signal of ["SIGINT", "SIGBREAK"] as const) releaseSignal(signal);
    host.off("message", onMessage);
    host.off("disconnect", onDisconnect);
    const topologyClosing = topology?.close() ?? Promise.resolve();
    const residentClosing = resident?.close() ?? Promise.resolve();
    const workspaceClosing = workspace?.close() ?? Promise.resolve();
    const activeClosing = active ?? Promise.resolve();
    // The sessions return their leases first; the pool then retires whatever
    // process a failed close left behind.
    const poolClosing = Promise.allSettled([
      residentClosing,
      workspaceClosing,
    ]).then(() => residentCheckProcesses.close());
    closing = Promise.allSettled([
      topologyClosing,
      residentClosing,
      workspaceClosing,
      activeClosing,
      poolClosing,
    ]).then((results) => {
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (errors.length !== 0)
        throw new AggregateError(
          errors,
          `ttsc: watch shutdown failed: ${errors.map(formatError).join("; ")}`,
        );
    });
    if (host.env.TTSC_E2E_TRACE) {
      // Observe the original promises without substituting their settlements.
      void residentClosing.then(
        () =>
          E2ETrace.watchShutdown("resident-settled", { outcome: "fulfilled" }),
        () =>
          E2ETrace.watchShutdown("resident-settled", { outcome: "rejected" }),
      );
      void activeClosing.then(
        () =>
          E2ETrace.watchShutdown("active-settled", { outcome: "fulfilled" }),
        () => E2ETrace.watchShutdown("active-settled", { outcome: "rejected" }),
      );
      void closing.then(
        () =>
          E2ETrace.watchShutdown("close-promise-settled", {
            outcome: "fulfilled",
          }),
        () =>
          E2ETrace.watchShutdown("close-promise-settled", {
            outcome: "rejected",
          }),
      );
    }
    void closing.catch(() => {});
    return closing;
  };
  const finish = async (id?: string): Promise<void> => {
    E2ETrace.watchShutdown("finish-start", { stopId: id });
    try {
      await close();
      E2ETrace.watchShutdown("close-settled", {
        stopId: id,
        outcome: "fulfilled",
      });
      host.exitCode = toExitCode(lastStatus);
      if (id !== undefined && host.connected && host.send !== undefined) {
        E2ETrace.watchShutdown("ack-send", { stopId: id });
        await new Promise<void>((resolve, reject) => {
          host.send!(
            {
              type: "ttsc.watch.stopped",
              id,
              status: completedBuild ? lastStatus : null,
            },
            (error: Error | null) => {
              E2ETrace.watchShutdown("ack-callback", {
                stopId: id,
                outcome: error === null ? "fulfilled" : "rejected",
              });
              error === null ? resolve() : reject(error);
            },
          );
        });
      }
    } catch (error) {
      E2ETrace.watchShutdown("finish-rejected", { stopId: id });
      host.stderr.write(`${formatError(error)}\n`);
      host.exitCode = toExitCode(lastStatus === 0 ? 2 : lastStatus);
    } finally {
      if (host.connected) {
        E2ETrace.watchShutdown("disconnect-start", {
          stopId: id,
          selected: host.disconnect !== undefined,
        });
        try {
          host.disconnect?.();
          E2ETrace.watchShutdown("disconnect-return", {
            stopId: id,
            outcome: "fulfilled",
          });
        } catch (error) {
          E2ETrace.watchShutdown("disconnect-return", {
            stopId: id,
            outcome: "rejected",
          });
          host.stderr.write(`${formatError(error)}\n`);
          host.exitCode = toExitCode(lastStatus === 0 ? 2 : lastStatus);
        }
      }
      for (const signal of [...signalReleases.keys()]) releaseSignal(signal);
      E2ETrace.watchShutdown("finish-end", {
        stopId: id,
        exitCode: host.exitCode,
      });
    }
  };
  const signalReleases = new Map<NodeJS.Signals, () => void>();
  const releaseSignal = (signal: NodeJS.Signals): void => {
    signalReleases.get(signal)?.();
    signalReleases.delete(signal);
  };
  const onSignal = () => {
    // The shutdown that runs already is the answer to every later one.
    if (!closed) void finish();
  };
  const onOutputError = (error: Error): void => {
    if (!isReaderGone(error)) {
      lastStatus = lastStatus === 0 ? 2 : lastStatus;
      // The other stream may still take it.
      if (!closed) host.stderr.write(`${formatError(error)}\n`);
    }
    if (!closed) void finish();
  };
  const onDisconnect = () => {
    void finish();
  };
  const onMessage = (message: unknown) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      message.type === "ttsc.watch.stop" &&
      "id" in message &&
      typeof message.id === "string" &&
      message.id.length !== 0
    ) {
      const id = message.id;
      E2ETrace.watchShutdown("ipc-stop-received", { stopId: id });
      void finish(id);
    } else if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      message.type === "ttsc.watch.settle" &&
      "id" in message &&
      typeof message.id === "string" &&
      message.id.length !== 0
    ) {
      const id = message.id;
      // Build markers retain their exact text and one marker per cycle. IPC
      // travels on another pipe, so its receipt carries the completed count:
      // a caller must drain those stdout markers before using the boundary.
      void settlement
        .wait(
          async () => {
            await topology?.whenIdle();
            await workspace?.whenIdle();
            if (closed) throw new Error("ttsc: watch closed before settling");
            return (
              started &&
              !running &&
              rerunRequestedAt === undefined &&
              !batch.open
            );
          },
          async () => {
            if (host.connected && host.send !== undefined)
              await new Promise<void>((resolve, reject) => {
                host.send!(
                  { type: "ttsc.watch.settled", id, builds: completedBuilds },
                  (error: Error | null) =>
                    error === null ? resolve() : reject(error),
                );
              });
          },
        )
        .catch((error: unknown) => {
          if (!closed) {
            host.stderr.write(`${formatError(error)}\n`);
            lastStatus = lastStatus === 0 ? 2 : lastStatus;
            void finish();
          }
        });
    }
  };
  const delivered = () => {
    if (--delivering !== 0) return;
    contributors = undefined;
    if (!closed && batch.complete()) startRun();
  };
  const joinDelivery = (reply: Promise<void>) => {
    ++delivering;
    void reply.then(delivered, onFailure);
  };
  const deliverBatch = () => {
    // The batch stays open through all replies. FIFO delivery orders a
    // single port only, even when projects share a worker (#3261, #3294).
    if (closed) return;
    joinDelivery(topology!.flushNotifications());
    if (contributors) for (const flush of contributors) joinDelivery(flush());
  };
  const startRun = () => {
    if (closed || !started) return;
    if (running) return schedule();
    running = true;
    active = runOnce();
    void active.catch((error: unknown) => {
      host.stderr.write(`${formatError(error)}\n`);
      lastStatus = lastStatus === 0 ? 2 : lastStatus;
      void finish();
    });
  };

  topology = edges.topology(invocation, {
    mayMissChanges: () => pendingChanges.lost,
    onCompared: (reached) => pendingChanges.compare(reached),
    onCovered: () => pendingChanges.regain(),
    onFailure,
    onError: (location, error, reload) => {
      pendingChanges.lose(reload);
      host.stderr.write(
        `[ttsc] watch error on ${watchMessagePath(cwd, location)}: ${formatError(error)}\n`,
      );
    },
    onProjectInputWatchUnavailable: (roots) => {
      pendingChanges.lose();
      reportUnobservedProjectInputRoots(roots);
    },
    onInputChange: (change) => {
      if (host.env.TTSC_WATCH_DEBUG_INPUTS) {
        const { kind, invalidate, path } = change;
        const name =
          path === undefined ? "(unnamed)" : watchMessagePath(cwd, path);
        debugWatchInputs(
          host,
          `change ${kind}${invalidate === true ? " invalidate" : ""} ${name}`,
        );
      }
      trigger(change);
    },
    onMembershipCandidates: async (paths) => {
      const answer = (await resident?.membership(paths)) ?? "unknown";
      if (host.env.TTSC_WATCH_DEBUG_INPUTS)
        debugWatchInputs(
          host,
          `membership ${answer} ${JSON.stringify(paths.map((file) => watchMessagePath(cwd, file)))}`,
        );
      return answer;
    },
    onProjectInputWatchRoots: host.env.TTSC_WATCH_DEBUG_INPUTS
      ? (roots) =>
          debugWatchInputs(
            host,
            `roots ${JSON.stringify(roots.map((root) => watchMessagePath(cwd, root)))}`,
          )
      : undefined,
    onRepeatedRewrite: async (file) =>
      (await resident?.judgeRewrite(file)) ?? "unknown",
    onTopologyChange: () => trigger(undefined, true),
    onUnresolvedLookups: async () => resident?.unresolvedLookups(),
  });
  const start = async (): Promise<void> => {
    // This thread only waits for the registration, so the thread that will own
    // the first build's host starts beside it.
    if (resident !== undefined) residentCheckProcesses.prepare();
    // The first build reads every directory after this registration and
    // reports its membership, which answers the root project in place of a
    // listing before and after it, as tsc's watch reads its first Program
    // (#2016).
    await topology!.refresh(false, undefined, undefined, "reportFollows");
    if (closed) return;
    host.stdout.write(`[ttsc] watching ${watchMessagePath(cwd, root)}\n`);
    started = true;
    startRun();
  };
  // A write fails after it returned, and an unheard failure ends the process
  // before anything is released.
  host.stdout.on("error", onOutputError);
  host.stderr.on("error", onOutputError);
  try {
    // Held, so a synchronous wait for another process, such as a plugin
    // build lock, sets them aside and a signal then ends the watch at once.
    // Closing its terminal or console window sends SIGHUP on every platform,
    // and Ctrl+Break sends SIGBREAK on Windows; elsewhere nothing sends that.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const)
      signalReleases.set(signal, edges.hold(signal, onSignal));
    if (host.connected) {
      host.on("message", onMessage);
      host.on("disconnect", onDisconnect);
    }
    void start().catch((error: unknown) => {
      if (closed) return;
      lastStatus = lastStatus === 0 ? 2 : lastStatus;
      host.stderr.write(`${formatError(error)}\n`);
      void finish();
    });
  } catch (error) {
    // Refresh may fail after acquiring only part of the watch set. Release that
    // partial ownership as well as setup's signal listeners before returning.
    lastStatus = lastStatus === 0 ? 2 : lastStatus;
    host.stderr.write(`${formatError(error)}\n`);
    void finish();
    return toExitCode(lastStatus);
  }
  return toExitCode(lastStatus);
}

/** How a watch message names `location`: relative to the cwd, `.` for itself. */
function watchMessagePath(cwd: string, location: string): string {
  return relativeToCwd(cwd, location) || ".";
}

// Coerces a build status into a valid process exit code: 0 stays 0, any
// non-zero (or non-finite) status collapses to 1 so the session signals failure.
function toExitCode(status: number): number {
  return Number.isInteger(status) && status >= 0 && status <= 255 ? status : 1;
}

/**
 * Opt-in report of what the project-input layer is watching and announcing.
 *
 * A watch that goes quiet is indistinguishable from a watch with nothing to
 * say: the build simply never runs again, and the transcript that survives says
 * only that. This separates the two — the roots line states what is covered,
 * and a change line states what was announced — so a missing rebuild can be
 * attributed to the watch that never saw the file or to the decision that
 * declined to report it. Callers check the debug flag before formatting any
 * paths (#3114). The same ordered stream carries the builds they explain.
 */
function debugWatchInputs(host: WatchEdges["host"], message: string): void {
  host.stdout.write(`[ttsc:debug] ${message}\n`);
}

/**
 * Whether a write failed because its terminal, console or pipe is gone: EIO and
 * ENXIO for a terminal, EBADF for a Windows console, the others for a pipe.
 */
function isReaderGone(error: NodeJS.ErrnoException): boolean {
  return [
    "EBADF",
    "ECONNRESET",
    "EIO",
    "ENOTCONN",
    "ENXIO",
    "EOF",
    "EPIPE",
  ].includes(error.code ?? "");
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

type Options = ReturnType<typeof parseTtscBuildArgs>;

/** What a watch works through. */
type WatchEdges = {
  /** Start the timer that ends a batch of changes. */
  delay: (start: () => void, milliseconds: number) => NodeJS.Timeout;

  /** Hear a termination signal until the returned function is called. */
  hold: typeof HeldTerminationSignals.hold;

  /** The process whose streams, parent channel and exit code are used. */
  host: Pick<
    NodeJS.Process,
    "connected" | "disconnect" | "env" | "off" | "on" | "send"
  > & {
    exitCode?: NodeJS.Process["exitCode"];
    stderr: OutputStream;
    stdout: OutputStream;
  };

  /** Monotonic milliseconds for the queue and its timers. */
  now: () => number;

  /** Own the resident processes every project of the watch shares. */
  pool: () => ResidentCheckProcessPool;

  /** Own the builds of a project watch. */
  session: (
    pool: ResidentCheckProcessPool,
  ) => Pick<
    ResidentCheckWatchSession,
    "close" | "judgeRewrite" | "membership" | "run" | "unresolvedLookups"
  >;

  /** Hear the project's inputs. */
  topology: (
    ...request: ConstructorParameters<typeof AsyncWatchTopology>
  ) => AsyncWatchTopology;

  /** How long a change waited before the watch heard it, in milliseconds. */
  waited: (change: WatchInputChange | undefined) => number;

  /** Own the checks of delegated workspace projects. */
  workspace: (
    ...request: ConstructorParameters<typeof WorkspaceProjectWatch>
  ) => WorkspaceProjectWatch;
};

/** What the watch prints to, and what tells that a write failed. */
type OutputStream = {
  on(event: "error", listener: (error: Error) => void): unknown;
  write(text: string): unknown;
};

const NATIVE_EDGES: WatchEdges = {
  delay: setTimeout,
  hold: HeldTerminationSignals.hold,
  host: process,
  now: () => performance.now(),
  pool: () => new ResidentCheckProcessPool(),
  session: (pool) => new ResidentCheckWatchSession(pool),
  topology: (...request) => new AsyncWatchTopology(...request),
  waited: (change) => watchChangeWaited(change),
  workspace: (...request) => new WorkspaceProjectWatch(...request),
};
