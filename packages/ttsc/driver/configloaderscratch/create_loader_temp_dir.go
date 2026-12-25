package configloaderscratch

import (
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "syscall"
)

// CreateLoaderTempDir creates a TypeScript config loader's private scratch
// directory on the config's volume, where a relative import and one tsconfig
// rootDir can reach both the loader and the config. The bases are tried in
// order: this native plugin invocation's identity directory
// (IdentityTempBase), the system temporary directory, the platform's own
// (PlatformTempDir), and the installation's private directory
// (SameVolumeInstallationTemp). A base that refuses the directory leaves the
// next one eligible, and any other failure is returned. The caller owns the
// directory and removes it.
//
// @evidence contracts/common.md#principled-implementation Every base is qualified by its shared selector before allocation, and only a refusal to create the directory advances to the next base.
// @evidence contracts/common.md#clear-and-simple-design One allocator serves every native config loader, so each loader differs only in its name prefix.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No base outside the four selectors is used, and the config's own directory is never a fallback.
// @evidence contracts/common.md#meaningful-documentation The comment states the volume requirement, the base order, the advancing rule and the caller's ownership.
// @evidence contracts/portability.md#os-neutral-implementation The selectors observe native paths and volumes, and refusals are recognized through os and syscall error classes available on every platform.
// @evidence contracts/performance.md#efficient-algorithms Each base is selected lazily, only after every earlier one failed, and a repeated base is tried once.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each config load allocates its own scratch.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only the returned directory is created for the caller, apart from the installation's persistent private directory.
func CreateLoaderTempDir(location, systemTemp, recordRoot, prefix string) (string, error) {
  return createLoaderTempDir(location, systemTemp, PlatformTempDir(), recordRoot, prefix)
}

// createLoaderTempDir is CreateLoaderTempDir with the platform's temporary
// directory supplied by the caller.
func createLoaderTempDir(location, systemTemp, platformTemp, recordRoot, prefix string) (string, error) {
  absolute, err := filepath.Abs(location)
  if err != nil {
    return "", err
  }
  return createInFirstBase(location, []func() string{
    func() string { return IdentityTempBase(absolute, systemTemp, recordRoot) },
    func() string { return SystemTempBase(absolute, systemTemp) },
    func() string { return SystemTempBase(absolute, platformTemp) },
    func() string { return SameVolumeInstallationTemp(absolute) },
  }, func(base string) (string, error) { return CreateOwnedTempDir(base, prefix) })
}

// createInFirstBase calls create for one selected base after another until a
// base does not refuse. When every base refuses, the first refusal is returned,
// because it belongs to the preferred base.
func createInFirstBase(location string, bases []func() string, create func(base string) (string, error)) (string, error) {
  tried := map[string]bool{}
  var refusal error
  for _, selectBase := range bases {
    base := selectBase()
    if base == "" || tried[base] {
      continue
    }
    tried[base] = true
    directory, err := create(base)
    if err == nil {
      return directory, nil
    }
    if !refusesDirectory(err) {
      return "", err
    }
    if refusal == nil {
      refusal = err
    }
  }
  if refusal != nil {
    return "", refusal
  }
  return "", fmt.Errorf("no writable private temporary directory on the volume of %s", location)
}

// refusesDirectory reports whether a base refused a new child directory, as a
// read-only, removed or replaced base does.
func refusesDirectory(err error) bool {
  return os.IsPermission(err) || os.IsNotExist(err) ||
    errors.Is(err, syscall.ENOTDIR) || errors.Is(err, syscall.EROFS)
}
