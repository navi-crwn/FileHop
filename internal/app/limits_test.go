package app

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestLimitKeyCountsIPv6PerHome(t *testing.T) {
	for in, want := range map[string]string{
		"203.0.113.9":                 "203.0.113.9",
		"::ffff:203.0.113.9":          "203.0.113.9",
		"::ffff:cb00:7109":            "203.0.113.9",
		"2001:db8:1:2::1":             "2001:db8:1:2::/64",
		"2001:DB8:1:2:ffff:1:2:3":     "2001:db8:1:2::/64",
		"2001:db8:1:3::1":             "2001:db8:1:3::/64",
		"fe80::1%eth0":                "fe80::/64",
		"":                            "",
		"not an address, as received": "not an address, as received",
	} {
		if got := limitKey(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

func from(t *testing.T, method, u, ip string, h ...string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(method, u, nil)
	req.Header.Set("X-Forwarded-For", ip)
	for i := 0; i+1 < len(h); i += 2 {
		req.Header.Set(h[i], h[i+1])
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res
}

func wantRetry(t *testing.T, res *http.Response, most int) {
	t.Helper()
	n, err := strconv.Atoi(res.Header.Get("Retry-After"))
	if res.StatusCode != http.StatusTooManyRequests || err != nil || n < 1 || n > most {
		t.Fatalf("want 429 with Retry-After 1..%d, got %d %q", most, res.StatusCode, res.Header.Get("Retry-After"))
	}
}

func TestEveryLimitedRouteCountsAHomeAsOneAndSaysWhenToRetry(t *testing.T) {
	a, srv := newTestApp(t, true)
	a.cfg.TrustProxy = true
	for _, c := range []struct {
		name, method, path string
		limit, most        int
	}{
		{"rooms", "POST", "/api/send/room", sendMakePerHr, 3600},
		{"sockets", "GET", "/api/send/signal", sendUpgrades, 60},
		{"sign-out", "POST", "/api/v1/logout", logoutPerMin, 60},
		{"unsigned hop calls", "POST", "/hop/events", hopBadPerMin, 60},
	} {
		t.Run(c.name, func(t *testing.T) {
			for i := 0; i < c.limit; i++ { // a new address of the same /64 every time
				if res := from(t, c.method, srv.URL+c.path, fmt.Sprintf("2001:db8:0:1::%x", i+1)); res.StatusCode == http.StatusTooManyRequests {
					t.Fatalf("call %d is within the limit", i)
				}
			}
			wantRetry(t, from(t, c.method, srv.URL+c.path, "2001:db8:0:1:abcd::1"), c.most)
			if res := from(t, c.method, srv.URL+c.path, "2001:db8:0:2::1"); res.StatusCode == http.StatusTooManyRequests {
				t.Fatal("the neighbours have their own allowance")
			}
		})
	}
	// the hub is not held up by somebody else's bad signatures, nor by its own number of good ones
	for i := 0; i < hopBadPerMin+5; i++ {
		res := signed(t, srv, "helink", "GET", "/hop/health", nil)
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("signed call %d: %d", i, res.StatusCode)
		}
	}
}

func dialFrom(t *testing.T, base, ip string) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, res, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(base, "http")+"/api/send/signal",
		&websocket.DialOptions{HTTPHeader: http.Header{"X-Forwarded-For": {ip}}})
	if err == nil {
		t.Cleanup(func() { c.CloseNow() })
	}
	return c, res, err
}

// Two people in one home: one address (IPv4) or one /64 for both. They pair, more than once, inside the limits.
func TestTwoPeopleInOneHomeCanSendToEachOther(t *testing.T) {
	for _, home := range [][2]string{{"203.0.113.9", "203.0.113.9"}, {"2001:db8:0:1::a", "2001:db8:0:1::b"}} {
		a, srv := newTestApp(t, false)
		a.cfg.TrustProxy = true
		for i := 0; i < sendMakePerHr; i++ {
			code := newCode(t, srv.URL) // from 127.0.0.1
			one, _, err := dialFrom(t, srv.URL, home[0])
			if err != nil {
				t.Fatal(err)
			}
			wsSend(t, one, map[string]any{"t": "join", "code": code})
			if m := wsRead(t, one); m["t"] != "hello" {
				t.Fatalf("%v", m)
			}
			two, _, err := dialFrom(t, srv.URL, home[1])
			if err != nil {
				t.Fatal(err)
			}
			wsSend(t, two, map[string]any{"t": "join", "code": code})
			if m := wsRead(t, two); m["t"] != "hello" || len(m["peers"].([]any)) != 1 {
				t.Fatalf("pairing %d of %v: %v", i, home, m)
			}
			one.CloseNow()
			two.CloseNow()
		}
	}
}

// A page that opens too many sockets is told so (a refused upgrade looks like a lost connection to it).
func TestSocketsPastTheLimitCloseWithACodeFirst(t *testing.T) {
	a, srv := newTestApp(t, false)
	a.cfg.TrustProxy = true
	for i := 0; i < sendUpgrades; i++ {
		c, _, err := dialFrom(t, srv.URL, "203.0.113.5")
		if err != nil {
			t.Fatal(err)
		}
		c.CloseNow()
	}
	for i := 0; i < sendUpgrades; i++ {
		c, _, err := dialFrom(t, srv.URL, "203.0.113.5")
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_, _, err = c.Read(ctx)
		cancel()
		if websocket.CloseStatus(err) != 4429 {
			t.Fatalf("socket %d past the limit: %v", i, err)
		}
	}
	_, res, err := dialFrom(t, srv.URL, "203.0.113.5")
	if err == nil {
		t.Fatal("far past the limit the upgrade itself is refused")
	}
	wantRetry(t, res, 60)
}

func TestOldWindowsAreDroppedWithoutSend(t *testing.T) {
	var h sendHub
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	h.now = func() time.Time { return now }
	for i := 0; i < 100; i++ {
		h.allow("lo"+strconv.Itoa(i), 1, time.Minute)
	}
	now = now.Add(2 * time.Hour)
	h.allow("lo-new", 1, time.Minute)
	if len(h.win) != 1 {
		t.Fatalf("%d windows kept", len(h.win))
	}
}
