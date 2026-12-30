package configloader

import (
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// TestAnchorsNameTheConfigThenTheProject verifies where the search for the tools
// of a config begins.
//
// The order is the whole policy. A blank path that stayed in the list would begin
// a search in the working directory of the host.
//
//  1. Give both paths, one of them and none.
//  2. Compare the whole list.
//
// @evidence contracts/testing.md#behavioral-verification The list that both searches receive is compared as a whole.
// @evidence contracts/testing.md#independent-expectations Each list is written out, with the manifest of the project joined by hand.
// @evidence contracts/testing.md#distinguishing-cases Both paths, a blank config, a blank project and two empty paths differ in what is left.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over strings.
func TestAnchorsNameTheConfigThenTheProject(t *testing.T) {
  root := filepath.Join("project", "root")
  config, manifest := filepath.Join(root, "app", "lint.config.ts"), filepath.Join(root, "package.json")
  for _, row := range []struct {
    config, root string
    want         []string
  }{
    {config, root, []string{config, manifest}},
    {"   ", root, []string{manifest}},
    {config, "   ", []string{config}},
    {"", "", nil},
  } {
    if got := Anchors(row.config, row.root); !slices.Equal(got, row.want) {
      t.Errorf("%q in %q: %q, want %q", row.config, row.root, got, row.want)
    }
  }
}

// TestTheCompilerComesFromTheConfigThenTheProject verifies which compiler runs a
// typed config.
//
// The imports of a config were written against the installation that it sees. The
// project answers for a config outside its tree. An incomplete installation
// answers nothing, because a made-up path would replace the report of the missing
// package by a failed start.
//
//  1. Lay out one installation for each row, without the variables that name a tool.
//  2. Search from the config and the project.
//  3. Compare with the executable that the layout holds, or with none.
//
// @evidence contracts/testing.md#behavioral-verification The search runs over installed packages on the disk and returns the path of an executable.
// @evidence contracts/testing.md#independent-expectations Each row writes the executable that it expects. npm and pnpm define the two layouts, and Node skips a byte order mark in a manifest.
// @evidence contracts/testing.md#distinguishing-cases The nested and the named compiler each compete with a usable one of the project. A manifest with a mark, two unreadable manifests, two kinds of links and three incomplete installations differ from a usable one in one part each.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders with empty executables. No compiler runs.
func TestTheCompilerComesFromTheConfigThenTheProject(t *testing.T) {
  const inside = "project/lint.config.ts"
  for _, row := range []struct {
    name, config string
    // install returns the executable that the search has to find.
    install func(t *testing.T, base, project string) string
  }{
    {"beside the config", inside, func(t *testing.T, base, project string) string {
      return installCompiler(t, project)
    }},
    {"in the project of a config outside it", "shared/lint.config.ts", func(t *testing.T, base, project string) string {
      requireNoInstallAbove(t, base, "typescript")
      return installCompiler(t, project)
    }},
    {"beside the config before the project", "project/packages/app/lint.config.ts", func(t *testing.T, base, project string) string {
      installCompiler(t, project)
      return installCompiler(t, filepath.Join(project, "packages", "app"))
    }},
    {"behind a byte order mark", inside, func(t *testing.T, base, project string) string {
      requireNoInstallAbove(t, base, "typescript")
      binary := installCompiler(t, project)
      writeFile(t, filepath.Join(project, "node_modules", "typescript", "package.json"), "\uFEFF"+`{"name":"typescript"}`)
      return binary
    }},
    {"beside the real folder of a linked package", inside, func(t *testing.T, base, project string) string {
      store := filepath.Join(base, ".store", "typescript@7")
      binary := installCompiler(t, store)
      linkFolder(t, filepath.Join(store, "node_modules", "typescript"), filepath.Join(project, "node_modules", "typescript"))
      return binary
    }},
    {"behind a relative link", inside, func(t *testing.T, base, project string) string {
      store := filepath.Join(base, ".store", "typescript@7")
      binary := installCompiler(t, store)
      link := filepath.Join(project, "node_modules", "typescript")
      if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
        t.Fatal(err)
      }
      // A junction holds no relative target, so this row needs the privilege
      // for a symbolic link on Windows.
      if err := os.Symlink(filepath.Join("..", "..", ".store", "typescript@7", "node_modules", "typescript"), link); err != nil {
        t.Fatal(err)
      }
      return binary
    }},
    {"named by the environment", inside, func(t *testing.T, base, project string) string {
      installCompiler(t, project)
      named := filepath.Join(base, "named", "tsc")
      t.Setenv("TTSC_TSGO_BINARY", named)
      return named
    }},
    {"below a project manifest that does not parse", inside, func(t *testing.T, base, project string) string {
      installCompiler(t, project)
      writeFile(t, filepath.Join(project, "package.json"), `{`)
      return ""
    }},
    {"behind a package manifest that does not parse", inside, func(t *testing.T, base, project string) string {
      installCompiler(t, project)
      writeFile(t, filepath.Join(project, "node_modules", "typescript", "package.json"), `{`)
      return ""
    }},
    {"without TypeScript", inside, func(t *testing.T, base, project string) string {
      requireNoInstallAbove(t, base, "typescript")
      return ""
    }},
    {"without the platform package", inside, func(t *testing.T, base, project string) string {
      platform := filepath.Dir(filepath.Dir(installTypeScript(t, project)))
      requireNoInstallAbove(t, base, "@typescript/"+filepath.Base(platform))
      if err := os.RemoveAll(platform); err != nil {
        t.Fatal(err)
      }
      return ""
    }},
    {"without the executable", inside, func(t *testing.T, base, project string) string {
      installTypeScript(t, project)
      return ""
    }},
  } {
    t.Run(row.name, func(t *testing.T) {
      shedTools(t)
      base := realTempDir(t)
      project := filepath.Join(base, "project")
      want := row.install(t, base, project)
      if got := Compiler(Anchors(filepath.Join(base, filepath.FromSlash(row.config)), project)); got != want {
        t.Errorf("the compiler is %q, want %q", got, want)
      }
    })
  }
}

