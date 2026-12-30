// Package pathidentity decides when two spellings name one place, and which
// paths from outside the compiler can follow.
//
// The letter case that a file system tells apart is an argument here. Go's
// filepath.Rel takes it from the operating system, which is wrong for a
// case-sensitive folder of Windows and for most volumes of a Mac.
package pathidentity

import (
  "fmt"
  "net/url"
  "os"
  "path/filepath"
  "strings"

  "github.com/microsoft/typescript-go/shim/tspath"
)

const separator = string(filepath.Separator)

// Rooted gives an absolute path from outside, such as an argument, a variable
// or an address of an editor, the rooted form of the compiler.
//
// The system and the compiler answer differently for some paths. Windows takes
// any character for a drive, such as `1:\x`, and the compiler only a letter. The
// compiler takes `\x`, whose drive Windows leaves open. Such a path is an error,
// as a relative or an empty one is. The compiler's own constructors panic then.
//
// @evidence contracts/common.md#principled-implementation A path passes when the system calls it absolute and the compiler finds its root, so both name the same place.
// @evidence contracts/common.md#clear-and-simple-design Every private channel and option asks this one operation instead of choosing one of the two answers, and so does an address before it reaches the compiler.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is completed or guessed for a path without a root. It is refused with its text.
// @evidence contracts/common.md#meaningful-documentation The comment names the paths on which the system and the compiler disagree.
// @evidence contracts/portability.md#os-neutral-implementation The absolute form is that of the running system, and the root is that of the compiler.
// @evidence contracts/performance.md#efficient-algorithms One scan of the text and no file system query.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The conversion costs less than a lookup of its answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Rooted(path string) (tspath.RootedPath, error) {
  rooted, ok := tspath.TryRootedPathFromAbsolute(path)
  if !ok || !filepath.IsAbs(path) {
    return "", fmt.Errorf("no absolute path: %q", path)
  }
  return rooted, nil
}

// FromURI returns the absolute native path that a file address names.
//
// The host of an address names a share. RFC 8089 gives `localhost` the meaning
// of no host. An address of another scheme and one without a path name no file.
//
// The path can lack a root of the compiler, as `1:\x` does. An editor may hold
// such a document open, and its questions have an answer: no Program knows the
// file (#3822). Only a caller that hands the path to the compiler asks Rooted.
//
// @evidence contracts/common.md#principled-implementation net/url decodes the address once, so an escaped percent sign stays a character of the name.
// @evidence contracts/common.md#clear-and-simple-design The language server and the lint host read the addresses of one editor by one rule.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An address without a file is an error and never the working directory.
// @evidence contracts/common.md#meaningful-documentation The comment states what a host means, which addresses are refused and what the path does not promise.
// @evidence contracts/portability.md#os-neutral-implementation The slash before a drive is dropped on Windows alone, where a path cannot begin with it. A drive without a path is its root and not its working directory.
// @evidence contracts/performance.md#efficient-algorithms One scan of the address and no file system query.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The conversion costs less than a lookup of its answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func FromURI(uri string) (string, error) {
  return fromURI(uri, os.PathSeparator, filepath.Abs)
}

func fromURI(uri string, sep byte, toAbs func(string) (string, error)) (string, error) {
  parsed, err := url.Parse(uri)
  if err != nil {
    return "", fmt.Errorf("invalid file URI %q: %w", uri, err)
  }
  if parsed.Scheme != "file" {
    return "", fmt.Errorf("expected file URI, got %q", uri)
  }
  path := parsed.Path
  if path == "" {
    return "", fmt.Errorf("empty file URI path: %q", uri)
  }
  if parsed.Host != "" && !strings.EqualFold(parsed.Host, "localhost") {
    path = "//" + parsed.Host + path
  }
  if sep == '\\' && len(path) >= 3 && path[0] == '/' && path[2] == ':' {
    path = path[1:]
    if len(path) == 2 {
      path += "/"
    }
  }
  absolute, err := toAbs(path)
  if err != nil {
    return "", fmt.Errorf("file URI %q: %w", uri, err)
  }
  return absolute, nil
}

// CompilerKey returns the text under which the compiler's file system holds one
// answer for path. Two paths share it exactly if the compiler takes them for one
// file. It resolves no link.
//
// @evidence contracts/common.md#principled-implementation The compiler's own normalization and its own case folding make the key, so an answer is found under each spelling that the compiler uses.
// @evidence contracts/common.md#clear-and-simple-design One composition replaces a copy at every record of the compiler's answers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts strings.ToLower folds a letter that the compiler keeps, such as the dotted capital I, and is not used.
// @evidence contracts/common.md#meaningful-documentation The comment states when two paths share a key and that links stay.
// @evidence contracts/portability.md#os-neutral-implementation The policy is that of the Program's file system, given by the caller and not taken from the system's name.
// @evidence contracts/performance.md#efficient-algorithms Two scans of the text. A normalized path in lower case is returned without a copy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller holds the key with the answer it stands for.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func CompilerKey(path string, policy tspath.CaseSensitivity) string {
  return tspath.Canonicalize(policy, tspath.NormalizePath(path))
}

