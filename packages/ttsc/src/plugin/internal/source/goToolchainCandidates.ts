import path from "node:path";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";

/**
 * Every file Go looks at, in order, when it searches `PATH` for the toolchain
 * version a `GOTOOLCHAIN` choice names, such as `go1.27.0`.
 *
 * This follows Go's own `exec.LookPath`, which differs from the search of a
 * process launch: only double quotes group an entry, an empty Windows entry is
 * skipped, and an extension of `PATHEXT` may lack its dot.
 *
 * @param cwd Absolute directory the Go command runs in.
 * @param env Environment the Go command receives.
 * @param version Name of the toolchain.
 * @param platform System whose search rules apply.
 * @evidence contracts/common.md#principled-implementation The order and the names are those of Go's lookup, so the first file that appears among them decides which toolchain answers.
 * @evidence contracts/common.md#clear-and-simple-design Naming the candidates is separate from observing them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No candidate is dropped because it is absent now; its appearance changes the answer.
 * @evidence contracts/common.md#meaningful-documentation The prose states where Go's search differs from a process launch.
 * @evidence contracts/portability.md#os-neutral-implementation Each system's entries, extensions and current-directory rule apply only to that system.
 * @evidence contracts/performance.md#efficient-algorithms One pass over PATH and PATHEXT text and one name per entry and extension; no file is read.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the observations of one reading.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the returned list survives.
 */
export function goToolchainCandidates(
  cwd: string,
  env: NodeJS.ProcessEnv,
  version: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const read = (name: string) => SidecarEnvironment.read(env, name, platform);
  const search = read("PATH") ?? "";
  if (platform !== "win32")
    return search
      .split(":")
      .map((directory) => path.posix.resolve(cwd, directory, version));
  const directories = windowsSearchDirectories(search);
  if (read("NoDefaultCurrentDirectoryInExePath") === undefined)
    directories.unshift(cwd);
  const extensions = (read("PATHEXT") || ".com;.exe;.bat;.cmd")
    .toLowerCase()
    .split(";")
    .filter(Boolean)
    .map((extension) =>
      extension.startsWith(".") ? extension : `.${extension}`,
    );
  return directories.flatMap((directory) => {
    const candidate = path.win32.resolve(cwd, directory, version);
    return [candidate, ...extensions.map((extension) => candidate + extension)];
  });
}

/** Go's Windows filepath.SplitList honors and removes double quotes. */
function windowsSearchDirectories(search: string): string[] {
  const directories: string[] = [];
  let directory = "";
  let quoted = false;
  for (const character of search) {
    if (character === '"') quoted = !quoted;
    else if (character === ";" && !quoted) {
      if (directory !== "") directories.push(directory);
      directory = "";
    } else directory += character;
  }
  if (directory !== "") directories.push(directory);
  return directories;
}
