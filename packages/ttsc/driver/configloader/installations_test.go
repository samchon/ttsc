package configloader

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// writeFile writes a file with the folders above it.
func writeFile(t *testing.T, path, text string) {
  t.Helper()
  if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
    t.Fatal(err)
  }
}

// realTempDir returns a temporary folder without links, since the search for a
// compiler answers with real folders.
func realTempDir(t *testing.T) string {
  t.Helper()
  folder, err := pathidentity.Physical(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  return folder
}

// shedTools clears the variables that name a compiler or a launcher. A test run
// below ttsx inherits both, and then no search would run.
func shedTools(t *testing.T) {
  t.Helper()
  t.Setenv("TTSC_TSGO_BINARY", "")
  t.Setenv("TTSC_TTSX_BINARY", "")
}

// requireNoInstallAbove skips a case that needs a package to be absent when an
// installation above the temporary folder has it. The search climbs that far by
// design.
func requireNoInstallAbove(t *testing.T, root, name string) {
  t.Helper()
  if found := Manifest(filepath.Join(filepath.Dir(root), "anchor"), name); found != "" {
    t.Skipf("%s is installed above the fixture at %s", name, found)
  }
}

// installTypeScript writes the TypeScript package below root and returns the
// path of its executable, which it leaves out.
func installTypeScript(t *testing.T, root string) string {
  t.Helper()
  platform, arch := platformPair(runtime.GOOS, runtime.GOARCH)
  modules := filepath.Join(root, "node_modules")
  writeFile(t, filepath.Join(modules, "typescript", "package.json"), `{"name":"typescript"}`)
  installed := filepath.Join(modules, "@typescript", "typescript-"+platform+"-"+arch)
  writeFile(t, filepath.Join(installed, "package.json"), `{"name":"platform"}`)
  name := "tsc"
  if runtime.GOOS == "windows" {
    name = "tsc.exe"
  }
  return filepath.Join(installed, "lib", name)
}

// installCompiler is installTypeScript with the executable.
func installCompiler(t *testing.T, root string) string {
  t.Helper()
  binary := installTypeScript(t, root)
  writeFile(t, binary, "")
  return binary
}

// linkFolder makes link name the folder target: by a junction on Windows, where
// a symbolic link needs a privilege.
func linkFolder(t *testing.T, target, link string) {
  t.Helper()
  if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
    t.Fatal(err)
  }
  create := os.Symlink
  if runtime.GOOS == "windows" {
    create = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  if err := create(target, link); err != nil {
    t.Fatal(err)
  }
}
