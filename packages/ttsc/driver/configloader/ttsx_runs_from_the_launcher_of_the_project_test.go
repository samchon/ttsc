package configloader

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestTtsxRunsFromTheLauncherOfTheProject verifies which launcher runs a typed
// config and the command line that starts it.
//
// A bare `ttsx` works only where a global installation put it on PATH. A project
// has the launcher in its own `ttsc` package, and a host that ttsc started keeps
// the launcher that started it.
//
//  1. Install the package, leave out its launcher or name one by the environment.
//  2. Compare the whole command line, with Node before a script.
//  3. Name one launcher for each extension, and compare its first argument.
//
// @evidence contracts/testing.md#behavioral-verification The command is built over installed packages on the disk, and its whole argument list is compared.
// @evidence contracts/testing.md#independent-expectations Each row writes the launcher that it expects, and Node has an authored name.
// @evidence contracts/testing.md#distinguishing-cases Two named launchers compete with an installed one. A package without its launcher differs from no package. Each script extension stands beside a plain executable and `.cmd`.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. The commands are compared and never started.
func TestTtsxRunsFromTheLauncherOfTheProject(t *testing.T) {
  node := filepath.Join("bin", "node-of-the-host.exe")
  launcherIn := func(root string) string {
    return filepath.Join(root, "node_modules", "ttsc", "lib", "launcher", "ttsx.js")
  }
  install := func(t *testing.T, root string) string {
    writeFile(t, filepath.Join(root, "node_modules", "ttsc", "package.json"), `{"name":"ttsc"}`)
    writeFile(t, launcherIn(root), "")
    return launcherIn(root)
  }
  for _, row := range []struct {
    name    string
    install func(t *testing.T, root string) string
    script  bool
  }{
    {"installed", install, true},
    {"no package", func(t *testing.T, root string) string {
      requireNoInstallAbove(t, root, "ttsc")
      return "ttsx"
    }, false},
    {"a package without a launcher", func(t *testing.T, root string) string {
      writeFile(t, filepath.Join(root, "node_modules", "ttsc", "package.json"), `{"name":"ttsc"}`)
      return "ttsx"
    }, false},
    {"a named script", func(t *testing.T, root string) string {
      install(t, root)
      named := filepath.Join(root, "named", "ttsx.js")
      t.Setenv("TTSC_TTSX_BINARY", named)
      return named
    }, true},
    {"a named executable", func(t *testing.T, root string) string {
      install(t, root)
      named := filepath.Join(root, "named", "ttsx")
      t.Setenv("TTSC_TTSX_BINARY", named)
      return named
    }, false},
  } {
    t.Run(row.name, func(t *testing.T) {
      shedTools(t)
      t.Setenv("TTSC_NODE_BINARY", node)
      root := realTempDir(t)
      want := []string{row.install(t, root), "--no-plugins", "loader.mts"}
      if row.script {
        want = append([]string{node}, want...)
      }
      command := Command(t.Context(), Anchors(filepath.Join(root, "lint.config.ts"), root), "--no-plugins", "loader.mts")
      if !slices.Equal(command.Args, want) {
        t.Errorf("the command is %q, want %q", command.Args, want)
      }
    })
  }

  t.Setenv("TTSC_NODE_BINARY", node)
  for launcher, script := range map[string]bool{
    "ttsx.js": true, "ttsx.cjs": true, "ttsx.mjs": true, "ttsx.ts": true, "ttsx.cts": true, "ttsx.MTS": true,
    "ttsx": false, "ttsx.cmd": false,
  } {
    t.Setenv("TTSC_TTSX_BINARY", launcher)
    want := launcher
    if script {
      want = node
    }
    if got := Command(t.Context(), nil).Args[0]; got != want {
      t.Errorf("%s: the program is %q, want %q", launcher, got, want)
    }
  }
}

// TestManifestsAreFoundAsNodeFindsThem verifies the search that finds the
// launcher and the compiler of a project.
//
// Node takes the importing file as an absolute path and searches no
// `node_modules` inside another. A relative path that is not completed would end
// after one step, or give an answer that a program in another folder reads
// wrongly.
//
//  1. Install two packages, and one more of the same name where Node never looks.
//  2. Search from a package, from two relative names and with a blank argument.
//
// @evidence contracts/testing.md#behavioral-verification The search runs over folders on the disk with a working directory below them.
// @evidence contracts/testing.md#independent-expectations Module._nodeModulePaths of Node defines the folders, and the expected path is written by the test.
// @evidence contracts/testing.md#distinguishing-cases The decoy wins if the inner folder is searched. An absent package, a blank file and a blank name give no answer beside three files that find the same one.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. The working directory is restored by the testing package.
func TestManifestsAreFoundAsNodeFindsThem(t *testing.T) {
  root := realTempDir(t)
  modules := filepath.Join(root, "node_modules")
  host, want := filepath.Join(modules, "host", "package.json"), filepath.Join(modules, "@scope", "sibling", "package.json")
  writeFile(t, host, `{"name":"host"}`)
  writeFile(t, want, `{"name":"@scope/sibling"}`)
  writeFile(t, filepath.Join(modules, "node_modules", "@scope", "sibling", "package.json"), `{"name":"decoy"}`)
  nested := filepath.Join(root, "project", "nested")
  writeFile(t, filepath.Join(nested, "lint.config.ts"), "")
  t.Chdir(nested)

  const absent = "@ttsc/fixture-package-that-is-never-installed"
  for _, row := range []struct{ anchor, name, want string }{
    {host, "@scope/sibling", want},
    {"lint.config.ts", "@scope/sibling", want},
    {filepath.Join("..", "..", "lint.config.ts"), "@scope/sibling", want},
    {host, absent, ""},
    {"lint.config.ts", absent, ""},
    {"   ", "@scope/sibling", ""},
    {host, "", ""},
  } {
    if got := Manifest(row.anchor, row.name); got != row.want {
      t.Errorf("%q from %q: %q, want %q", row.name, row.anchor, got, row.want)
    }
  }
}
