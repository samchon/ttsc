import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { E2eProcessTrace } from "../../../../../../utils/src/E2eProcessTrace";
import { isProcessRunning } from "../../../../../../utils/src/isProcessRunning";

const { spawn, spawnSync } = E2eProcessTrace;

/**
 * Verifies retirement waits for real process and pipe closure.
 *
 * These Node children exercise only the executable/argv and OS pipe boundary;
 * they never answer a check request or impersonate a native compiler.
 *
 * 1. End input for zero and nonzero children and distinguish strict shutdown.
 * 2. Reject forced termination of an idle child that ignores input EOF, also while
 *    the parent's callbacks stay busy, and accept it for a child that still
 *    owes a reply.
 * 3. Distinguish parent exit from inherited output pipe closure.
 * 4. Block the parent once while one owner has just been asked to close and three
 *    others are in their grace, forced-join and inherited-pipe phases, and
 *    require bounded retirement of all four.
 * 5. Let a separate owner process exit while a pipe holder lives.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual ResidentCheckProcess sends EOF and joins real child processes; literal success, exit-two, forced and unjoined assertions distinguish its retirement outcomes. A separate process importing that selected owner exits after unknown joining fails while its external pipe holder survives naturally. Actual owner-thread startup exit and exception must leave repeated close and wait rejected without a child-close receipt.
 * @evidence contracts/testing.md#independent-expectations Authored children use Node exit statuses and inherited OS pipes, not check results; a living pipe owner cannot establish completed close merely because its parent exited.
 * @evidence contracts/testing.md#distinguishing-cases Zero EOF succeeds, exit two permits known-failure joining but rejects strict close, ignored EOF forces rejection, and short versus long inherited pipe holds distinguish actual join from its deadline. Unread input exceeds pipe capacity and requires pending rejection, a successful close although the busy child had to be killed, and actual PID absence, in contrast with the idle child that ignores EOF. One three-second parent block covers the original same-stack ordering and later grace, forced-join and inherited-pipe phases; EOF markers, actual parent absence and living children observed immediately before the block establish those phases independently. A busy setImmediate chain must not postpone ignored-EOF retirement indefinitely. The separate owner process exits before its five-second external descendant while repeated close and wait remain failures. Worker startup exit and exception contrast with the terminal receipts required by successful joins.
 * @evidence contracts/testing.md#execution-ownership The existing installation caller supplies the candidate SDK constructor/module URL; direct invocation without options imports maintained source and is not installed certification. Ordinary generic feature discovery does not repeat this case_ entry. Historical target matrix size is not actual executed coverage.
 * @evidence contracts/e2e.md#necessary-boundary Actual child exit, EOF and inherited stdout closure cannot be established by a simulated event emitter or direct state assertions.
 * @evidence contracts/e2e.md#shared-execution Eleven direct child roles, four pipe holders, one blocker, one observer process and its child/pipe holder, plus two owner-failure observers imply twenty-one nominal process starts plus one worker thread per selected resident client. The selected installation supplies constructor/module URL; scripts are shared without merging independent lifetime transitions or emulating compiler replies.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Distinct markers identify children, so roles overlap without sharing state. The blocked roles start only after every role that needs a responsive parent has settled. Fixture preparation and disposal errors join the failure aggregate; known-failure wait outcomes are not strict-close success. Only observed ESRCH for every recorded PID permits confined root deletion; unknown absence leaves inputs. Numeric PID files are not incarnation certificates, so reuse is an acknowledged cleanup limitation.
 * @evidence contracts/e2e.md#preserved-coverage This adds OS closure distinctions without replacing actual Go EOF, launcher IPC, diagnostic status or active watch shutdown assertions.
 */
