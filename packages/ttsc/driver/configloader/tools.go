// Package configloader starts the programs that evaluate a plugin's config file.
//
// A config is a Node module of the project, so the project's installation decides
// which launcher and compiler run it and which packages it can import.
package configloader

import (
  "context"
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "strconv"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
  "github.com/samchon/ttsc/packages/ttsc/driver/compileraliases"
  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// Anchors returns the files from which Compiler and Command search upward for an
// installation: the config, then the manifest of the project at root.
//
// The config comes first, because its own installation decides what its imports
// were written against. The project answers for a config outside its tree and for
// one above a workspace that installs its own tools. An empty path is left out.
//
// @evidence contracts/common.md#principled-implementation The order follows whose installation the config's imports belong to.
// @evidence contracts/common.md#clear-and-simple-design One list serves the search for the launcher and for the compiler, so both come from the same places.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Neither the working directory nor the place of the host stands in for a missing path.
// @evidence contracts/common.md#meaningful-documentation The comment states the order, its reason and what happens to an empty path.
// @evidence contracts/portability.md#os-neutral-implementation The manifest is joined by the native path rules.
// @evidenceExclude contracts/performance.md#efficient-algorithms It returns at most two strings.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is read or searched here.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the short list.
func Anchors(config, root string) []string {
  anchors := make([]string, 0, 2)
  if strings.TrimSpace(config) != "" {
    anchors = append(anchors, config)
  }
  if strings.TrimSpace(root) != "" {
    anchors = append(anchors, filepath.Join(root, "package.json"))
  }
  return anchors
}

// Compiler returns the TypeScript executable for the `--binary` argument of a
// ttsx process, or "" when the environment names none and no anchor sees one.
//
// Such a process runs in a folder of its own, from which it cannot find the
// project's compiler. The environment alone is no answer either: only a host
// that was started by ttsx or the launcher inherits TTSC_TSGO_BINARY. The
// variable still wins, so an embedder can name its compiler. After "" the process
// reports the missing package itself.
//
// @evidence contracts/common.md#principled-implementation The search follows resolveTsgo.ts, so a native host and the launcher run one compiler for one project.
// @evidence contracts/common.md#clear-and-simple-design The first anchor with an answer decides, and all rules for one anchor stand in one function.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Without an installation no path is made up.
// @evidence contracts/common.md#meaningful-documentation The comment states who wins, why the environment does not suffice and what "" means.
// @evidence contracts/portability.md#os-neutral-implementation The platform package is chosen by npm's names for this build's system and processor.
// @evidence contracts/performance.md#efficient-algorithms Each anchor costs one walk to the root of its volume, and the first answer ends the search.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work It runs once before a process that costs far more, and an installation can change between two of them.
// @evidence contracts/performance.md#bound-retention-and-release-resources Manifests are read whole and closed at once, and nothing is kept.
func Compiler(anchors []string) string {
  if explicit := strings.TrimSpace(os.Getenv("TTSC_TSGO_BINARY")); explicit != "" {
    return explicit
  }
  for _, anchor := range anchors {
    if binary := compilerFrom(anchor); binary != "" {
      return binary
    }
  }
  return ""
}

// compilerFrom returns the compiler of the TypeScript installation that anchor
// sees, or "" without the package or its platform package.
//
// Declared npm aliases come before `typescript`, as in resolveTsgo.ts. Node
// resolves the dependencies of a package from its real folder. pnpm keeps that
// folder, with the platform package beside it, in its store and links to it from
// the project, so a search from the link would miss the platform package.
func compilerFrom(anchor string) string {
  names, err := compileraliases.Names(anchor)
  if err != nil {
    return ""
  }
  installed := ""
  for _, name := range names {
    if name == "typescript" && installed != "" {
      break
    }
    candidate := Manifest(anchor, name)
    if candidate == "" {
      continue
    }
    body, err := os.ReadFile(candidate)
    var metadata struct {
      Name    string `json:"name"`
      Version string `json:"version"`
    }
    if err != nil || packagemanifest.Unmarshal(body, &metadata) != nil {
      return ""
    }
    major, err := strconv.Atoi(strings.SplitN(metadata.Version, ".", 2)[0])
    if err == nil && major < 7 {
      continue
    }
    if name != "typescript" && (metadata.Name != "typescript" || err != nil) {
      continue
    }
    folder := pathidentity.Real(filepath.Dir(candidate))
    if installed != "" && installed != folder {
      return ""
    }
    installed = folder
  }
  if installed == "" {
    return ""
  }
  platform, arch := platformPair(runtime.GOOS, runtime.GOARCH)
  return platformCompiler(installed, platform, arch)
}

// platformCompiler returns the executable in the platform package that the
// TypeScript package in folder resolves, or "" when either is missing.
func platformCompiler(folder, platform, arch string) string {
  manifest := Manifest(filepath.Join(folder, "package.json"), "@typescript/typescript-"+platform+"-"+arch)
  if manifest == "" {
    return ""
  }
  name := "tsc"
  if platform == "win32" {
    name = "tsc.exe"
  }
  return fileOrNone(filepath.Join(filepath.Dir(manifest), "lib", name))
}

// platformPair gives Go's names of a system and a processor as Node's
// `process.platform` and `process.arch`, with which npm names platform packages.
// A name that both spell alike, or that this list does not know, stays.
func platformPair(goos, goarch string) (platform, arch string) {
  platform, arch = goos, goarch
  switch goos {
  case "windows":
    platform = "win32"
  case "solaris":
    platform = "sunos"
  }
  switch goarch {
  case "amd64":
    arch = "x64"
  case "386":
    arch = "ia32"
  case "ppc64le":
    arch = "ppc64"
  }
  return platform, arch
}

// Command returns a ttsx process with args, through Node when the launcher is a
// script. The caller sets its folder, environment and streams, and ends it by ctx.
//
// TTSC_TTSX_BINARY names the launcher. Otherwise it is the one of the ttsc
// installation that an anchor sees, because an installation inside a project puts
// no command on PATH. Without either, the bare name `ttsx` is left to PATH.
//
// @evidence contracts/common.md#principled-implementation The launcher comes from the installation that the project uses, so its version fits the host.
// @evidence contracts/common.md#clear-and-simple-design The caller gives the arguments of ttsx and does not know how the launcher is run.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Arguments are passed as a list and never through a shell.
// @evidence contracts/common.md#meaningful-documentation The comment states the order of the search, its reason and the duties of the caller.
// @evidence contracts/portability.md#os-neutral-implementation Windows cannot start a script by its name, so a script always runs through Node.
// @evidence contracts/performance.md#efficient-algorithms Each anchor costs one walk to the root of its volume, and the first answer ends the search.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work It runs once before a process that costs far more, and an installation can change between two of them.
// @evidence contracts/performance.md#bound-retention-and-release-resources No process is started here. The one that the caller starts ends with ctx.
func Command(ctx context.Context, anchors []string, args ...string) *exec.Cmd {
  launcher := launcherOf(anchors)
  switch strings.ToLower(filepath.Ext(launcher)) {
  case ".js", ".cjs", ".mjs", ".ts", ".cts", ".mts":
    return exec.CommandContext(ctx, childprocess.NodeBinary(), append([]string{launcher}, args...)...)
  }
  return exec.CommandContext(ctx, launcher, args...)
}

func launcherOf(anchors []string) string {
  if explicit := strings.TrimSpace(os.Getenv("TTSC_TTSX_BINARY")); explicit != "" {
    return explicit
  }
  for _, anchor := range anchors {
    // Only the manifest is an exported subpath of the package.
    manifest := Manifest(anchor, "ttsc")
    if manifest == "" {
      continue
    }
    if launcher := fileOrNone(filepath.Join(filepath.Dir(manifest), "lib", "launcher", "ttsx.js")); launcher != "" {
      return launcher
    }
  }
  return "ttsx"
}

func fileOrNone(path string) string {
  if stat, err := os.Stat(path); err != nil || stat.IsDir() {
    return ""
  }
  return path
}

// Manifest returns the `package.json` of an installed package as Node finds it
// from the file anchor, or "" without one. The file itself need not exist.
//
// Node searches the `node_modules` folder of each folder above the file and never
// one inside another `node_modules`. It takes a relative path from the working
// directory.
//
// @evidence contracts/common.md#principled-implementation The walk is the one of Module._nodeModulePaths, so the answer is the package that Node would load.
// @evidence contracts/common.md#clear-and-simple-design The compiler, the launcher and the helpers of a workspace are all found by this one walk.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Global folders and NODE_PATH are no part of the answer, because they do not belong to the project.
// @evidence contracts/common.md#meaningful-documentation The comment states the search and its two rules that a reader would not expect.
// @evidence contracts/portability.md#os-neutral-implementation The name of a scoped package is converted to the separator of the system, and the walk ends at any kind of volume root.
// @evidence contracts/performance.md#efficient-algorithms One stat for each folder above the file, ended by the first hit.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work An installation can change between two calls, and each caller asks once for a process.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is opened or kept.
func Manifest(anchor, name string) string {
  if strings.TrimSpace(anchor) == "" || name == "" {
    return ""
  }
  if absolute, err := filepath.Abs(anchor); err == nil {
    anchor = absolute
  }
  folder := filepath.Dir(filepath.Clean(anchor))
  for {
    if filepath.Base(folder) != "node_modules" {
      if manifest := fileOrNone(filepath.Join(folder, "node_modules", filepath.FromSlash(name), "package.json")); manifest != "" {
        return manifest
      }
    }
    parent := filepath.Dir(folder)
    if parent == folder {
      return ""
    }
    folder = parent
  }
}
