import { TestProject } from "@ttsc/testing";
import { createRequire } from "node:module";

import { E2eProcessTrace } from "../../../../../../utils/src/E2eProcessTrace";
import { isProcessRunning } from "../../../../../../utils/src/isProcessRunning";
import { mapDrive } from "../../../../internal/mapDrive";
import { reportMissingCapability } from "../../../../internal/reportMissingCapability";
import {
  assert,
  commonJsProject,
  fs,
  path,
  spawn,
  ttscBin,
  ttsxBin,
  workspaceRoot,
} from "../../../../internal/ttsc/internal/plugin-corpus";
import { WatchSession } from "../../../../internal/ttsc/internal/watch";

/**
 * Verifies a plugin-free check watch keeps upstream incremental state private
 * to its own session, takes membership from its own compiler run, and that two
 * watches over the same sources never share that state (#1865, #1866). Their
 * project's compiler declares no commit, so no resident host may stand for it
 * and it runs again for each save. A third watch emits a project that installs
 * one: a resident host answers for it (#2601) and rewrites only the output of
 * the edited file.
 *
 * 1. Start two `ttsc --noEmit --watch` sessions on one plugin-free project whose
 *    source has a type error.
 * 2. Wait for startup reconciliation, then fix and reintroduce the error. Let both
 *    sessions settle after each save.
 * 3. Require each session's own build-info directory outside the project, no
 *    listing after the first build, and the error reported again as a cold
 *    `ttsc --noEmit` reports it. Close both and require both directories gone
 *    and nothing new in the project.
 * 4. Beside them, break and fix one file of an emitting watch. Require the last
 *    good output to outlive the error, the other output to keep its time, and
 *    no build info in the project. Put a folder in the place of an output, then
 *    take it away and edit the other file: the refused output must be there.
 *    Require one host for every save, which names the installed version, loads
 *    no Program again and is gone after close.
 * 5. Do the same for a project that the user names through a directory link, and
 *    on Windows for one on a mapped network drive (#2901, #3717). TypeScript
 *    opens no path that starts with a server name, so a share needs a drive
 *    letter.
 * 6. Under each name, check the project once more and run a file of it.
 *
 * @evidence contracts/testing.md#behavioral-verification Two real watches must each name a distinct existing private directory holding upstream build info outside the project, start no listing per cycle, report the reintroduced error identically to a cold check, and remove the directories on close; a shared, leaked or project-local state, a per-cycle listing or a changed diagnostic each fails an assertion. Each emitting watch must keep the backdated output of the unedited file and the last good output of the edited one, while its resident host answers every save from the Program it loaded at startup.
 * @evidence contracts/testing.md#independent-expectations The expected diagnostic is the cold one-shot compiler's own line for the same source, the expected version is the installed manifest's, and the expected project contents are the files the test wrote. The launcher idle receipt separates startup reconciliation from the two saves, neither of which may list the project again.
 * @evidence contracts/testing.md#distinguishing-cases Owns the plugin-free analysis lane with concurrent sessions, a failing, passing and failing-again sequence, and the plugin-free emit of a changed, broken, fixed and refused file, whose root is named directly, through a link and by a mapped drive, whose native real path names a server; case_compiler_mapped_drive_config owns a plugin on such a drive and test_plugin_corpus_check_watch_keeps_resident_checks_beside_a_transform_plugin owns the plugin lanes.
 * @evidence contracts/testing.md#execution-ownership The watch-compiler-incremental-state receipt calls this export; every WatchSession is joined before the final assertions.
 * @evidence contracts/e2e.md#necessary-boundary Incremental state, membership reporting and temporary-directory ownership cross the real launcher, the installed tsgo and the topology worker; a unit cannot show two processes keeping separate state. Only the built helper beside the installed package can show that both hold one compiler commit.
 * @evidence contracts/e2e.md#shared-execution Two sessions share one temporary project for the concurrency case and one cold control run; each emitting session runs at the same time over its own project. No plugin cache is involved.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Every temporary project belongs to this test, and so do the folder of the link and the mapped drive; each session's state directory is asserted removed after close.
 * @evidence contracts/e2e.md#preserved-coverage The idle boundary isolates the original per-save listing assertion. Both sessions, all diagnostics and private-state cleanup remain covered. The directly named project keeps all its assertions beside the two other names.
 */
