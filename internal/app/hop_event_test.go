package app

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/navi-crwn/FileHop/internal/db"
)

// eventSender posts signed account events the way the hub does and returns the data of the answer.
func eventSender(t *testing.T, base string) func(id, typ, at, data string) map[string]any {
	return func(id, typ, at, data string) map[string]any {
		t.Helper()
		when := ""
		if at != "" {
			when = `"at":"` + at + `",`
		}
		res := signedTo(t, base, `{"id":"`+id+`","type":"`+typ+`",`+when+`"data":`+data+`}`)
		if res.StatusCode != http.StatusOK {
			t.Fatalf("%s %s answered %d", typ, id, res.StatusCode)
		}
		return decode(t, res)["data"].(map[string]any)
	}
}

func signedTo(t *testing.T, base, body string) *http.Response {
	t.Helper()
	return signedURL(t, base, "helink", "POST", "/hop/events", []byte(body))
}

func ago(d time.Duration) string { return time.Now().Add(-d).Format(time.RFC3339) }

func statusOf(t *testing.T, a *App, sub string) string {
	t.Helper()
	u, err := a.db.UserBySub(sub)
	if err != nil {
		t.Fatal(err)
	}
	return u.Status
}

// The app was down: "active" arrives first, the older "suspended" is retried after it.
func TestALateSuspensionDoesNotBeatTheNewerActive(t *testing.T) {
	a, srv := newTestApp(t, true)
	c := noRedirect()
	signIn(t, c, srv.URL, "42", "Budi", "j1", "/").Body.Close()
	send := eventSender(t, srv.URL)
	// the sign-in above is the newest thing known, so these are from after it
	in := func(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }
	send("s1", "account.status", in(10*time.Minute), `{"sub":"42","status":"suspended"}`)
	if statusOf(t, a, "42") != db.StatusSuspended || meName(t, c, srv.URL) != nil {
		t.Fatal("a newer suspension applies and ends the sessions")
	}
	send("a1", "account.status", in(20*time.Minute), `{"sub":"42","status":"active"}`)
	// the same moment written with another offset is still older
	late := time.Now().Add(15 * time.Minute).In(time.FixedZone("WIB", 7*3600)).Format(time.RFC3339)
	if r := send("s0", "account.status", late, `{"sub":"42","status":"suspended"}`); r["ignored"] != true {
		t.Fatalf("an older status is acknowledged and ignored: %v", r)
	}
	if got := statusOf(t, a, "42"); got != db.StatusActive {
		t.Fatalf("status %s after a late suspension", got)
	}
	if r := send("s0", "account.status", late, `{"sub":"42","status":"suspended"}`); r["duplicate"] != true {
		t.Fatalf("the retry of a handled event: %v", r)
	}
}

func TestAnOlderSuspensionDoesNotEndNewerSessions(t *testing.T) {
	a, srv := newTestApp(t, true)
	c := noRedirect()
	signIn(t, c, srv.URL, "42", "Budi", "j1", "/").Body.Close()
	eventSender(t, srv.URL)("s1", "account.status", ago(time.Hour), `{"sub":"42","status":"suspended"}`)
	if statusOf(t, a, "42") != db.StatusActive || meName(t, c, srv.URL) != "Budi" {
		t.Fatal("a suspension from before the sign-in must change nothing")
	}
}

func TestSigningInRepairsAMissedActive(t *testing.T) {
	a, srv := newTestApp(t, true)
	signIn(t, noRedirect(), srv.URL, "42", "Budi", "j1", "/").Body.Close()
	if _, err := a.db.SignIn("43", "x@example.org", "Old row", db.StatusSuspended, 0); err != nil { // as an older release left it
		t.Fatal(err)
	}
	send := eventSender(t, srv.URL)
	send("s1", "account.status", "", `{"sub":"42","status":"suspended"}`) // a hub that sends no time: applied as before
	for _, sub := range []string{"42", "43"} {
		if statusOf(t, a, sub) != db.StatusSuspended {
			t.Fatal("not suspended")
		}
		res := signIn(t, noRedirect(), srv.URL, sub, "Budi", "again-"+sub, "/")
		if loc := res.Header.Get("Location"); strings.Contains(loc, "auth=") {
			t.Fatalf("%s: a fresh ticket that says active must let the person in, got %s", sub, loc)
		}
		if statusOf(t, a, sub) != db.StatusActive {
			t.Fatal("the ticket's status is stored")
		}
	}
}

