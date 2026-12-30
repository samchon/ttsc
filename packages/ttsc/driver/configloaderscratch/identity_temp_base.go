package configloaderscratch

import (
  "os"
  "os/user"
  "path/filepath"
  "runtime"
  "strconv"
  "strings"
  "sync"
)

// PlatformTempDir returns the platform's conventional system temporary path
// to try after an unavailable ambient TEMP. Callers validate it before use.
//
// @evidence contracts/common.md#principled-implementation The default is chosen by the platform's directory convention, with the user's actual home supplying the Windows prefix.
// @evidence contracts/common.md#clear-and-simple-design One naming function is shared by callers with and without a same-volume requirement.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A returned path supplies no directory authority and this function creates nothing.
// @evidence contracts/common.md#meaningful-documentation The prose explains candidate order and the caller's validation obligation.
// @evidence contracts/portability.md#os-neutral-implementation Native pathname semantics supply the Windows path. The POSIX candidate is absolute.
// @evidence contracts/performance.md#efficient-algorithms The selection uses one platform decision and at most one home lookup and pathname join.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers observe the current setting and candidate independently.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned string owns no handle, task or storage.
func PlatformTempDir() string {
  return platformTempDir(runtime.GOOS, os.UserHomeDir)
}

func platformTempDir(goos string, userHome func() (string, error)) string {
  if goos != "windows" {
    return "/tmp"
  }
  home, err := userHome()
  if err != nil {
    return ""
  }
  return filepath.Join(home, "AppData", "Local", "Temp")
}

// IdentityTempBase selects the existing identities directory in the current
// invocation's record store when Windows TEMP is on another drive or TEMP
// contains the config directory. The directory must be an ordinary direct child
// on the config's lexical drive when one exists, and it cannot contain the config
// directory. Scratch changes only the existing identities directory's entries, even when that
// directory is below the config directory. An empty result preserves the
// loader's existing placement.
//
// @evidence contracts/common.md#principled-implementation The selected record store already owns its identities child before plugin evaluation; resolved directory identities, child metadata, Windows lexical drive comparison, and ancestry checks ensure identities is not the config directory or its ancestor. Scratch changes only identities entries, not the config directory's direct entries or metadata.
// @evidence contracts/common.md#clear-and-simple-design This selector only chooses an optional base; each loader retains its own historical TEMP fallback and creation/cleanup lifetime.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The caller supplies its selected store root, and each path premise is checked on disk rather than inferred from a package or operating-system name.
// @evidence contracts/common.md#meaningful-documentation The comment states the store's ownership, required directory relationship, and empty-result meaning.
// @evidence contracts/portability.md#os-neutral-implementation IsAbs accepts POSIX absolute paths despite their empty VolumeName; EvalSymlinks and SameFile resolve POSIX links and case aliases. On Windows, VolumeName keeps TypeScript-Go drive spelling and opened directory handles resolve junctions. Unavailable directories fail closed; no URL form or process argument is used.
// @evidence contracts/performance.md#efficient-algorithms Windows uses at most four directory opens and constant path operations; POSIX compares directory identities along at most two bounded ancestor walks. Neither scans directory contents or source bytes.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The store and its links may change between config loads, so each call observes current metadata.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Metadata operations close within their calls; this selector retains no handle, directory, or task, while its caller owns temporary creation and removal.
func IdentityTempBase(location, systemTemp, recordRoot string) string {
  return thisMachine().identityTempBase(location, systemTemp, recordRoot)
}

