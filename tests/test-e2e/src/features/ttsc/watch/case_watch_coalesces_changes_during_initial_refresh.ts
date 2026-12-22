import {
  assert,
  createFakeNativePreview,
  createProject,
  fs,
  path,
} from "../../../internal/ttsc/internal/toolchain";
import { WatchSession } from "../../../internal/ttsc/internal/watch";

/**
 * Verifies a watch starts without listing its root project, and consumes a
 * source its first build missed with one listing and one more build.
 *
 * The first build reads every directory and reports its Program, so it answers
 * the root project's first membership as tsc's watch reads it from its first
 * Program; a startup listing cost one more whole compiler run
 * (samchon/ttsc#2016). A source created after that build read its directory is
 * in no report, so the directories the report registers are inspected for it.
 *
 * 1. Start a watch whose compiler creates a second source after reading the first.
 * 2. Require no listing before the first build, which saw one source, then one
 *    listing and one more build that saw both, and no delayed duplicate.
 * 3. Edit the added source and require it to start the next build, which names it
 *    without invalidating membership.
 *
 * @evidence contracts/testing.md#behavioral-verification A real CLI and its topology worker consume a scripted compiler's membership. The launcher starts its first build without a listing, lists once after that build's report, rebuilds once with both sources, and the added source's edit starts the next as a named change. The quiet interval gives an untracked debounce callback time to fire.
 * @evidence contracts/testing.md#independent-expectations The script creates the second source after its first build reads, records each listing it runs and reports only the sources that existed when it read. It must record one listing, after the first build; the transcript must show exactly two builds before the edit, the first seeing one source and the second both, then a cycle naming exactly the added source.
 * @evidence contracts/testing.md#distinguishing-cases Owns startup without a listing and a source the first build missed: a startup listing logs a listing before the first build completes, a report that strands the source leaves no second build, a listing per registration records more listings, and an added source the watch never tracked reaches the next cycle as an invalidation or a reload instead of a named change. The resident check corpus separately exercises later source edits, membership changes and configuration reloads.
 * @evidence contracts/testing.md#execution-ownership The Linux arm64 watch-startup-coalescing receipt runs this case against the built launcher and the executable scripted compiler. WatchSession joins the launcher on exit.
 * @evidence contracts/e2e.md#necessary-boundary The launcher's startup refresh, first build and the worker's application of that build's report cross the worker IPC boundary in order; direct topology calls do not exercise that ordering.
 * @evidence contracts/e2e.md#shared-execution One watch and project use the script launcher fixture's shared native executable preparation. The script controls membership timing without building plugin artifacts.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The compiler stub and sources belong to the temporary project. WatchSession joins the launcher before the tracked project is released.
 * @evidence contracts/e2e.md#preserved-coverage This checks startup ordering and cycle counts while the existing compiler-stub and resident watch cases retain their own assertions.
 */
export async function case_watch_coalesces_changes_during_initial_refresh(): Promise<void> {
  const root = createProject({
    "tsconfig.json": JSON.stringify({
      compilerOptions: { noEmit: true },
      include: ["src"],
    }),
    "src/main.ts": "export const main = true;\n",
  });
  createFakeNativePreview(
    root,
    `
const args = process.argv.slice(2);
const source = path.join(process.cwd(), "src", "main.ts");
const added = path.join(process.cwd(), "src", "added.ts");
if (args.includes("--listFilesOnly")) {
  fs.appendFileSync(path.join(process.cwd(), "listings.log"), "listing;");
  console.log(source);
  if (fs.existsSync(added)) console.log(added);
} else {
  const saw = fs.existsSync(added);
  console.log("compiler saw " + (saw ? "both sources" : "one source"));
  if (args.includes("--listFiles"))
    console.log(saw ? source + "\\n" + added : source);
  if (!saw) fs.writeFileSync(added, "export const added = true;\\n");
}
`,
  );
  const binary = path.join(
    root,
    "node_modules",
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
    "lib",
    process.platform === "win32" ? "tsc.exe" : "tsc",
  );
  const session = new WatchSession(root, {
    args: ["--binary", binary, "--preserveWatchOutput"],
    env: { TTSC_WATCH_DEBUG_INPUTS: "1" },
  });
  try {
    await session.waitForBuilds(2);
    await session.waitForIdle();
    await session.waitForQuiet(2_000);
    const transcript = session.transcript();
    assert.equal(
      transcript.match(/\[ttsc\] rebuilding at/g)?.length,
      2,
      transcript,
    );
    assert.equal(
      transcript.match(/\[ttsc\] watch build complete/g)?.length,
      2,
      transcript,
    );
    assert.deepEqual(
      [...transcript.matchAll(/compiler saw (one source|both sources)/g)].map(
        (match) => match[1],
      ),
      ["one source", "both sources"],
      transcript,
    );
    // No listing ran before the first build's compile; the inspection after
    // its report found the source it missed and listed once, before the build
    // that saw both.
    const listing = transcript.indexOf("[ttsc:debug] compiler listing");
    assert.ok(
      listing > transcript.indexOf("compiler saw one source") &&
        listing < transcript.indexOf("compiler saw both sources"),
      transcript,
    );
    assert.equal(
      fs.readFileSync(path.join(root, "listings.log"), "utf8"),
      "listing;",
    );
    // The listing brought the added source into the watch, so its edit names
    // it rather than invalidating membership.
    fs.appendFileSync(
      path.join(root, "src", "added.ts"),
      "export const more = true;\n",
    );
    await session.waitForBuilds(3);
    const cycles = [
      ...session.transcript().matchAll(/\[ttsc:debug\] cycle (\{.*\})/g),
    ].map((match) => JSON.parse(match[1]!) as unknown);
    assert.deepEqual(
      cycles.at(-1),
      {
        changed: [fs.realpathSync(path.join(root, "src", "added.ts"))],
        complete: true,
      },
      session.transcript(),
    );
  } finally {
    await session.close();
  }
}
