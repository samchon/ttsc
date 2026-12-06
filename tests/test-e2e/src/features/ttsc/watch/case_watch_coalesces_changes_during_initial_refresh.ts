import {
  assert,
  createFakeNativePreview,
  createProject,
  path,
} from "../../../internal/ttsc/internal/toolchain";
import { WatchSession } from "../../../internal/ttsc/internal/watch";

/**
 * Verifies one startup build consumes an addition found during registration.
 *
 * 1. List only the original source while adding a second source to the project.
 * 2. Let the worker reconcile membership and deliver the change before its initial
 *    refresh reply.
 * 3. Require one startup build with both sources and no delayed duplicate.
 *
 * @evidence contracts/testing.md#behavioral-verification A real CLI and its topology worker consume a scripted compiler's membership. The launcher reports the added source before its watching banner, then acknowledges one successful build with both sources. The quiet interval gives an untracked debounce callback time to fire.
 * @evidence contracts/testing.md#independent-expectations The script creates the second source during the first listing and returns both paths thereafter. The transcript must show that addition before the first build and exactly one build start and completion.
 * @evidence contracts/testing.md#distinguishing-cases Owns pre-reply membership delivery and startup batching. The resident check corpus separately exercises later source edits, membership changes and configuration reloads.
 * @evidence contracts/testing.md#execution-ownership The Linux arm64 watch-startup-coalescing receipt runs this case against the built launcher and the executable scripted compiler. WatchSession joins the launcher on exit.
 * @evidence contracts/e2e.md#necessary-boundary A real worker message preceding its refresh reply exercises the launcher's timer and IPC handoff; direct topology calls do not exercise that ordering.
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
    // The worker's debug stdout can arrive later than its callback message.
    // Match the change as received and printed by the launcher itself.
    const watching = transcript.indexOf("[ttsc] watching ");
    assert.ok(watching >= 0, transcript);
    assert.match(
      transcript.slice(0, watching),
      /\[ttsc:debug\] change compiler invalidate [^\n]*added\.ts/,
    );
    assert.match(transcript, /\[ttsc:debug\] cycle \{"invalidate":true/);
    assert.match(transcript, /compiler saw both sources/);
  } finally {
    await session.close();
  }
}
