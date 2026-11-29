import { TestProject } from "@ttsc/testing";

import { OwnedSynchronousProcess } from "../../../../../../../packages/ttsc/lib/internal/OwnedSynchronousProcess.js";
import {
  assert,
  buildSourcePlugin,
  child_process,
  fs,
  os,
  path,
} from "../../../../internal/ttsc/internal/source-build";

/**
 * Verifies a source build neither records nor needs the VCS state of a
 * repository that contains its private scratch.
 *
 * Go's default `-buildvcs=auto` runs `git status` when the main package, its
 * module and the working directory share a repository, stamps the revision and
 * dirty state into the binary, and fails the build when git refuses the
 * repository. The scratch lies inside the project's repository when the
 * project's installation holds it, which happens when no system temporary
 * directory qualifies, so the ambient and platform temporary directories are
 * made operation project roots here.
 *
 * 1. Build a plugin for a project that is a git repository and read the binary's
 *    build settings with `go version -m`: no `vcs` setting appears.
 * 2. Build it for a project whose `.git` directory is empty, which Go takes for a
 *    repository and git refuses with exit status 128: the build succeeds and
 *    prints the plugin's value.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs buildSourcePlugin with the real bundled Go toolchain inside each repository's installation and inspects or executes the binary; a build under `-buildvcs=auto` would print `vcs` settings for the first project and fail with `error obtaining VCS status` for the second.
 * @evidence contracts/testing.md#independent-expectations Go's documented `go version -m` build-setting lines, the value the fixture plugin prints, and the scratch layout below `node_modules/.cache/ttsc/temp` define the expectations.
 * @evidence contracts/testing.md#distinguishing-cases A readable repository whose state would be stamped, and an unreadable one that would fail the build. The placement of private scratch belongs to test_systemtempoutsideproject_ends_with_the_installation_temp.
 * @evidence contracts/testing.md#execution-ownership An E2E entry that owns two repositories, their plugin sources and private caches below one temporary root; every Go process is joined by the synchronous build or command before the next assertion.
 * @evidence contracts/e2e.md#necessary-boundary Only the real Go toolchain decides whether it consults git and what it stamps, so no unit can observe the flag's effect.
 * @evidence contracts/e2e.md#shared-execution Two cold builds of one stdlib-only plugin module and one `go version -m` read; each project needs its own repository state, and the second build's success is its own observation.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each project has a private plugin cache, so neither build can answer the other; they share only Go's object cache, which leaves package loading, where Go consults git, to each build. The harness removes the tracked root.
 * @evidence contracts/e2e.md#preserved-coverage A new case; no existing source-plugin case is moved or merged.
 */
export function test_buildsourceplugin_ignores_the_repository_around_its_scratch(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-buildvcs-"));
  const repository = path.resolve(import.meta.dirname, "../../../../../../..");
  const suffix = process.platform === "win32" ? ".exe" : "";
  const goBinary = path.join(
    repository,
    "packages",
    `ttsc-${process.platform}-${process.arch}`,
    "bin",
    "go",
    "bin",
    `go${suffix}`,
  );
  const platformTemp =
    process.platform === "win32"
      ? path.join(os.userInfo().homedir, "AppData", "Local", "Temp")
      : "/tmp";
  const project = (name: string): string => {
    const directory = path.join(root, name);
    const plugin = path.join(directory, "plugin");
    fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
    fs.mkdirSync(plugin);
    fs.writeFileSync(path.join(directory, "package.json"), "{}\n");
    fs.writeFileSync(
      path.join(plugin, "go.mod"),
      "module example.com/vcs\n\ngo 1.24\n",
    );
    fs.writeFileSync(
      path.join(plugin, "main.go"),
      'package main\n\nimport "os"\n\nfunc main() { os.Stdout.WriteString("vcs-free") }\n',
    );
    return directory;
  };
  const build = (directory: string): string =>
    OwnedSynchronousProcess.withProjectRoots([os.tmpdir(), platformTemp], () =>
      buildSourcePlugin({
        source: path.join(directory, "plugin"),
        baseDir: directory,
        cacheDir: path.join(directory, "cache"),
        pluginName: "vcs",
        quiet: true,
        // Only the Go object cache is shared, so the second build reruns
        // package loading, where Go consults the repository.
        env: { ...process.env, TTSC_GO_CACHE_DIR: path.join(root, "go-build") },
        ttscVersion: "1.0.0",
        tsgoVersion: "7.0.0-dev",
      }),
    );

  const readable = project("readable");
  child_process.execFileSync("git", ["init", "-q"], { cwd: readable });
  const stamped = build(readable);
  assert.equal(
    child_process.execFileSync(stamped, { encoding: "utf8" }),
    "vcs-free",
  );
  const settings = child_process.execFileSync(
    goBinary,
    ["version", "-m", stamped],
    { encoding: "utf8" },
  );
  assert.match(settings, /\bbuild\s+-trimpath=true\b/);
  assert.doesNotMatch(settings, /\bbuild\s+vcs/);

  const refused = project("refused");
  // Go recognizes a repository by a `.git` directory, and git cannot read an
  // empty one.
  fs.mkdirSync(path.join(refused, ".git"));
  const built = build(refused);
  assert.equal(
    child_process.execFileSync(built, { encoding: "utf8" }),
    "vcs-free",
  );
}