// identityTempBase is IdentityTempBase on machine.
func (machine tempMachine) identityTempBase(location, systemTemp, recordRoot string) string {
  if recordRoot == "" || !filepath.IsAbs(recordRoot) {
    return ""
  }
  if !filepath.IsAbs(location) {
    return ""
  }
  volume := machine.volumeOf(location)
  configDir := filepath.Dir(location)
  physicalConfigDir, err := canonicalDirectory(configDir)
  if err != nil {
    return ""
  }
  if strings.EqualFold(machine.volumeOf(systemTemp), volume) {
    lexicalContains := false
    if volume != "" {
      lexicalContains, err = containsDirectory(systemTemp, configDir)
      if err != nil {
        return ""
      }
    }
    if !lexicalContains {
      physicalTemp, err := canonicalDirectory(systemTemp)
      if err != nil {
        return ""
      }
      physicalContains, err := containsDirectory(physicalTemp, physicalConfigDir)
      if err != nil || !physicalContains {
        return ""
      }
    }
  }
  physicalRoot, err := canonicalDirectory(recordRoot)
  if err != nil {
    return ""
  }
  identity := filepath.Join(recordRoot, "identities")
  entry, err := os.Lstat(identity)
  if err != nil || !entry.IsDir() || entry.Mode()&os.ModeSymlink != 0 {
    return ""
  }
  if _, err := os.Readlink(identity); err == nil {
    return ""
  }
  physicalIdentity, err := canonicalDirectory(identity)
  if err != nil || filepath.Dir(physicalIdentity) != physicalRoot ||
    !strings.EqualFold(machine.volumeOf(physicalIdentity), volume) {
    return ""
  }
  if strings.EqualFold(machine.volumeOf(physicalIdentity), machine.volumeOf(physicalConfigDir)) {
    contained, err := containsDirectory(physicalIdentity, physicalConfigDir)
    if err != nil || contained {
      return ""
    }
  }
  return physicalIdentity
}

// SystemTempBase returns an existing same-volume temp directory outside the
// config directory and any enclosing worktree or pnpm workspace. An empty
// result leaves selection to the caller and authorizes no write.
//
// @evidence contracts/common.md#principled-implementation Resolved config and temporary directory identities are compared on the required compiler volume and against concrete ancestry markers before allocation.
// @evidence contracts/common.md#clear-and-simple-design The selector only checks a candidate; callers retain fallback order and own actual allocation and cleanup.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No directory is created to make an unavailable TEMP usable.
// @evidence contracts/common.md#meaningful-documentation The prose states the volume, protected project roots and empty result.
// @evidence contracts/portability.md#os-neutral-implementation Native canonicalDirectory and containsDirectory use real native aliases, while filepath supplies volume and parent semantics.
// @evidence contracts/performance.md#efficient-algorithms Two directory identity observations precede one ancestor walk and its marker probes.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each request checks live filesystem topology.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The read-only selector retains no file, handle or state.
func SystemTempBase(location, systemTemp string) string {
  return thisMachine().systemTempBase(location, systemTemp)
}

// systemTempBase is SystemTempBase on machine.
func (machine tempMachine) systemTempBase(location, systemTemp string) string {
  base := machine.privateTempBase(location, systemTemp)
  if base == "" {
    return ""
  }
  absolute, err := filepath.Abs(location)
  if err != nil || !strings.EqualFold(machine.volumeOf(base), machine.volumeOf(absolute)) {
    return ""
  }
  return base
}

// PrivateTempBase checks an existing temporary directory for optional state
// that need not share the compiler's volume. A project marker in the OS
// account's home directory, read from the account database rather than from
// USERPROFILE or HOME, does not make the profile that contains the platform
// temporary directory a project.
//
// @evidence contracts/common.md#principled-implementation The temporary directory and each protected directory resolve to native paths before containment is tested. Only the OS account home's own markers are exempt, and the config directory always remains a boundary.
// @evidence contracts/common.md#clear-and-simple-design Scratch selection adds its compiler-volume restriction separately to the same read-only containment check.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Missing or unusable TEMP cannot be created by optional cache writers using this policy.
// @evidence contracts/common.md#meaningful-documentation The comment identifies the optional state, its volume independence and the account-home exemption.
// @evidence contracts/portability.md#os-neutral-implementation Native canonical paths support junction and symlink identities, and different Windows volumes cannot contain one another.
// @evidence contracts/performance.md#efficient-algorithms One walk above the candidate checks a fixed set of markers per ancestor without reading a directory listing, and one containment check compares it with the config directory.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes current pathname ownership.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The read-only selector acquires no retained state.
func PrivateTempBase(location, systemTemp string) string {
  return thisMachine().privateTempBase(location, systemTemp)
}

