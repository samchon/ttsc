//go:build !linux

package main

func startWatchHeapProfiles(_ []string) func() { return nil }