// Relative returns what path adds to directory, in the native form: `.` for the
// directory itself, and false for a path that lies elsewhere. It asks no file
// system, so the caller resolves links first where they matter.
//
// Two paths are compared name by name. A folder `..x` therefore lies inside,
// and so does no sibling whose name only begins like the directory.
//
// @evidence contracts/common.md#principled-implementation Containment is equality of the leading names under the given policy, folded as the compiler folds them.
// @evidence contracts/common.md#clear-and-simple-design One walk over the names of both paths answers containment and the rest together.
// @evidence contracts/common.md#prohibited-implementation-shortcuts filepath.Rel decides the letter case by the operating system, and a prefix of the text takes a sibling for a child. Neither is used.
// @evidence contracts/common.md#meaningful-documentation The comment states the answer for the directory itself, for a path elsewhere and for links.
// @evidence contracts/portability.md#os-neutral-implementation Volumes and separators are those of the running system. A volume has no letter case on any of them. A path that begins at a root of its volume passes without a volume too.
// @evidence contracts/performance.md#efficient-algorithms One walk over the names of directory. Equal names are not folded, and the rest is a part of path without a copy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The comparison costs less than a lookup of its answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Relative(directory, path string, caseSensitive bool) (string, bool) {
  volume, above, ok := split(directory)
  other, rest, rooted := split(path)
  if !ok || !rooted || !strings.EqualFold(volume, other) {
    return "", false
  }
  for above != "" {
    var name, found string
    name, above, _ = strings.Cut(above, separator)
    found, rest, _ = strings.Cut(rest, separator)
    if name != found && (caseSensitive || fold(name, false) != fold(found, false)) {
      return "", false
    }
  }
  if rest == "" {
    return ".", true
  }
  return rest, true
}

// Inside reports whether path is directory or lies below it, as Relative does.
//
// @evidence contracts/common.md#principled-implementation The answer is that of Relative.
// @evidence contracts/common.md#clear-and-simple-design Callers that need no relative path ask the question by its name.
// @evidence contracts/common.md#prohibited-implementation-shortcuts It has no rule of its own that could differ from Relative.
// @evidence contracts/common.md#meaningful-documentation The sentence states that the directory itself counts.
// @evidence contracts/portability.md#os-neutral-implementation The case policy is an argument, as in Relative.
// @evidence contracts/performance.md#efficient-algorithms One walk over the names of directory.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The comparison costs less than a lookup of its answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Inside(directory, path string, caseSensitive bool) bool {
  _, inside := Relative(directory, path, caseSensitive)
  return inside
}

// SystemRelative returns Relative for a caller that knows no file system, such as
// one that only spells a key. Names differ by letter case everywhere but on
// Windows, as filepath.Rel has it. A caller with the policy of a file system
// asks Relative.
//
// @evidence contracts/common.md#principled-implementation The answer is that of Relative under the letter case that filepath.Rel gives the running system.
// @evidence contracts/common.md#clear-and-simple-design The assumption about the system stands here once and not at each caller.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No caller tests the result for a leading `..`, which takes a folder `..x` for one outside.
// @evidence contracts/common.md#meaningful-documentation The comment states the assumption and who must not rely on it.
// @evidence contracts/portability.md#os-neutral-implementation A Mac volume that ignores the letter case is told apart here all the same, which the comment sends to Relative.
// @evidence contracts/performance.md#efficient-algorithms One walk over the names of directory.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The comparison costs less than a lookup of its answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func SystemRelative(directory, path string) (string, bool) {
  return Relative(directory, path, filepath.Separator == '/')
}

// split returns the volume of path and its names below the root, or false for a
// path that does not begin at a root.
func split(path string) (volume, names string, rooted bool) {
  cleaned := filepath.Clean(path)
  volume = filepath.VolumeName(cleaned)
  names, rooted = strings.CutPrefix(cleaned[len(volume):], separator)
  // The root of a share has no separator behind its volume.
  return volume, names, rooted || filepath.IsAbs(cleaned)
}

func fold(text string, caseSensitive bool) string {
  if caseSensitive {
    return text
  }
  return tspath.ToFileNameLowerCase(text)
}