export async function test_ttsc_watch_plugin_free_check_keeps_private_incremental_state(): Promise<void> {
  const results = await Promise.allSettled([
    checksKeepPrivateState(),
    emitsStayIncremental((root) => ({ path: root })),
    emitsStayIncremental(linkedName),
    process.platform === "win32" ? emitsStayIncremental(sharedName) : undefined,
  ]);
  throwAll(
    results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    ),
  );
}

function throwAll(failures: readonly unknown[]): void {
  if (failures.length === 1) throw failures[0];
  if (failures.length !== 0)
    throw new AggregateError(failures, "Several plugin-free watches failed");
}

async function checksKeepPrivateState(): Promise<void> {
  const failing = "export const value: number = 'text';\n";
  const root = commonJsProject(
    { "src/main.ts": failing, "src/other.ts": "export const other = 1;\n" },
    { compilerOptions: { noEmit: true } },
  );
  installUndeclaredCompiler(root);
  const source = path.join(root, "src", "main.ts");
  const before = listProject(root);
  const sessions = [0, 1].map(
    () =>
      new WatchSession(root, {
        args: ["--noEmit"],
        env: { TTSC_WATCH_DEBUG_INPUTS: "1" },
      }),
  );
  const directories: string[] = [];
  const startupOffsets: number[] = [];
  try {
    await Promise.all(sessions.map((session) => session.waitForBuilds(1)));
    // The build marker precedes asynchronous topology reconciliation. Keep
    // startup listings outside the interval where we measure save work.
    await Promise.all(sessions.map((session) => session.waitForIdle()));
    startupOffsets.push(
      ...sessions.map((session) => session.transcript().length),
    );
    fs.writeFileSync(source, "export const value: number = 1;\n");
    await Promise.all(sessions.map((session) => session.waitForBuilds(2)));
    await Promise.all(sessions.map((session) => session.waitForIdle()));
    for (const session of sessions) {
      const match = /\[ttsc:debug\] incremental check state (".*")/.exec(
        session.transcript(),
      );
      assert.ok(match, session.transcript());
      const directory = JSON.parse(match[1]!) as string;
      directories.push(directory);
      assert.ok(
        fs.existsSync(path.join(directory, "check.tsbuildinfo")),
        session.transcript(),
      );
      const relative = path.relative(
        fs.realpathSync.native(root),
        fs.realpathSync.native(directory),
      );
      assert.ok(
        path.isAbsolute(relative) ||
          relative === ".." ||
          relative.startsWith(`..${path.sep}`),
        `${directory} lies inside the project`,
      );
    }
    assert.notEqual(directories[0], directories[1]);
    fs.writeFileSync(source, failing);
    await Promise.all(sessions.map((session) => session.waitForBuilds(3)));
    await Promise.all(sessions.map((session) => session.waitForIdle()));
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
  }
  const cold = spawn(ttscBin, ["--noEmit", "--cwd", root], { cwd: root });
  assert.ifError(cold.error);
  const expected = `${cold.stdout}\n${cold.stderr}`
    .split(/\r?\n/)
    .find((line) => line.includes("TS2322"));
  assert.ok(expected, `${cold.stdout}\n${cold.stderr}`);
  for (const [index, session] of sessions.entries()) {
    const transcript = session.transcript();
    const lastCycle = transcript.slice(
      transcript.lastIndexOf("[ttsc] rebuilding at"),
    );
    assert.ok(lastCycle.includes(expected!.trim()), transcript);
    assert.doesNotMatch(
      transcript.slice(startupOffsets[index]!),
      /\[ttsc:debug\] compiler listing /,
      transcript,
    );
  }
  for (const directory of directories)
    assert.equal(fs.existsSync(directory), false, directory);
  assert.deepEqual(listProject(root), before);
}

/** What the user calls a project, and how the test takes the name back. */
interface ProjectName {
  path: string;
  release?: () => void;
  /** What the system itself says about watching the place, once a watch ended. */
  describe?: () => string;
}

