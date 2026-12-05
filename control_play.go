package main

import (
	"path/filepath"
	"slices"
)

// playMode: how a play another program asked for (control.go) ends; "" for any other play
type playMode string

const (
	playLoop playMode = "loop" // round and round until something else plays, or Stop
	playOnce playMode = "once" // to its end, then the party goes quiet
)

// controlResult: what the control server answers: an HTTP status and "playing",
// "starting", "stopped" or why not
type controlResult struct {
	Status int
	Text   string
}

// controlPlayItem plays it at once, from its start, with no countdown, looping or once: the
// row with its path, added at the end of the list when there's none. Not hosting, or hosting still
// starting (the link pending, as the window's Play waits), hosting starts and hostReady plays it,
// the latest request winning. On the app's goroutine.
func (a *App) controlPlayItem(it *Item, loop bool) controlResult {
	if a.closing.Load() {
		return controlResult{503, "Mouse Party is quitting"}
	}
	if a.locked {
		return controlResult{423, "the party is locked: open it with its passcode first"}
	}
	path := filepath.Clean(it.Path)
	i := slices.IndexFunc(a.cfg.Queue, func(row *Item) bool { return filepath.Clean(row.Path) == path })
	if i < 0 {
		if off(it) {
			return controlResult{404, "that file can't play: " + filepath.Base(path)}
		}
		i = len(a.cfg.Queue)
		a.editQueue(func(q []*Item) []*Item { return append(q, it) }, nil)
	}
	if off(a.cfg.Queue[i]) {
		return controlResult{404, "that file can't play now: " + filepath.Base(path)}
	}
	a.nextMode, a.nextModePath = playOnce, a.cfg.Queue[i].Path // play() takes it up when the row starts
	if loop {
		a.nextMode = playLoop
	}
	if a.host == nil || !a.host.Running() || a.hostStarting {
		a.waitingPath = a.nextModePath
		a.hostStart()
		if a.hostFailed != "" {
			a.waitingPath, a.nextMode, a.nextModePath = "", "", ""
			return controlResult{503, a.hostFailed}
		}
		return controlResult{202, "starting"}
	}
	a.playing = true
	if a.phase != "" { // streaming, or stopping: finished plays it, from the top
		a.jumpTo, a.seekTo = i, nil
		a.player.Stop()
	} else {
		a.play(i)
	}
	return controlResult{200, "playing"}
}

// controlStop: the control server's /stop, as the Stop button's. On the app's goroutine.
func (a *App) controlStop() controlResult {
	a.waitingPath = ""
	if a.playing {
		a.stop()
	} else if !a.player.Running() {
		a.mode, a.nextMode, a.nextModePath = "", "", ""
	}
	return controlResult{200, "stopped"}
}
