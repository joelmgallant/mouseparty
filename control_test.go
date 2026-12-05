package main

import (
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
)

// A loop play's file repeats inside one ffmpeg run (no stand-by card at the seam), and a
// song isn't cut at its length then; a plain play is as before
func TestLoopedFileRepeatsInOneRun(t *testing.T) {
	ffmpeg := findTool("ffmpeg")
	if ffmpeg == "" {
		t.Skip("needs ffmpeg")
	}
	song := filepath.Join(t.TempDir(), "song.mka")
	if out, err := exec.Command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=2", "-c:a", "libopus", "-f", "matroska", song).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	o := StreamOpts{URL: "rtsp://127.0.0.1:1/live", Bitrate: "2500k", Preset: "veryfast", Loop: true}
	args, temps := movieCommand(song, 0, 2, 0, 0, Burn{TextTrack: -1, ImageTrack: -1}, o)
	removeAll(temps)
	i := slices.Index(args, "-i")
	if i < 3 || !slices.Equal(args[i-3:i+2], []string{"-stream_loop", "-1", "-re", "-i", song}) {
		t.Fatalf("not looped before its input: %q", args)
	}
	if slices.Contains(args, "-t") {
		t.Errorf("a looped song is cut at its length: %q", args)
	}

	o.Loop = false
	args, temps = movieCommand(song, 0, 2, 0, 0, Burn{TextTrack: -1, ImageTrack: -1}, o)
	removeAll(temps)
	if slices.Contains(args, "-stream_loop") || !slices.Contains(args, "-t") {
		t.Errorf("a plain play changed: %q", args)
	}
}