/** Another name of a project, through a link outside of it. */
function linkedName(root: string): ProjectName {
  const link = path.join(TestProject.tmpdir("ttsc-watch-link-"), "project");
  fs.symlinkSync(root, link, "junction");
  return { path: link };
}

/** The name of a project on a mapped drive, where this host can map one. */
function sharedName(root: string): ProjectName | undefined {
  const drive = mapDrive(root);
  if (drive === undefined) {
    reportMissingCapability("watch-on-a-network-share");
    return undefined;
  }
  return { ...drive, describe: () => describeDriveWatch(drive.path, root) };
}

/**
 * What ends a watch of a mapped drive, and the system's own code for it. Node
 * answers `UNKNOWN` for each code it does not know, and .NET keeps the code
 * (samchon/ttsc#3717).
 *
 * Each step opens new watches as Node does, with the same filter and the same
 * buffer, and then does one thing that the launcher or a build does beside its
 * watches. One step leaves out what lies below, as the launcher's watch of a
 * parent folder does. One saves a source by its local name, as this case does,
 * and the launcher builds beside the new watches. The last step opens more
 * watches than one session of a share may hold requests.
 *
 * @param directory The project on the drive.
 * @param root The same project by its local name.
 */
function describeDriveWatch(directory: string, root: string): string {
  const script = `
    $root = $env:TTSC_WATCHED
    $other = New-Item -ItemType Directory (Join-Path $root 'watch-probe')
    function Open-Watch($path, $below = $true) {
      $watcher = New-Object IO.FileSystemWatcher $path
      $watcher.IncludeSubdirectories = $below
      $watcher.InternalBufferSize = 4096
      $watcher.NotifyFilter = 383
      $watcher
    }
    function Test-Step($name, $count, $act, $below = $true) {
      $watchers = @(foreach ($index in 1..$count) {
        $watcher = Open-Watch $root $below
        Register-ObjectEvent $watcher Error -SourceIdentifier "$name $index"
        $watcher.EnableRaisingEvents = $true
        $watcher
      }) | Where-Object { $_ -is [IO.FileSystemWatcher] }
      $begun = Get-Date
      Start-Sleep -Milliseconds 700
      if ($act) { & $act }
      Start-Sleep -Seconds 2
      $ended = @(Get-Event | ForEach-Object {
        $failure = $_.SourceEventArgs.GetException()
        $age = [int]($_.TimeGenerated - $begun).TotalMilliseconds
        "$age ms $($failure.GetType().Name) $($failure.NativeErrorCode)"
      })
      "$($name): $($ended.Count) of $count ended. $(($ended | Select-Object -First 5) -join ', ')"
      Get-Event | Remove-Event
      $watchers | ForEach-Object { $_.Dispose() }
    }
    Test-Step 'quiet' 1
    Test-Step 'without what lies below' 4 $null $false
    Test-Step 'a file written, read and removed' 4 {
      $file = Join-Path $other 'one.txt'
      Set-Content -LiteralPath $file 'one'
      $null = Get-Content -LiteralPath $file
      Remove-Item -LiteralPath $file
    }
    Test-Step 'a source saved by its local name, and the build after it' 4 {
      Add-Content -LiteralPath (Join-Path $env:TTSC_LOCAL 'src/main.ts') ''
      Start-Sleep -Seconds 6
    }
    Test-Step 'another watch of the folder closed' 4 {
      $watcher = Open-Watch $root
      $watcher.EnableRaisingEvents = $true
      Start-Sleep -Milliseconds 200
      $watcher.Dispose()
    }
    Test-Step 'a watch of a folder below closed' 4 {
      $watcher = Open-Watch $other.FullName
      $watcher.EnableRaisingEvents = $true
      Start-Sleep -Milliseconds 200
      $watcher.Dispose()
    }
    Test-Step 'many files written' 4 {
      foreach ($index in 1..400) {
        Set-Content -LiteralPath (Join-Path $other "many-$index.txt") $index
      }
    }
    Test-Step 'many watches' 130
    Remove-Item -LiteralPath $other.FullName -Recurse`;
  const { error, stderr, stdout } = E2eProcessTrace.spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      env: { ...process.env, TTSC_LOCAL: root, TTSC_WATCHED: directory },
      timeout: 120_000,
      windowsHide: true,
    },
  );
  return [stdout, stderr, error].filter(Boolean).join("\n");
}