export const case_resident_check_process_joins_actual_child_lifetimes =
  async (options?: {
    ResidentCheckProcess: ProcessConstructor;
    moduleURL: string;
  }): Promise<void> => {
    const Owner =
      options === undefined
        ? ((
            await import(
              new URL(
                "../../../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess.ts",
                import.meta.url,
              ).href
            )
          ).ResidentCheckProcess as ProcessConstructor)
        : options.ResidentCheckProcess;
    const moduleURL =
      options?.moduleURL ??
      new URL(
        "../../../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess.ts",
        import.meta.url,
      ).href;
    assert.equal(
      typeof Owner,
      "function",
      "The selected process lifetime owner must be a constructor",
    );
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-resident-close-"));
    const failures: unknown[] = [];
    const pids = new Set<number>();
    const owners: ProcessOwner[] = [];
    const wait = async (predicate: () => boolean): Promise<void> => {
      const until = Date.now() + 8_000;
      while (!predicate()) {
        assert.ok(Date.now() < until, "OS fixture condition did not settle");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    // An orphaned descendant can stay an uncollected zombie under the Linux
    // carrier subreaper; isProcessRunning counts that as ended.
    const alive = (pid: number): boolean => isProcessRunning(pid);
    const identity = async (file: string): Promise<number> => {
      await wait(
        () =>
          fs.existsSync(file) &&
          /^[1-9]\d*\n$/.test(fs.readFileSync(file, "utf8")),
      );
      const pid = Number(fs.readFileSync(file, "utf8"));
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      pids.add(pid);
      return pid;
    };
    const starting: Promise<StartedRole>[] = [];
    const start = (
      name: string,
      kind: string,
      hold: number | string,
    ): Promise<StartedRole> => {
      const role = launch(name, kind, hold);
      starting.push(role);
      return role;
    };
    const launch = async (
      name: string,
      kind: string,
      hold: number | string,
    ): Promise<StartedRole> => {
      const ready = path.join(root, `${name}.ready`);
      const childPid = path.join(root, `${name}.child`);
      const ended = path.join(root, `${name}.ended`);
      const owner = new Owner({
        binary: process.execPath,
        args: [
          path.join(root, "worker.cjs"),
          "resident",
          kind,
          ready,
          childPid,
          ended,
          String(hold),
        ],
        cwd: root,
        env: { ...process.env },
      });
      owners.push(owner);
      const pid = await identity(ready);
      const role = {
        owner,
        pid,
        ended: () => fs.existsSync(ended),
        exited: () => wait(() => !alive(pid)),
      };
      if (kind !== "pipe" && kind !== "forced-pipe")
        return { ...role, holds: () => false };
      const descendant = await identity(childPid);
      assert.equal(
        alive(descendant),
        true,
        "inherited pipe owner must be alive before EOF",
      );
      return { ...role, holds: () => alive(descendant) };
    };
    const closing = (role: StartedRole): Promise<void> => {
      const pending = role.owner.close();
      void pending.catch(() => {});
      return pending;
    };
    const attempt = async (
      name: string,
      action: () => Promise<void>,
    ): Promise<void> => {
      try {
        await action();
        console.log(`resident OS lifetime ${name}: PASS`);
      } catch (error) {
        failures.push(
          new Error(`resident OS lifetime ${name}`, { cause: error }),
        );
      }
    };
    // Observers are asynchronous children, so they block no other role. Windows
    // would hand one the pipes of a role that starts at the same moment, and
    // only the owners start their children one after the other.
    const observe = async (args: readonly string[]): Promise<string> => {
      await Promise.allSettled(starting);
      const child = spawn(
        process.execPath,
        [
          "--import",
          pathToFileURL(
            path.join(
              import.meta.dirname,
              "../../../../../../../config/register-unit-loader.mjs",
            ),
          ).href,
          ...args,
        ],
        { stdio: ["ignore", "pipe", "pipe"], timeout: 8_000 },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      const [status, signal] = await once(child, "close");
      assert.equal(signal, null);
      assert.equal(status, 0, `${stdout}\n${stderr}`);
      return stdout;
    };
    try {
      fs.cpSync(
        path.resolve(
          import.meta.dirname,
          "../../../../../fixtures/os/process-lifetime",
        ),
        root,
        { recursive: true },
      );
      E2eProcessTrace.fixturePaths(root, ["worker.cjs"]);
      // The external descendant ends naturally at five seconds. Only its lower
      // bound remains then, which the parent block below cannot disturb.
      const naturalEnds: (() => Promise<void>)[] = [];
      await Promise.all([
        attempt("zero", async () => {
          const role = await start("zero", "eof", 0);
          await role.owner.close();
          await role.owner.close();
          await role.exited();
        }),
        attempt("two", async () => {
          const role = await start("two", "eof", 2);
          await assert.rejects(role.owner.close(), /code 2/);
          await role.owner.waitForExit();
          await role.exited();
        }),
        attempt("ignored", async () => {
          const role = await start("ignored", "ignore", 0);
          await assert.rejects(
            role.owner.close(),
            /required forced termination/,
          );
          await role.owner.waitForExit();
          await role.exited();
        }),
        attempt("pipe-short", async () => {
          const role = await start("pipe-short", "pipe", 1_300);
          let settled = false;
          const pending = role.owner.close().then(() => {
            settled = true;
          });
          void pending.catch(() => {});
          await wait(role.ended);
          await role.exited();
          assert.equal(role.holds(), true);
          assert.equal(
            settled,
            false,
            "parent exit is not output pipe closure",
          );
          await pending;
        }),
        attempt("pipe-long", async () => {
          const role = await start("pipe-long", "pipe", 5_000);
          const started = Date.now();
          const outcome = await role.owner.close().then(
            () => "resolved",
            (error: Error) => error,
          );
          console.log(
            `resident OS pipe-long ${Date.now() - started}ms: ${String(outcome)}`,
          );
          assert.ok(outcome instanceof Error);
          assert.match(outcome.message, /did not close after termination/);
          assert.equal(role.holds(), true);
          await assert.rejects(
            role.owner.waitForExit(),
            /did not close after termination/,
          );
          await role.exited();
        }),
        attempt("active-parent-loop", async () => {
          const role = await start("active-parent-loop", "ignore", 0);
          const pending = closing(role);
          let pumping = true;
          const pump = (): void => {
            if (pumping) setImmediate(pump);
          };
          pump();
          let deadline: NodeJS.Timeout | undefined;
          try {
            await Promise.race([
              assert.rejects(pending, /required forced termination/),
              new Promise<never>((_, reject) => {
                deadline = setTimeout(
                  () =>
                    reject(
                      new Error(
                        "active parent callbacks must not prevent forced retirement",
                      ),
                    ),
                  4_000,
                );
              }),
            ]);
            await role.owner.waitForExit();
          } finally {
            pumping = false;
            clearTimeout(deadline);
          }
          await role.exited();
        }),
        attempt("unread-input", async () => {
          const role = await start("unread-input", "unread", 0);
          const pending = role.owner.request({
            changed: ["x".repeat(8 * 1024 * 1024)],
          });
          void pending.catch(() => {});
          // A host that still owes a reply cannot read the end of its input, so
          // ending it by force is an ordinary stop.
          await role.owner.close();
          await assert.rejects(pending);
          await role.owner.waitForExit();
          await role.exited();
        }),
        attempt("parent-event-loop-release", async () => {
          assert.match(
            await observe([
              path.join(root, "observer.cjs"),
              "resident",
              moduleURL,
              root,
            ]),
            /unknown join remains failed/,
          );
          const started = Number(
            fs.readFileSync(path.join(root, "observer.close-start"), "utf8"),
          );
          assert.ok(
            Number.isSafeInteger(started) && started > 0,
            "observer records actual retirement start after child readiness",
          );
          assert.ok(
            Date.now() - started < 4500,
            "owner process must release its own handles before the five-second descendant lifetime",
          );
          const descendant = await identity(path.join(root, "observer.child"));
          assert.equal(
            alive(descendant),
            true,
            "external pipe owner survives parent event-loop release",
          );
          naturalEnds.push(async () => {
            await wait(() => !alive(descendant));
            assert.ok(
              Date.now() - started >= 4900,
              "external pipe owner retains its authored natural lifetime",
            );
          });
        }),
        ...(["exit", "error"] as const).map((mode) =>
          attempt(`owner-${mode}`, async () => {
            assert.match(
              await observe([
                "--require",
                path.join(root, "owner-failure-preload.cjs"),
                path.join(root, "owner-failure.cjs"),
                moduleURL,
                mode,
              ]),
              new RegExp(`unknown owner ${mode} remains failed`),
            );
          }),
        ),
      ]);
      await attempt("parent block", async () => {
        const blocking = path.join(root, "blocking");
        const [direct, grace, join, pipe] = await Promise.all([
          start("blocked-event-loop", "eof", 0),
          start("armed-grace-block", "delayed-eof", 0),
          start("armed-join-block", "forced-pipe", blocking),
          start("armed-pipe-block", "pipe", 1_300),
        ]);
        // The forced parent has exited, so its join timer is armed while the
        // descendant holds the output pipe until the block has begun. A fixed
        // hold would leave a loaded machine less of the join deadline.
        const joinClosing = closing(join);
        await wait(join.ended);
        await join.exited();
        const graceClosing = closing(grace);
        const pipeClosing = closing(pipe);
        await wait(() => grace.ended() && pipe.ended());
        const blocked = await new Promise<{ closing: Promise<void> }>(
          (resolve, reject) =>
            setImmediate(() => {
              try {
                assert.equal(join.holds(), true, "forced join is pending");
                assert.equal(alive(grace.pid), true, "EOF grace is pending");
                assert.equal(pipe.holds(), true, "inherited pipe is held");
                const pending = closing(direct);
                const result = spawnSync(process.execPath, [
                  path.join(root, "blocker.cjs"),
                  blocking,
                ]);
                assert.equal(
                  result.error,
                  undefined,
                  "blocking child launch error",
                );
                assert.equal(
                  result.signal,
                  null,
                  "blocking child terminated by signal",
                );
                assert.equal(
                  result.status,
                  0,
                  "test-owned blocking child must join",
                );
                resolve({ closing: pending });
              } catch (error) {
                reject(error);
              }
            }),
        );
        await Promise.all([
          attempt("blocked-event-loop", async () => {
            await blocked.closing;
            await direct.exited();
          }),
          attempt("armed-grace-block", async () => {
            await graceClosing;
            await grace.owner.waitForExit();
            await grace.exited();
          }),
          attempt("armed-join-block", async () => {
            await assert.rejects(joinClosing, /required forced termination/);
            await join.owner.waitForExit();
          }),
          attempt("armed-pipe-block", async () => {
            await pipeClosing;
            await pipe.owner.waitForExit();
            await pipe.exited();
          }),
        ]);
      });
      for (const naturalEnd of naturalEnds)
        await attempt("external-pipe-owner", naturalEnd);
    } catch (error) {
      failures.push(error);
    } finally {
      for (const owner of owners) {
        try {
          owner.dispose();
        } catch (error) {
          failures.push(error);
        }
      }
      await Promise.allSettled(
        owners.map(async (owner) => owner.waitForExit()),
      );
      let identityScanComplete = false;
      try {
        for (const name of fs.readdirSync(root)) {
          if (!name.endsWith(".ready") && !name.endsWith(".child")) continue;
          const pid = Number(fs.readFileSync(path.join(root, name), "utf8"));
          assert.ok(
            Number.isSafeInteger(pid) && pid > 0,
            "cleanup marker must identify a positive safe PID",
          );
          pids.add(pid);
        }
        identityScanComplete = true;
      } catch (error) {
        failures.push(error);
      }
      for (const pid of pids) {
        try {
          if (alive(pid)) process.kill(pid, "SIGKILL");
        } catch (error) {
          failures.push(error);
        }
      }
      try {
        assert.equal(
          identityScanComplete,
          true,
          "unknown marker scan must retain fixture inputs",
        );
        await wait(() => [...pids].every((pid) => !alive(pid)));
        assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
        await fs.promises.rm(root, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
        assert.equal(fs.existsSync(root), false);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length !== 0)
      throw new AggregateError(failures, "resident OS lifetimes failed");
  };

type ProcessOwner = {
  request(payload: { changed: readonly string[] }): Promise<unknown>;
  close(): Promise<void>;
  dispose(): void;
  waitForExit(): Promise<void>;
};
type ProcessConstructor = new (options: {
  binary: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}) => ProcessOwner;
type StartedRole = {
  owner: ProcessOwner;
  pid: number;
  /** Whether the child has reported its input EOF. */
  ended: () => boolean;
  /** Settles once the child process is absent. */
  exited: () => Promise<void>;
  /** Whether a descendant still holds the inherited output pipe. */
  holds: () => boolean;
};
