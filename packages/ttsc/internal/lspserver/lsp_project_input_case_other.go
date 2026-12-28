//go:build !windows && !darwin

package lspserver

// projectInputDirectoryIgnoresCase is nil because names differ by letter case.
var projectInputDirectoryIgnoresCase func(directory string) (ignored, known bool)