/** @param name What the user calls the project at the given physical root. */
async function emitsStayIncremental(
  name: (root: string) => ProjectName | undefined,
): Promise<void> {
  const root = commonJsProject({
    "src/main.ts": "export const value: number = 1;\n",
    "src/other.ts": "export const other = 1;\n",
  });
  const installed = fs.realpathSync.native(
    path.join(workspaceRoot, "node_modules", "typescript"),
  );
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.symlinkSync(
    installed,
    path.join(root, "node_modules", "typescript"),
    "junction",
  );
  const { version } = JSON.parse(
    fs.readFileSync(path.join(installed, "package.json"), "utf8"),
  ) as { version: string };
  const named = name(root);
  if (named === undefined) return;
  const failures: unknown[] = [];
  try {
    await emitUnderName(root, named, version);
  } catch (error) {
    failures.push(error);
  }
  try {
    named.release?.();
  } catch (error) {
    failures.push(error);
  }
  throwAll(failures);
}

/**
 * @param root Physical root of the project.
 * @param name What the user calls it.
 * @param version Version of the compiler that the project installs.
 */
async function emitUnderName(
  root: string,
  { describe, path: named }: ProjectName,
  version: string,
): Promise<void> {
  const source = path.join(root, "src", "main.ts");
  const edited = path.join(root, "dist", "main.js");
  const untouched = path.join(root, "dist", "other.js");
  const session = new WatchSession(named, {
    env: { TTSC_WATCH_DEBUG_INPUTS: "1" },
    ownershipRoot: root,
  });
  const failures: unknown[] = [];
  let startup: CompilerReply[] = [];
  const emitted = (): string => {
    assert.ok(fs.existsSync(edited), session.transcript());
    return fs.readFileSync(edited, "utf8");
  };
  // A lost edit is told from a watch that decided against it by these records.
  const edit = (file: string, change: () => void): void => {
    change();
    session.recordEdit(file);
  };
  const save = async (text: string, builds: number): Promise<string> => {
    edit(source, () => fs.writeFileSync(source, text));
    await session.waitForBuilds(builds);
    await session.waitForIdle();
    return emitted();
  };
  try {
    await session.waitForBuilds(1);
    await session.waitForIdle();
    assert.match(emitted(), /exports\.value = 1;/);
    startup = compilerReplies(session.transcript());
    const old = new Date(Date.now() - 60_000);
    edit(untouched, () => fs.utimesSync(untouched, old, old));
    const kept = fs.statSync(untouched).mtimeMs;
    assert.match(
      await save("export const value: number = 2;\n", 2),
      /exports\.value = 2;/,
      session.transcript(),
    );
    assert.match(
      await save("export const value: number = 'text';\n", 3),
      /exports\.value = 2;/,
      session.transcript(),
    );
    assert.match(session.transcript(), /TS2322/);
    assert.match(
      await save("export const value: number = 3;\n", 4),
      /exports\.value = 3;/,
      session.transcript(),
    );
    assert.equal(fs.statSync(untouched).mtimeMs, kept, session.transcript());
    // No system writes a file over a folder. The build that follows owes the
    // refused output, although only another source changed.
    edit(edited, () => fs.unlinkSync(edited));
    edit(edited, () => fs.mkdirSync(edited));
    edit(source, () =>
      fs.writeFileSync(source, "export const value: number = 4;\n"),
    );
    await session.waitForBuilds(5);
    await session.waitForIdle();
    assert.match(session.transcript(), /TS5033/);
    edit(edited, () => fs.rmdirSync(edited));
    const other = path.join(root, "src", "other.ts");
    edit(other, () => fs.writeFileSync(other, "export const other = 2;\n"));
    await session.waitForBuilds(6);
    await session.waitForIdle();
    assert.match(emitted(), /exports\.value = 4;/);
    assert.match(fs.readFileSync(untouched, "utf8"), /exports\.other = 2;/);
  } catch (error) {
    failures.push(error);
  }
  // What the probe writes below can start builds that judge nothing.
  const transcript = session.transcript();
  let ended: string | undefined;
  // The launcher still watches, since that can be what ends the watches.
  if (describe !== undefined && transcript.includes("watch error on"))
    try {
      ended = describe();
    } catch (error) {
      ended = `The probe failed: ${String(error)}`;
    }
  try {
    await session.close();
    if (failures.length === 0)
      judgeSaves(root, named, version, startup, transcript);
  } catch (error) {
    failures.push(error);
  }
  if (ended !== undefined) {
    const cause = `The watches of a mapped drive ended:\n${ended}`;
    // The builds can stay right without the watches, whose end needs a cause.
    if (failures.length === 0) console.error(cause);
    else failures.push(new Error(cause));
  }
  throwAll(failures);
}

