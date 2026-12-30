package configloader

import (
  "errors"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestLoadersSeeThePackagesOfTheirConfig verifies what a loader outside the
// project gets of the config's packages.
//
// The loader runs in a private folder. Without the link the compiler cannot
// resolve an import of the config, and without NODE_PATH Node cannot.
//
//  1. Ask for the environment with a value in NODE_PATH, with an empty one and
//     for a config without packages.
//  2. Link the packages into a folder, into one that has a file in the way, and
//     from a config without packages.
//
// @evidence contracts/testing.md#behavioral-verification The environment is read back as the started program would, and the link is opened on the disk.
// @evidence contracts/testing.md#independent-expectations The folder of the packages is written by the test, and os.SameFile compares it with the link.
// @evidence contracts/testing.md#distinguishing-cases A value, an empty value and no packages differ in one input each. A free folder, a file at the place of the link and no packages do the same for the link.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders. No program is started.
func TestLoadersSeeThePackagesOfTheirConfig(t *testing.T) {
  root := realTempDir(t)
  modules := filepath.Join(root, "project", "node_modules")
  config := filepath.Join(root, "project", "src", "config", "lint.config.cjs")
  plain := filepath.Join(root, "plain", "lint.config.cjs")
  for _, folder := range []string{filepath.Join(modules, "pkg"), filepath.Dir(config), filepath.Dir(plain)} {
    if err := os.MkdirAll(folder, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  // A folder of packages above the temporary folder is a right answer.
  above := nearestModules(root)
  separator := string(os.PathListSeparator)
  for _, row := range []struct{ name, config, existing, want string }{
    {"a value", config, "existing", modules + separator + "existing"},
    {"an empty value", config, "", modules},
    {"no packages", plain, "existing", strings.TrimPrefix(above+separator+"existing", separator)},
    {"no packages and an empty value", plain, "", above},
  } {
    t.Setenv("NODE_PATH", row.existing)
    var got []string
    for _, entry := range Environment(row.config) {
      if value, found := strings.CutPrefix(entry, "NODE_PATH="); found {
        got = append(got, value)
      }
    }
    // An empty variable may also be missing, which Node reads alike.
    if strings.Join(got, " and ") != row.want {
      t.Errorf("%s: NODE_PATH is %q, want %q", row.name, got, row.want)
    }
  }

  free, taken := filepath.Join(root, "free"), filepath.Join(root, "taken")
  if err := os.Mkdir(free, 0o755); err != nil {
    t.Fatal(err)
  }
  writeFile(t, filepath.Join(taken, "node_modules"), "a file")
  if err := LinkModules(free, filepath.Dir(config)); err != nil {
    t.Errorf("the free folder: %v", err)
  }
  linked, linkedErr := os.Stat(filepath.Join(free, "node_modules"))
  original, originalErr := os.Stat(modules)
  if linkedErr != nil || originalErr != nil || !os.SameFile(linked, original) {
    t.Errorf("the link opens another folder: %v, %v", linkedErr, originalErr)
  }
  if err := LinkModules(taken, filepath.Dir(config)); err == nil || !strings.HasPrefix(err.Error(), "link config node_modules "+modules+": ") {
    t.Errorf("a file at the place of the link: %v", err)
  }
  if above == "" {
    if err := LinkModules(filepath.Join(root, "missing"), filepath.Dir(plain)); err != nil {
      t.Errorf("without packages: %v", err)
    }
  }
}

// TestARefusedLinkBecomesAJunctionOnWindows verifies the second way to link the
// packages of a config.
//
// An account without the privilege for a symbolic link cannot run a typed config
// at all without the junction. Other systems have none, so a refusal ends there.
//
//  1. Refuse the symbolic link, the junction or both for each system.
//  2. Compare the calls with their arguments, and the error.
//
// @evidence contracts/testing.md#behavioral-verification The production order of the two ways runs, and each call is recorded.
// @evidence contracts/testing.md#independent-expectations Both ways take their paths in opposite order, which the expected calls state, and the messages are written out.
// @evidence contracts/testing.md#distinguishing-cases An accepted link, a refused one with each answer of the junction, and a refused one elsewhere differ in one answer each.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. Both ways are supplied, because no machine refuses one on demand.
func TestARefusedLinkBecomesAJunctionOnWindows(t *testing.T) {
  refused, unlinked := errors.New("privilege not held"), errors.New("no junction")
  for _, row := range []struct {
    name, goos        string
    symlink, junction error
    calls             []string
    want              string
  }{
    {"accepted", "windows", nil, unlinked, []string{"symlink modules link"}, ""},
    {"refused", "windows", refused, nil, []string{"symlink modules link", "junction link modules"}, ""},
    {"both refused", "windows", refused, unlinked, []string{"symlink modules link", "junction link modules"},
      "link config node_modules modules: privilege not held (junction fallback: no junction)"},
    {"refused elsewhere", "linux", refused, nil, []string{"symlink modules link"},
      "link config node_modules modules: privilege not held"},
  } {
    var calls []string
    record := func(kind string, answer error) func(string, string) error {
      return func(first, second string) error {
        calls = append(calls, kind+" "+first+" "+second)
        return answer
      }
    }
    message := ""
    if err := linkModules(row.goos, "modules", "link", record("symlink", row.symlink), record("junction", row.junction)); err != nil {
      message = err.Error()
      if !errors.Is(err, refused) {
        t.Errorf("%s: the refusal is lost in %v", row.name, err)
      }
    }
    if message != row.want || !slices.Equal(calls, row.calls) {
      t.Errorf("%s: calls %q and error %q, want %q and %q", row.name, calls, message, row.calls, row.want)
    }
  }
}

// TestAVariableIsSetOnce verifies the change of one variable in an environment.
//
// A program that gets a name twice takes one of the two, and which one depends on
// the system.
//
//  1. Set a variable that is there, one that is not and one whose name begins
//     another.
//  2. Compare the whole environment.
//
// @evidence contracts/testing.md#behavioral-verification The list that a program receives is compared as a whole.
// @evidence contracts/testing.md#independent-expectations Each list is written out.
// @evidence contracts/testing.md#distinguishing-cases A present name, an absent one and a longer name with the same beginning differ in the place of the entry.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over strings.
func TestAVariableIsSetOnce(t *testing.T) {
  for _, row := range []struct{ before, want []string }{
    {[]string{"A=1", "NODE_PATH=old", "B=2"}, []string{"A=1", "NODE_PATH=new", "B=2"}},
    {[]string{"A=1"}, []string{"A=1", "NODE_PATH=new"}},
    {[]string{"NODE_PATHS=old"}, []string{"NODE_PATHS=old", "NODE_PATH=new"}},
  } {
    if got := setVariable(slices.Clone(row.before), "NODE_PATH", "new"); !slices.Equal(got, row.want) {
      t.Errorf("%q becomes %q, want %q", row.before, got, row.want)
    }
  }
}
