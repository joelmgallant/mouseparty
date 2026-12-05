package main

import (
	"fmt"
	"net"
	"strings"
	"testing"
)

// Another program on 127.0.0.1 at the site's port (a local dev server, say) is where the
// tunnel's link would go, not the site: macOS lets the site listen on every address
// beside it, and the more specific listener takes loopback's connections. So taking the
// site's port fails then, saying whose it is, in the app's way and the site's own.
func TestSitePortRefusedWhileLoopbackIsAnothers(t *testing.T) {
	port := freePort()
	other, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()

	if l, err := takeSitePort(port); err == nil {
		l.Close()
		t.Error("the site's port was taken while another program answers on 127.0.0.1")
	} else if !strings.Contains(err.Error(), "127.0.0.1") {
		t.Errorf("the refusal doesn't say where: %v", err)
	}

	h := &Host{HTTPPort: port, urls: map[string]string{}}
	if err := h.startWeb(); err == nil {
		t.Error("the site started while another program answers on 127.0.0.1")
	} else if !strings.Contains(err.Error(), "127.0.0.1") {
		t.Errorf("the refusal doesn't say where: %v", err)
	}

	other.Close()
	l, err := takeSitePort(port)
	if err != nil {
		t.Fatal("the port, free again, wasn't taken:", err)
	}
	l.Close()
}