/**
 * Require that one host served every save, that nothing of it stays, and that
 * the project checks and runs under the same name.
 *
 * @param root Physical root of the project.
 * @param named What the user calls it.
 * @param version Version of the compiler that the project installs.
 * @param startup What the compiler answered before the first save.
 * @param transcript Everything the closed session printed.
 */
function judgeSaves(
  root: string,
  named: string,
  version: string,
  startup: readonly CompilerReply[],
  transcript: string,
): void {
  const source = path.join(root, "src", "main.ts");
  const loaded = startup.at(-1);
  assert.ok(loaded, transcript);
  const saves = compilerReplies(transcript).slice(startup.length);
  assert.ok(saves.length >= 5, transcript);
  for (const reply of [loaded, ...saves]) {
    assert.equal(reply.compiler, version, transcript);
    assert.equal(reply.declined, false, transcript);
  }
  for (const reply of saves) {
    assert.equal(reply.pid, loaded.pid, transcript);
    assert.equal(reply.programLoads, loaded.programLoads, transcript);
    assert.equal(reply.reused, true, transcript);
  }
  assert.equal(isProcessRunning(loaded.pid), false, transcript);
  assert.deepEqual(
    listProject(root).filter((file) => file.endsWith(".tsbuildinfo")),
    [],
  );
  fs.writeFileSync(
    source,
    "export const value: number = 5;\nthrow new Error(`ran ${value}`);\n",
  );
  const checked = spawn(ttscBin, ["--noEmit"], { cwd: named });
  assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
  const ran = spawn(ttsxBin, ["src/main.ts"], { cwd: named });
  assert.match(ran.stderr, /Error: ran 5/, `${ran.stdout}\n${ran.stderr}`);
}

/**
 * Install the workspace's compiler without the commit its manifest declares, so
 * no resident host stands for it. A project without any would find the
 * workspace's own from a temporary root inside the checkout.
 */
function installUndeclaredCompiler(root: string): void {
  const installed = fs.realpathSync.native(
    path.join(workspaceRoot, "node_modules", "typescript"),
  );
  const manifest = path.join(installed, "package.json");
  const { gitHead, ...undeclared } = JSON.parse(
    fs.readFileSync(manifest, "utf8"),
  ) as { gitHead?: string };
  assert.equal(typeof gitHead, "string");
  const modules = path.join(root, "node_modules");
  fs.cpSync(installed, path.join(modules, "typescript"), { recursive: true });
  fs.writeFileSync(
    path.join(modules, "typescript", "package.json"),
    JSON.stringify(undeclared),
  );
  const platform = `@typescript/typescript-${process.platform}-${process.arch}`;
  fs.mkdirSync(path.join(modules, "@typescript"));
  fs.symlinkSync(
    path.dirname(createRequire(manifest).resolve(`${platform}/package.json`)),
    path.join(modules, platform),
    "junction",
  );
}

/** One answer of the host that stands for the installed compiler. */
interface CompilerReply {
  compiler: string;
  declined: boolean;
  pid: number;
  programLoads: number;
  reused: boolean;
}

function compilerReplies(transcript: string): CompilerReply[] {
  return [
    ...transcript.matchAll(/\[ttsc:debug\] resident reply (\{.*\})/g),
  ].map((match) => JSON.parse(match[1]!) as CompilerReply);
}

/** Every path below the project, so a stray state file shows up. */
function listProject(root: string): string[] {
  return (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((entry) => !entry.split(path.sep).includes("node_modules"))
    .sort();
}