// A ticket made before the suspension is still unspent when the suspension arrives.
func TestATicketFromBeforeTheSuspensionIsRefused(t *testing.T) {
	a, srv := newTestApp(t, true)
	signIn(t, noRedirect(), srv.URL, "42", "Budi", "j1", "/").Body.Close()
	c := noRedirect()
	loc, _ := url.Parse(mustGet(t, c, srv.URL+"/auth/sso").Header.Get("Location"))
	now := time.Now().Unix()
	tk := ticket(t, map[string]any{"sub": "42", "aud": "filehop", "email": "b@example.org", "name": "Budi", "status": "active",
		"state": loc.Query().Get("state"), "iat": now - 60, "exp": now + 60, "jti": "j2", "v": 2})
	eventSender(t, srv.URL)("s1", "account.status", ago(-time.Second), `{"sub":"42","status":"suspended"}`)
	res := mustGet(t, c, srv.URL+"/auth/sso/callback?ticket="+url.QueryEscape(tk))
	if res.Header.Get("Location") != "/?auth=suspended" || statusOf(t, a, "42") != db.StatusSuspended {
		t.Fatalf("got %s, status %s", res.Header.Get("Location"), statusOf(t, a, "42"))
	}
}

func TestProfileEventsKeepTheirOrderAndNeverTouchTheStatus(t *testing.T) {
	a, srv := newTestApp(t, true)
	signIn(t, noRedirect(), srv.URL, "42", "Budi", "j1", "/").Body.Close()
	send := eventSender(t, srv.URL)
	in := func(d time.Duration) string { return time.Now().Add(d).Format(time.RFC3339) }
	send("s1", "account.status", in(time.Minute), `{"sub":"42","status":"suspended"}`)
	send("p2", "profile.updated", in(3*time.Minute), `{"sub":"42","name":"Newest","email":"new@example.org","status":"active"}`)
	if r := send("p1", "profile.updated", in(2*time.Minute), `{"sub":"42","name":"Older","email":"old@example.org","status":"active"}`); r["ignored"] != true {
		t.Fatalf("older profile: %v", r)
	}
	u, _ := a.db.UserBySub("42")
	if u.Name != "Newest" || u.Email != "new@example.org" || u.Status != db.StatusSuspended {
		t.Fatalf("got %+v", u)
	}
	// a status and a profile are counted apart: a status older than the profile still applies
	send("a1", "account.status", in(2*time.Minute), `{"sub":"42","status":"active"}`)
	if statusOf(t, a, "42") != db.StatusActive {
		t.Fatal("the status has its own order")
	}
}

func TestDeletedRevokedAndUnknownEvents(t *testing.T) {
	a, srv := newTestApp(t, true)
	c := noRedirect()
	signIn(t, c, srv.URL, "42", "Budi", "j1", "/").Body.Close()
	send := eventSender(t, srv.URL)
	for _, typ := range []string{"api_tokens.revoked", "something.new"} {
		if r := send("u-"+typ, typ, ago(0), `{"sub":"42","hop_id":"42","token_hashes":[]}`); r["ignored"] != true {
			t.Fatalf("%s: %v", typ, r)
		}
	}
	if meName(t, c, srv.URL) != "Budi" {
		t.Fatal("an event FileHop does not know changes nothing")
	}
	if r := send("r1", "session.revoked", ago(0), `{"sub":"42"}`); r["sessions"] != float64(1) || meName(t, c, srv.URL) != nil {
		t.Fatalf("session.revoked: %v", r)
	}
	signIn(t, c, srv.URL, "42", "Budi", "j2", "/").Body.Close()
	// a deletion applies whatever its time, and takes the sessions with it
	send("d1", "account.deleted", ago(48*time.Hour), `{"sub":"42"}`)
	if _, err := a.db.UserBySub("42"); err != db.ErrNotFound {
		t.Fatalf("still there: %v", err)
	}
	if s, _ := a.db.Stats(); s.Sessions != 0 || meName(t, c, srv.URL) != nil {
		t.Fatal("a session outlived the account")
	}
	for _, typ := range []string{"account.deleted", "session.revoked", "account.status", "profile.updated"} {
		if r := send("n-"+typ, typ, ago(0), `{"sub":"42","status":"active"}`); r["ignored"] != true {
			t.Fatalf("%s for an account that is not here: %v", typ, r)
		}
	}
}

// A database that fails answers 5xx, so the hub tries again (that nothing is stored: db.TestApplyEvent...).
func TestAFailedEventIsAServerError(t *testing.T) {
	a, srv := newTestApp(t, true)
	a.db.Close()
	res := signedTo(t, srv.URL, `{"id":"s1","type":"account.status","data":{"sub":"42","status":"suspended"}}`)
	res.Body.Close()
	if res.StatusCode != http.StatusInternalServerError {
		t.Fatalf("got %d", res.StatusCode)
	}
}
