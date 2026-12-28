package app

import (
	"net/http"
	"net/netip"
	"strconv"
	"time"
)

// Limits of the routes that write something or hold a connection. The windows live in memory (sendHub.win).
// Limits per person: "Save to PixelHop" (pixelhop.go). Limits per address, all through limitKey: rooms, wrong
// codes and sockets of /send (send.go), and the ones here. /auth/sso/callback needs none of its own: it stores
// a session only for a ticket the hub signed, and each ticket works once.
const (
	logoutPerMin  = 60   // sign-outs from one address
	hopBadPerMin  = 120  // signed calls from one address that turn out not to be valid, or are still being checked
	hopCallsPerMn = 1200 // valid signed calls from one app (the hub sends events, Imperium reads)
)

// limitKey is what an address is counted under. A home or a phone gets a whole IPv6 /64, 2^64 addresses it can
// switch between at will, so IPv6 counts per /64; IPv4 counts whole, also when it is written as ::ffff:1.2.3.4.
func limitKey(addr string) string {
	ip, err := netip.ParseAddr(addr)
	if err != nil {
		return addr
	}
	ip = ip.Unmap().WithZone("")
	if ip.Is4() {
		return ip.String()
	}
	p, _ := ip.Prefix(64)
	return p.String()
}

// limitKey is the key of the visitor behind a request.
func (a *App) limitKey(r *http.Request) string { return limitKey(a.clientIP(r)) }

// retryIn is how many seconds are left of key's window: when a refused caller may try again.
func (h *sendHub) retryIn(key string, every time.Duration) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	left := every
	if w := h.win[key]; w != nil {
		left = every - h.clock().Sub(w.start)
	}
	return max(1, int((left+time.Second-1)/time.Second))
}

// within counts one call for key. Past the limit it sets Retry-After and returns false; the caller then
// answers 429 in the shape its route uses.
func (a *App) within(w http.ResponseWriter, key string, limit int, every time.Duration) bool {
	if a.send.allow(key, limit, every) {
		return true
	}
	w.Header().Set("Retry-After", strconv.Itoa(a.send.retryIn(key, every)))
	return false
}