// TestTheCompilerOfAnAliasComesFirst verifies the choice when a project installs
// the native compiler under another name.
//
// A project can keep `typescript` at version 6 for its tools and declare version
// 7 as an npm alias. The platform package beside the old one belongs to another
// installation and must not be taken for its compiler.
//
//  1. Install an alias with a platform package of its own beside an ordinary
//     package with another one.
//  2. Change the version of the ordinary package, the second alias and the name
//     in the alias, one at a time.
//  3. Compare with the executable of the alias, or with none.
//
// @evidence contracts/testing.md#behavioral-verification The search runs over the declared and installed packages of a project on the disk.
// @evidence contracts/testing.md#independent-expectations The alias has its executable at a path of its own, and each row states whether the alias answers.
// @evidence contracts/testing.md#distinguishing-cases An old and a native ordinary package, a second alias of the same folder and of another one, a wrong package name and a missing alias differ in one manifest or link each.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders with empty executables. No compiler runs.
func TestTheCompilerOfAnAliasComesFirst(t *testing.T) {
  const (
    old      = `{"name":"@typescript/typescript6","version":"6.0.2"}`
    native   = `{"name":"typescript","version":"7.0.2"}`
    declared = `{"devDependencies":{"@compiler/current":"npm:typescript@7"}}`
    twice    = `{"dependencies":{"another-compiler":"npm:typescript@7"},"devDependencies":{"@compiler/current":"npm:typescript@7"}}`
  )
  for _, row := range []struct {
    name, project, ordinary, alias string
    // another prepares the folder of a second alias.
    another func(t *testing.T, alias, folder string)
    found   bool
  }{
    {name: "beside an old package", project: declared, ordinary: old, alias: native, found: true},
    {name: "beside a native package", project: declared, ordinary: native, alias: native, found: true},
    {name: "with a second name of its folder", project: twice, ordinary: old, alias: native, found: true, another: linkFolderOf},
    {name: "with another folder", project: twice, ordinary: old, alias: native, another: func(t *testing.T, alias, folder string) {
      writeFile(t, filepath.Join(folder, "package.json"), native)
    }},
    {name: "with a package of another name", project: declared, ordinary: old, alias: `{"name":"another-package","version":"7.0.2"}`},
    {name: "without its package", project: declared, ordinary: old},
  } {
    t.Run(row.name, func(t *testing.T) {
      shedTools(t)
      root := realTempDir(t)
      modules := filepath.Join(root, "node_modules")
      ordinary := installCompiler(t, root)
      writeFile(t, filepath.Join(modules, "typescript", "package.json"), row.ordinary)
      writeFile(t, filepath.Join(root, "package.json"), row.project)
      alias := filepath.Join(modules, "@compiler", "current")
      platform := filepath.Join(alias, "node_modules", "@typescript", filepath.Base(filepath.Dir(filepath.Dir(ordinary))))
      binary := filepath.Join(platform, "lib", filepath.Base(ordinary))
      writeFile(t, filepath.Join(platform, "package.json"), `{"name":"platform"}`)
      writeFile(t, binary, "")
      if row.alias != "" {
        writeFile(t, filepath.Join(alias, "package.json"), row.alias)
      }
      if row.another != nil {
        row.another(t, alias, filepath.Join(modules, "another-compiler"))
      }
      want := ""
      if row.found {
        want = binary
      }
      if got := Compiler(Anchors(filepath.Join(root, "lint.config.ts"), root)); got != want {
        t.Errorf("the compiler is %q, want %q", got, want)
      }
    })
  }
}

