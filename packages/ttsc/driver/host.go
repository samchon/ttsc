// Package driver wraps the typescript-go compiler so the rest of ttsc doesn't
// need to know about shim packages directly. It is the only part of the engine
// that imports `shim/*` by design — everything downstream consumes a small,
// shim-agnostic interface (`*Program`).
//
// Structural note: this file is deliberately adapted from tsgonest's
// `internal/compiler/host.go` (MIT, github.com/tsgonest/tsgonest).
// The helper surface is the same because both hosts need the same bundled-lib
// filesystem and CompilerHost construction.
package driver

import (
  "path/filepath"
  "strings"
  "sync/atomic"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/cachedvfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"

  "github.com/samchon/ttsc/packages/ttsc/internal/compilerhost"
)

// DefaultFS wraps the shared native OS backend in a fresh metadata cache and
// the compiler's library adapter. Normal embedded builds use built-in library
// text; noembed builds instead rely on libraries available on disk. Neither
// mode downloads libraries here.
//
// @evidence contracts/common.md#principled-implementation The compiler's library adapter overlays a fresh cached native backend when embedding is enabled, or preserves that backend for the native noembed library layout.
// @evidence contracts/common.md#clear-and-simple-design One factory composes the three upstream filesystem layers rather than reproducing their lookup policies.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Bundled resolution uses the supported WrapFS boundary without patching upstream filesystem methods.
// @evidence contracts/common.md#meaningful-documentation Native prose explains embedded definitions and absence of a network fetch following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation The factory preserves the upstream backend's reported compiler case policy and native operations, not a new per-directory or per-volume sensitivity probe.
// @evidence contracts/performance.md#bound-retention-and-release-resources The fresh metadata cache transfers to the caller-owned FS stack; queried paths, directory entries, realpaths and stat data can grow retained bytes without a cap here. Native cache clearing or losing caller references controls its lifetime, not a driver-owned close operation.
// @evidence contracts/performance.md#efficient-algorithms Construction allocates an empty metadata-cache wrapper and, in embedded builds, a library wrapper around the shared OS backend; it performs no source scan or metadata population. Later lookups and cache growth belong to the returned stack's use.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call builds a fresh wrapper stack; callers that want one shared stack hold the returned value.
func DefaultFS() vfs.FS {
  return compilerFS(osvfs.FS())
}

// readingFS is DefaultFS with every file read by read, or DefaultFS itself for
// a nil read. The metadata questions stay with the native backend.
func readingFS(read func(path string) (string, error)) vfs.FS {
  if read == nil {
    return DefaultFS()
  }
  return compilerFS(&readerFS{FS: osvfs.FS(), read: read, slots: make(chan struct{}, maxHostReads)})
}

// maxHostReads bounds the reads under way at once, as the native backend bounds
// its own. The compiler asks for every file of a level at the same time.
const maxHostReads = 128

// readerFS answers ReadFile through read.
type readerFS struct {
  vfs.FS
  read  func(path string) (string, error)
  slots chan struct{}
}

func (fs *readerFS) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  if !namesLocalFile(string(file)) {
    return fs.FS.ReadFile(file)
  }
  fs.slots <- struct{}{}
  defer func() { <-fs.slots }()
  text, err := fs.read(string(file))
  return text, err == nil
}

// namesLocalFile reports whether the native backend would open file. It refuses
// a network path, which could make Windows sign in to a foreign host, and what
// is no plain name below a root, such as a device of Windows.
func namesLocalFile(file string) bool {
  if strings.HasPrefix(file, "//") || strings.HasPrefix(file, "/??") {
    return false
  }
  below := strings.TrimPrefix(file[len(filepath.VolumeName(file)):], "/")
  _, err := filepath.Localize(below)
  return err == nil
}

// compilerFS is DefaultFS over disk.
func compilerFS(disk vfs.FS) vfs.FS {
  metadata := cachedvfs.From(disk)
  return renewableFS{FS: bundled.WrapFS(metadata), metadata: metadata, disk: disk}
}

// renewableFS keeps the metadata cache below the library adapter reachable.
// The cache never expires, so a resident host clears it when the disk moved, as
// TypeScript-Go's own build watch does between two cycles. disk is what the
// cache asks, for a question about the present state.
type renewableFS struct {
  vfs.FS
  metadata *cachedvfs.FS
  disk     vfs.FS
}

// DefaultHost returns a CompilerHost over fs that can find tsgo's bundled
// library files via `bundled.LibPath()`. The parsed command line's base
// directory anchors a Program, so the host does not use cwd.
// The constructor retains the supplied cwd and FS without independently
// normalizing or probing that anchor. In noembed builds the native library
// provider initializes a process-wide disk location, which can perform native
// queries or panic if its required library layout is unavailable.
//
// @evidence contracts/common.md#principled-implementation The supplied FS and cwd are passed to the target's upstream CompilerHost constructor through shimcompiler.NewHost with the matching bundled-library location.
// @evidence contracts/common.md#clear-and-simple-design Host construction stays in one adapter used by initial and incremental program creation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The supported CompilerHost constructor owns behavior without an injected foreign-method replacement.
// @evidence contracts/common.md#meaningful-documentation Native prose names each target's use of cwd and bundled library lookup under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation The host uses the supplied filesystem's native capabilities and upstream path handling rather than hardcoded OS path rules.
// @evidence contracts/performance.md#bound-retention-and-release-resources The new host transfers its cwd/library strings and supplied FS reference to the caller; keeping it reachable also keeps that FS stack and its caches reachable. The factory adds no separate host cache, handle or release operation.
// @evidence contracts/performance.md#efficient-algorithms Host allocation initializes fixed fields; embedded library location is a constant, while first noembed location initialization can query executable/realpath/library metadata under the native provider's once cache. This constructor does not parse source files, but delegated location work is not universally a fixed field assignment.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each returned host retains its supplied cwd/FS without a driver-owned cache or request coordinator; the native library provider owns any process-wide location sharing.
func DefaultHost(cwd string, fs vfs.FS) shimcompiler.CompilerHost {
  return wrappedHost(cwd, shimcompiler.NewHost(shimtspath.RootedDirectoryPath(cwd), fs, shimtspath.RootedDirectoryPath(bundled.LibPath())))
}

// wrappedHost returns host, or what the tests of this module make of it.
func wrappedHost(cwd string, host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
  return compilerhost.Wrapped(cwd, host).(shimcompiler.CompilerHost)
}

// Count below both lending and sharing. Comparing final trees misses work
// during rebuilds and counts another project's cached trees as parses (#2186).
type countingHost struct {
  shimcompiler.CompilerHost
  parses *atomic.Int64
}

func countSourceLoads(host shimcompiler.CompilerHost, parses *atomic.Int64) shimcompiler.CompilerHost {
  if parses == nil {
    return host
  }
  return &countingHost{CompilerHost: host, parses: parses}
}

func (h *countingHost) GetSourceFile(opts ast.SourceFileParseOptions) *ast.SourceFile {
  file := h.CompilerHost.GetSourceFile(opts)
  if file != nil {
    h.parses.Add(1)
  }
  return file
}

// projectHost is DefaultHost for a Program built from a parsed project: hosts
// transforms the project's content-mapped files through its content mappers. A nil hosts yields DefaultHost's host.
func projectHost(hosts *shimcompiler.ProjectHosts, cwd string, fs vfs.FS) shimcompiler.CompilerHost {
  return wrappedHost(cwd, hosts.Host(shimtspath.RootedDirectoryPath(cwd), fs, shimtspath.RootedDirectoryPath(bundled.LibPath())))
}