// privateTempBase is PrivateTempBase on machine.
func (machine tempMachine) privateTempBase(location, systemTemp string) string {
  absolute, err := filepath.Abs(location)
  if err != nil || !filepath.IsAbs(systemTemp) {
    return ""
  }
  config, err := canonicalDirectory(filepath.Dir(absolute))
  if err != nil {
    return ""
  }
  base, err := canonicalDirectory(systemTemp)
  if err != nil {
    return ""
  }
  entry, err := os.Stat(base)
  if err != nil || !entry.IsDir() {
    return ""
  }
  for directory := base; ; directory = filepath.Dir(directory) {
    if !samePath(directory, machine.home) && HoldsProjectMarker(directory) {
      return ""
    }
    if filepath.Dir(directory) == directory {
      break
    }
  }
  if !strings.EqualFold(machine.volumeOf(base), machine.volumeOf(config)) {
    return base
  }
  // A marked directory above the config that also holds the base was refused
  // above, so only the config directory itself is left to compare.
  inside, err := containsDirectory(config, base)
  if err != nil || inside {
    return ""
  }
  return base
}

// HoldsProjectMarker reports whether a directory itself holds a file or
// directory that marks a project or workspace root. The list matches the
// JavaScript side's systemTempOutsideProject markers.
//
// @evidence contracts/common.md#principled-implementation An existing entry of a marker name, of any kind, marks the directory, as the JavaScript selector treats it.
// @evidence contracts/common.md#clear-and-simple-design One marker list serves temp qualification and its callers' root checks.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The fixed list is the product's project-marker contract shared with the JavaScript selector, not a fixture list.
// @evidence contracts/common.md#meaningful-documentation The comment states what counts as a marker and which list it mirrors.
// @evidence contracts/portability.md#os-neutral-implementation Native Lstat observes each name without following a link.
// @evidence contracts/performance.md#efficient-algorithms At most one Lstat per marker name, without a directory listing.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current directory.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The check acquires no retained state.
func HoldsProjectMarker(directory string) bool {
  for _, marker := range projectMarkers {
    if _, err := os.Lstat(filepath.Join(directory, marker)); err == nil {
      return true
    }
  }
  return false
}

var projectMarkers = []string{
  ".git",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "jsconfig.json",
  "package.json",
  "go.mod",
  "go.work",
}

// tempMachine is what the selectors read of the machine besides its folders.
type tempMachine struct {
  // home is the account home, whose own markers make no project.
  home string
  // volumeOf names the volume of a path.
  volumeOf func(path string) string
}

// thisMachine is the machine that every exported selector reads.
func thisMachine() tempMachine {
  return tempMachine{home: accountHome(), volumeOf: filepath.VolumeName}
}

// accountHome is the OS account's physical home directory, read once. Windows
// reads the profile of the process token. Other systems read the account
// database entry of the real uid, without the HOME fallback os/user applies
// when that entry is missing.
var accountHome = sync.OnceValue(func() string {
  return accountHomeFor(runtime.GOOS, user.Current, user.LookupId, os.Getuid, canonicalDirectory)
})

func accountHomeFor(
  goos string,
  currentUser func() (*user.User, error),
  lookupID func(string) (*user.User, error),
  getUID func() int,
  canonical func(string) (string, error),
) string {
  var home string
  if goos == "windows" {
    current, err := currentUser()
    if err != nil {
      return ""
    }
    home = current.HomeDir
  } else {
    account, err := lookupID(strconv.Itoa(getUID()))
    if err != nil {
      return ""
    }
    home = account.HomeDir
  }
  if !filepath.IsAbs(home) {
    return ""
  }
  physical, err := canonical(home)
  if err != nil {
    return ""
  }
  return physical
}

// samePath compares two canonical paths under the platform's spelling rule.
func samePath(left, right string) bool {
  return samePathFor(runtime.GOOS, left, right)
}

func samePathFor(goos, left, right string) bool {
  if left == "" || right == "" {
    return false
  }
  if goos == "windows" {
    return strings.EqualFold(left, right)
  }
  return left == right
}

