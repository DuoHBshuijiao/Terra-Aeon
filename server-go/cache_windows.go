package main

import (
	"os"
	"syscall"
	"unsafe"
)

var (
	cacheKernel32  = syscall.NewLazyDLL("kernel32.dll")
	cacheDiskSpace = cacheKernel32.NewProc("GetDiskFreeSpaceExW")
	cacheMemory    = cacheKernel32.NewProc("GlobalMemoryStatusEx")
)

func cacheIsLink(info os.FileInfo) bool {
	// 也拒绝目录联接点，避免缓存清理跨出数据根目录。
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return !ok || data.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

func cacheFreeBytes(path string) int64 {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return 0
	}
	var available uint64
	ok, _, _ := cacheDiskSpace.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(&available)), 0, 0)
	if ok == 0 {
		return 0
	}
	return int64(available)
}

func cacheMemoryStats() cacheMemoryInfo {
	// MEMORYSTATUSEX 的字段顺序与 Win32 ABI 一致。
	var state struct {
		Length, Load                                     uint32
		TotalPhys, AvailPhys                             uint64
		TotalPageFile, AvailPageFile                     uint64
		TotalVirtual, AvailVirtual, AvailExtendedVirtual uint64
	}
	state.Length = uint32(unsafe.Sizeof(state))
	ok, _, _ := cacheMemory.Call(uintptr(unsafe.Pointer(&state)))
	if ok == 0 {
		return cacheMemoryInfo{}
	}
	return cacheMemoryInfo{state.TotalPhys, state.AvailPhys}
}
