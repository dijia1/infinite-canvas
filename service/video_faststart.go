package service

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
)

func frontloadVideoIndex(ctx context.Context, original *os.File, length int64, destination string) (*os.File, error) {
	index, data := mp4IndexAndData(original, length)
	if index < 0 || data < 0 || index < data {
		return original, nil
	}
	cmd := exec.CommandContext(ctx, "qt-faststart", original.Name(), destination)
	// The index mover only needs the two local paths.
	cmd.Env = []string{}
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var failure *exec.ExitError
		if !errors.As(err, &failure) {
			return nil, fmt.Errorf("start qt-faststart: %w", err)
		}
		log.Printf("generated video faststart failed; keeping original MP4: %v", failure)
		return original, nil
	}
	// The tool can exit successfully without producing output for a layout
	// it does not support, for example a trailing box after moov.
	optimized, err := os.Open(destination)
	if errors.Is(err, os.ErrNotExist) {
		log.Print("generated video faststart skipped unsupported MP4 layout")
		return original, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open optimized video: %w", err)
	}
	stat, err := optimized.Stat()
	if err != nil {
		optimized.Close()
		return nil, fmt.Errorf("stat optimized video: %w", err)
	}
	index, data = mp4IndexAndData(optimized, stat.Size())
	if stat.Size() != length || index < 0 || data <= index {
		optimized.Close()
		log.Print("generated video faststart produced an unexpected MP4; keeping original")
		return original, nil
	}
	return optimized, nil
}

// Inspect top-level atom headers only. Media bytes remain on disk.
func mp4IndexAndData(file io.ReaderAt, length int64) (index, data int64) {
	index, data = -1, -1
	var header [8]byte
	var extended [8]byte
	for offset := int64(0); offset < length; {
		if _, err := file.ReadAt(header[:], offset); err != nil {
			return -1, -1
		}
		size := uint64(binary.BigEndian.Uint32(header[:4]))
		headerLength := uint64(len(header))
		if size == 1 {
			if _, err := file.ReadAt(extended[:], offset+int64(headerLength)); err != nil {
				return -1, -1
			}
			size = binary.BigEndian.Uint64(extended[:])
			headerLength += uint64(len(extended))
		} else if size == 0 {
			size = uint64(length - offset)
		}
		if size < headerLength || size > uint64(length-offset) {
			return -1, -1
		}
		switch string(header[4:]) {
		case "moov":
			if index < 0 {
				index = offset
			}
		case "mdat":
			if data < 0 {
				data = offset
			}
		}
		offset += int64(size)
	}
	return index, data
}