func linkFolderOf(t *testing.T, alias, folder string) {
  t.Helper()
  linkFolder(t, alias, folder)
}

// TestThePlatformPackageHasNodesNames verifies the name under which npm publishes
// the compiler of a system.
//
// Go says `windows` and `amd64` where Node says `win32` and `x64`. A missed name
// finds no compiler, while every fixture that is built by the same function agrees
// with itself.
//
//  1. Map each pair for which packages are published, and pairs that no list names.
//  2. Install the platform package with the executable of the wrong system, then
//     with the right one.
//
// @evidence contracts/testing.md#behavioral-verification The mapped names lead to an installed package, in which only the right executable is found.
// @evidence contracts/testing.md#independent-expectations The table is written from the values of `process.platform` and `process.arch` and the packages in packages/ttsc/build/platform-package.cjs.
// @evidence contracts/testing.md#distinguishing-cases Each renamed system and processor stands beside pairs that keep their names, and `tsc` beside `tsc.exe`.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders. The pairs are values, so every system runs the table.
func TestThePlatformPackageHasNodesNames(t *testing.T) {
  root := t.TempDir()
  for _, row := range []struct{ goos, goarch, platform, arch string }{
    {"windows", "amd64", "win32", "x64"},
    {"windows", "arm64", "win32", "arm64"},
    {"darwin", "amd64", "darwin", "x64"},
    {"darwin", "arm64", "darwin", "arm64"},
    {"linux", "amd64", "linux", "x64"},
    {"linux", "arm64", "linux", "arm64"},
    {"linux", "arm", "linux", "arm"},
    {"linux", "386", "linux", "ia32"},
    {"linux", "ppc64le", "linux", "ppc64"},
    {"solaris", "amd64", "sunos", "x64"},
    {"freebsd", "s390x", "freebsd", "s390x"},
  } {
    platform, arch := platformPair(row.goos, row.goarch)
    if platform != row.platform || arch != row.arch {
      t.Errorf("%s/%s: %s-%s, want %s-%s", row.goos, row.goarch, platform, arch, row.platform, row.arch)
    }
    name, other := "tsc", "tsc.exe"
    if row.goos == "windows" {
      name, other = other, name
    }
    folder := filepath.Join(root, row.goos+"-"+row.goarch, "typescript")
    installed := filepath.Join(folder, "node_modules", "@typescript", "typescript-"+row.platform+"-"+row.arch)
    writeFile(t, filepath.Join(installed, "package.json"), "{}")
    writeFile(t, filepath.Join(installed, "lib", other), "")
    if found := platformCompiler(folder, platform, arch); found != "" {
      t.Errorf("%s/%s took %q for its compiler", row.goos, row.goarch, found)
    }
    want := filepath.Join(installed, "lib", name)
    writeFile(t, want, "")
    if found := platformCompiler(folder, platform, arch); found != want {
      t.Errorf("%s/%s: the compiler is %q, want %q", row.goos, row.goarch, found, want)
    }
  }
}
