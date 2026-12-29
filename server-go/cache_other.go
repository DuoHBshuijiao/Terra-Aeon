//go:build !windows

package main

import "os"

// 共享源码校验环境不依赖 Windows API。未知容量由调用方识别为 -1。
func cacheFreeBytes(string) int64       { return -1 }
func cacheMemoryStats() cacheMemoryInfo { return cacheMemoryInfo{} }
func cacheIsLink(info os.FileInfo) bool { return info.Mode()&os.ModeSymlink != 0 }
