package configloader

import (
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// Environment returns the environment of this process for one that evaluates
// config. NODE_PATH gets the nearest `node_modules` folder of the config before
// what it held, so that a loader outside the project finds the config's packages.
//
// @evidence contracts/common.md#principled-implementation Node asks NODE_PATH after the folders of the importing module, so nothing that the config finds by itself changes.
// @evidence contracts/common.md#clear-and-simple-design The caller gets a whole environment for its command.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Without such a folder the environment stays as it is.
// @evidence contracts/common.md#meaningful-documentation The comment states what is added, where and why.
// @evidence contracts/portability.md#os-neutral-implementation The entries are joined by the list separator of the system.
// @evidence contracts/performance.md#efficient-algorithms One walk to the root of the volume and one pass over the environment.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work It runs once before a process that costs far more.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the list, and this process keeps its environment.
func Environment(config string) []string {
  environment := os.Environ()
  var entries []string
  if modules := nearestModules(filepath.Dir(config)); modules != "" {
    entries = append(entries, modules)
  }
  if existing := os.Getenv("NODE_PATH"); existing != "" {
    entries = append(entries, existing)
  }
  if len(entries) == 0 {
    return environment
  }
  return setVariable(environment, "NODE_PATH", strings.Join(entries, string(os.PathListSeparator)))
}

// setVariable gives name a value in environment, in its place or at the end.
func setVariable(environment []string, name, value string) []string {
  prefix := name + "="
  for index, entry := range environment {
    if strings.HasPrefix(entry, prefix) {
      environment[index] = prefix + value
      return environment
    }
  }
  return append(environment, prefix+value)
}

// LinkModules links the nearest `node_modules` folder above source into folder,
// so that a program there imports the packages of source. Without such a folder
// it does nothing.
//
// @evidence contracts/common.md#principled-implementation The compiler searches folders and does not read NODE_PATH, so the packages have to stand beside the loader.
// @evidence contracts/common.md#clear-and-simple-design The caller names two folders and learns neither what was found nor how it was linked.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is copied, and a refused link is returned with its reason.
// @evidence contracts/common.md#meaningful-documentation The comment states the purpose and the answer without a folder.
// @evidence contracts/portability.md#os-neutral-implementation A Windows account without the privilege for symbolic links gets a junction.
// @evidence contracts/performance.md#efficient-algorithms One walk to the root of the volume and one link for all packages.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each loader has a folder of its own.
// @evidence contracts/performance.md#bound-retention-and-release-resources The link lies in the caller's folder and goes with it.
func LinkModules(folder, source string) error {
  modules := nearestModules(source)
  if modules == "" {
    return nil
  }
  return linkModules(runtime.GOOS, modules, filepath.Join(folder, "node_modules"), os.Symlink, windowsjunction.Create)
}

// linkModules makes link name the folder modules. Both ways to link are
// parameters, because no machine refuses one on demand.
func linkModules(goos, modules, link string, symlink, junction func(string, string) error) error {
  err := symlink(modules, link)
  if err == nil {
    return nil
  }
  if goos == "windows" {
    refused := junction(link, modules)
    if refused == nil {
      return nil
    }
    err = fmt.Errorf("%w (junction fallback: %v)", err, refused)
  }
  return fmt.Errorf("link config node_modules %s: %w", modules, err)
}

// nearestModules returns the first `node_modules` folder in start or above it,
// or "".
func nearestModules(start string) string {
  folder := filepath.Clean(start)
  for {
    modules := filepath.Join(folder, "node_modules")
    if stat, err := os.Stat(modules); err == nil && stat.IsDir() {
      return modules
    }
    parent := filepath.Dir(folder)
    if parent == folder {
      return ""
    }
    folder = parent
  }
}