// InstallationTemp returns the private directory node_modules/.cache/ttsc/temp
// below the nearest installation above the location's physical directory,
// creating missing components, or "" when no installation can hold it. It is
// the one directory inside a project that private state may use when no system
// temporary directory qualifies, and it selects what the JavaScript side's
// systemTempOutsideProject.installationTemp selects. A linked, misnamed or
// non-directory component refuses the location.
//
// @evidence contracts/common.md#principled-implementation The nearest existing installation above the physical directory is the ignored storage the #1888 policy admits; each component is created or verified as an ordinary directory whose canonical path is its own.
// @evidence contracts/common.md#clear-and-simple-design One selector serves every native owner's last fallback, and SameVolumeInstallationTemp adds the compiler-volume restriction separately; callers own their children and lifetime.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A linked component or a missing installation yields no directory instead of a location beside the config.
// @evidence contracts/common.md#meaningful-documentation The comment states the layout, creation effect, refusal cases and the JavaScript counterpart.
// @evidence contracts/portability.md#os-neutral-implementation Native canonicalization observes NTFS junctions and POSIX links on the walk's start and on every created component.
// @evidence contracts/performance.md#efficient-algorithms One ancestor walk with a stat per level, then a bounded mkdir, lstat and canonicalization per component.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Mutable path aliases are observed separately on each call.
// @evidence contracts/performance.md#bound-retention-and-release-resources The directory persists as ignored project cache; callers own and remove their children.
func InstallationTemp(location string) string {
  absolute, err := filepath.Abs(location)
  if err != nil {
    return ""
  }
  directory, err := canonicalDirectory(filepath.Dir(absolute))
  if err != nil {
    return ""
  }
  for ; ; directory = filepath.Dir(directory) {
    candidate := filepath.Join(directory, "node_modules")
    if info, err := os.Stat(candidate); err == nil && info.IsDir() {
      return admitInstallationTemp(candidate)
    }
    if filepath.Dir(directory) == directory {
      return ""
    }
  }
}

// SameVolumeInstallationTemp is InstallationTemp restricted to the location's
// volume, for scratch that a config import must reach by a relative path.
//
// @evidence contracts/common.md#principled-implementation The selected directory's volume is compared with the location's own lexical volume, the spelling TypeScript-Go imports the config by.
// @evidence contracts/common.md#clear-and-simple-design The restriction is added to the shared selector as SystemTempBase adds it to PrivateTempBase.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An installation on another volume yields no directory instead of a cross-volume loader.
// @evidence contracts/common.md#meaningful-documentation The comment names the restriction and the reason for it.
// @evidence contracts/portability.md#os-neutral-implementation filepath.VolumeName is empty on POSIX, so the restriction holds there trivially.
// @evidence contracts/performance.md#efficient-algorithms One InstallationTemp call and a constant volume comparison.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current layout.
// @evidence contracts/performance.md#bound-retention-and-release-resources InstallationTemp's directory persists as ignored project cache; callers own their children.
func SameVolumeInstallationTemp(location string) string {
  return thisMachine().sameVolumeInstallationTemp(location)
}

// sameVolumeInstallationTemp is SameVolumeInstallationTemp on machine.
func (machine tempMachine) sameVolumeInstallationTemp(location string) string {
  absolute, err := filepath.Abs(location)
  if err != nil {
    return ""
  }
  base := InstallationTemp(absolute)
  if base == "" || !strings.EqualFold(machine.volumeOf(base), machine.volumeOf(absolute)) {
    return ""
  }
  return base
}

// admitInstallationTemp creates and verifies the private directory below one
// installation.
func admitInstallationTemp(modules string) string {
  current, err := canonicalDirectory(modules)
  if err != nil || !samePath(filepath.Base(current), "node_modules") {
    return ""
  }
  for _, name := range []string{".cache", "ttsc", "temp"} {
    current = filepath.Join(current, name)
    mode := os.FileMode(0o755)
    if name == "temp" {
      mode = 0o700
    }
    if err := os.Mkdir(current, mode); err != nil && !os.IsExist(err) {
      return ""
    }
    entry, err := os.Lstat(current)
    if err != nil || !entry.IsDir() || entry.Mode()&os.ModeSymlink != 0 {
      return ""
    }
    physical, err := canonicalDirectory(current)
    if err != nil || physical != current {
      return ""
    }
  }
  return current
}
