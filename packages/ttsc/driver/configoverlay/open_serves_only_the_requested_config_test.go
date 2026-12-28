package configoverlay

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestOpenServesOnlyTheRequestedConfig verifies a generated config is shown
// beside its owner for its own request alone, and never over a real entry.
//
// A view opened for another project loads that project with the wrong files,
// and a view over an existing file hides a config the user wrote.
//
//  1. Leave the filesystem alone without a channel or for another request.
//  2. Refuse a malformed channel, an occupied place and an unreadable config.
//  3. Serve the generated text at the owner's directory and delegate the rest.
//
// @evidence contracts/testing.md#behavioral-verification Opens the channel over real files and asserts the returned path, the served text, the untouched disk and each refusal.
// @evidence contracts/testing.md#independent-expectations The authored paths and texts define the virtual location and content.
// @evidence contracts/testing.md#distinguishing-cases Each refusal changes one fact of the accepted channel; a relative and an absolute request name the same config, and a sibling request does not.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over two temporary directories; it starts no process.
func TestOpenServesOnlyTheRequestedConfig(t *testing.T) {
  store, project := t.TempDir(), t.TempDir()
  owner := filepath.Join(project, "tsconfig.json")
  generated := filepath.Join(store, "generated.json")
  virtual := filepath.Join(project, "generated.json")
  for file, text := range map[string]string{owner: "owner", generated: "generated"} {
    if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
      t.Fatal(err)
    }
  }
  channel := func(paths ...string) string {
    encoded, err := json.Marshal(paths)
    if err != nil {
      t.Fatal(err)
    }
    return string(encoded)
  }
  valid := channel(generated, owner)
  fs := osvfs.FS()

  for _, untouched := range []struct{ name, channel, request string }{
    {"no channel", "", generated},
    {"another config", valid, owner},
    {"another config of the store", valid, filepath.Join(store, "other.json")},
  } {
    t.Setenv(overlayEnv, untouched.channel)
    opened, config, err := Open(fs, store, untouched.request)
    if err != nil || config != untouched.request || opened.FileExists(tspath.RootedFilePathFromAbsolute(virtual)) {
      t.Errorf("%s: config=%q err=%v", untouched.name, config, err)
    }
  }

  for _, refused := range []struct{ name, channel, request, want string }{
    {"malformed", "{", generated, "private config overlay: "},
    {"a relative config", channel("generated.json", owner), generated, "must be absolute"},
    {"a relative owner", channel(generated, "tsconfig.json"), generated, "must be absolute"},
    // A path that the system calls absolute and the compiler finds no root in (#3823).
    {"a config on a drive that is no letter", channel(`1:\generated.json`, owner), generated, "must be absolute"},
    {"an owner on a drive that is no letter", channel(generated, `1:\tsconfig.json`), generated, "must be absolute"},
    {"an unreadable config", channel(filepath.Join(store, "gone.json"), owner), filepath.Join(store, "gone.json"), "cannot read"},
  } {
    t.Setenv(overlayEnv, refused.channel)
    if _, _, err := Open(fs, store, refused.request); err == nil || !strings.Contains(err.Error(), refused.want) {
      t.Errorf("%s: %v, want %q", refused.name, err, refused.want)
    }
  }
  t.Setenv(overlayEnv, valid)
  for _, cwd := range []string{"store", `1:\store`} {
    if _, _, err := Open(fs, cwd, generated); err == nil || !strings.Contains(err.Error(), "must be absolute") {
      t.Errorf("the working directory %s: %v, want a refusal", cwd, err)
    }
  }

  for _, request := range []string{generated, "generated.json"} {
    opened, config, err := Open(fs, store, request)
    if err != nil || filepath.Clean(config) != virtual {
      t.Fatalf("request %q: config=%q err=%v", request, config, err)
    }
    place := tspath.RootedFilePathFromAbsolute(virtual)
    if text, ok := opened.ReadFile(place); !ok || text != "generated" || !opened.FileExists(place) {
      t.Errorf("request %q: served %q %v", request, text, ok)
    }
    if text, ok := opened.ReadFile(tspath.RootedFilePathFromAbsolute(owner)); !ok || text != "owner" || !opened.FileExists(tspath.RootedFilePathFromAbsolute(owner)) {
      t.Errorf("request %q: the owner reads %q %v", request, text, ok)
    }
    if opened.FileExists(tspath.RootedFilePathFromAbsolute(filepath.Join(project, "gone.json"))) {
      t.Errorf("request %q: a missing file exists", request)
    }
    if _, err := os.Lstat(virtual); !os.IsNotExist(err) {
      t.Errorf("request %q reached the disk: %v", request, err)
    }
  }

  for name, occupy := range map[string]func() error{
    "file":      func() error { return os.WriteFile(virtual, nil, 0o600) },
    "directory": func() error { return os.Mkdir(virtual, 0o700) },
  } {
    if err := occupy(); err != nil {
      t.Fatal(err)
    }
    if _, _, err := Open(fs, store, generated); err == nil || !strings.Contains(err.Error(), "occupied") {
      t.Errorf("a %s was hidden: %v", name, err)
    }
    if err := os.Remove(virtual); err != nil {
      t.Fatal(err)
    }
  }
}
