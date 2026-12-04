// The Windows build appends a ZIP containing node.exe, app.zip and the runtime licenses.
package main

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
)

var bundleID string

func runtimeDir(executable string) (string, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	parent := filepath.Join(cache, "Pi Desk", "runtime")
	target := filepath.Join(parent, bundleID)
	if bundleID == "" {
		return "", errors.New("use npm run pack:win to build Pi Desk")
	}
	if info, err := os.Stat(target); err == nil && info.IsDir() {
		return target, nil
	}
	if err := os.MkdirAll(parent, 0755); err != nil {
		return "", err
	}
	staging, err := os.MkdirTemp(parent, ".install-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(staging)
	archive, err := zip.OpenReader(executable)
	if err != nil {
		return "", err
	}
	defer archive.Close()
	for _, name := range []string{"node.exe", "app.zip", "LICENSE.txt"} {
		src, err := archive.Open(name)
		if err != nil {
			return "", err
		}
		dst, err := os.Create(filepath.Join(staging, name))
		if err != nil {
			src.Close()
			return "", err
		}
		_, copyErr := io.Copy(dst, src)
		err = errors.Join(copyErr, dst.Close(), src.Close())
		if err != nil {
			return "", err
		}
	}
	if err := os.Rename(staging, target); err != nil {
		// A concurrent first launch may already have published the complete directory.
		if info, statErr := os.Stat(target); statErr != nil || !info.IsDir() {
			return "", err
		}
	}
	return target, nil
}

func run() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	dir, err := runtimeDir(self)
	if err != nil {
		return err
	}
	if err := os.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH")); err != nil {
		return err
	}
	args := append([]string{"--experimental-vfs", "--vfs-load=" + filepath.Join(dir, "app.zip"), "--"}, os.Args[1:]...)
	cmd := exec.Command(filepath.Join(dir, "node.exe"), args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run()
}

func main() {
	if err := run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			os.Exit(exit.ExitCode())
		}
		fmt.Fprintln(os.Stderr, "Pi Desk:", err)
		os.Exit(1)
	}
}
