import {
  assert,
  createFakeNativePreview,
  createProject,
  fs,
  path,
} from "../../../internal/ttsc/internal/toolchain";
import { WatchSession } from "../../../internal/ttsc/internal/watch";

/**
 * Verifies one startup build consumes a source added during the first listing.
 *
 * The first build reads every directory after the watchers register, so its
 * report brings the source the listing missed into the watch without a second
 * listing or a second build (samchon/ttsc#2016).
 *
 * 1. List only the original source while adding a second source to the project.
 * 2. Require one listing and one startup build that saw both sources, and no
 *    delayed duplicate.
 * 3. Edit the added source and require it to start the next build, which names it
 *    without invalidating membership.
 *
 * @evidence contracts/testing.md#behavioral-verification A real CLI and its topology worker consume a scripted compiler's membership. The launcher acknowledges one successful build with both sources after one listing, whose report starts no further build, and the added source's edit starts the next as a named change. The quiet interval gives an untracked debounce callback time to fire.
 * @evidence contracts/testing.md#independent-expectations The script creates the second source during the first listing, records each listing it runs and returns both paths thereafter. It must record one listing; the transcript must show exactly one startup build start and completion that saw both sources, then a cycle naming exactly the added source.
 * @evidence contracts/testing.md#distinguishing-cases Owns a source the first listing missed and startup batching: a second listing adds a recorded listing, a rebuild for the report adds a build, and an added source the watch never tracked reaches the next cycle as an invalidation or a reload instead of a named change. The resident check corpus separately exercises later source edits, membership changes and configuration reloads.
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
  else fs.writeFileSync(added, "export const added = true;\\n");
} else {
  console.log("compiler saw " + (fs.existsSync(added) ? "both sources" : "one source"));
  if (args.includes("--listFiles")) console.log(source + "\\n" + added);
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
    await session.waitForBuilds(1);
    await session.waitForIdle();
    await session.waitForSettled();
    const transcript = session.transcript();
    assert.equal(
      transcript.match(/\[ttsc\] rebuilding at/g)?.length,
      1,
      transcript,
    );
    assert.equal(
      transcript.match(/\[ttsc\] watch build complete/g)?.length,
      1,
      transcript,
    );
    assert.match(transcript, /compiler saw both sources/);
    // The startup refresh listed once; the build's report stood for the
    // re-resolution after registration.
    assert.equal(
      fs.readFileSync(path.join(root, "listings.log"), "utf8"),
      "listing;",
    );
    // The build's report brought the added source into the watch, so its edit
    // names it rather than invalidating membership.
    fs.appendFileSync(
      path.join(root, "src", "added.ts"),
      "export const more = true;\n",
    );
    await session.waitForBuilds(2);
    const cycles = [
      ...session.transcript().matchAll(/\[ttsc:debug\] cycle (\{.*\})/g),
    ].map((match) => JSON.parse(match[1]!) as unknown);
    assert.deepEqual(
      cycles.at(-1),
      { changed: [path.join(root, "src", "added.ts")] },
      session.transcript(),
    );
  } finally {
    await session.close();
  }
}
