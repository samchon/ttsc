//go:build !windows

package configevaluations

// shareWitness is asked on Windows only, where a drive can stand for a share.
func shareWitness(physical string) string { return physical }
