//go:build unix

package configevaluations

import "syscall"

// A pipe can replace a regular file between Stat and OpenFile (#3395).
const inputOpenFlags = syscall.O_NONBLOCK
