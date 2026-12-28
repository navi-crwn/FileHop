package app

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"slices"
	"time"

	"github.com/navi-crwn/FileHop/internal/db"
	"github.com/navi-crwn/FileHop/internal/hop"
)

// The HOP App Protocol v1 (same wire format as NoteHop and PixelHop): Imperium
// reads health, manifest, stats and users here, and the hub pushes account
// events. Every call is signed with this app's registry secret by one of the
// apps in FILEHOP_HOP_CLIENTS. There is no content to moderate: files never
// reach the server, so the manifest lists no content types.

const hopMaxBody = 1 << 20

type hopHandler func(w http.ResponseWriter, r *http.Request, body []byte)

func (a *App) hopRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /hop/health", a.hop(a.hopHealth))
	m.HandleFunc("GET /hop/manifest", a.hop(a.hopManifest))
	m.HandleFunc("GET /hop/stats", a.hop(a.hopStats))
	m.HandleFunc("GET /hop/users/{sub}", a.hop(a.hopUser))
	m.HandleFunc("POST /hop/users/{sub}/actions", a.hop(a.hopUserAction))
	m.HandleFunc("POST /hop/events", a.hop(a.hopEvent))
	m.HandleFunc("/hop/", a.hop(func(w http.ResponseWriter, r *http.Request, _ []byte) {
		hopFail(w, http.StatusNotFound, "not_found", "no such endpoint")
	}))
}

// hop checks the signature before anything else runs: 404 not_configured
// while sign-in is off, 401 for a bad, stale or replayed signature, 429 past the limits in limits.go. An
// address that keeps sending bad signatures is refused before its body is read; the calls of the hub and
// Imperium come from other addresses and are counted per app, so nobody else can use up their room.
func (a *App) hop(fn hopHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.cfg.SSOEnabled() {
			hopFail(w, http.StatusNotFound, "not_configured", "single sign-on is not configured on this server")
			return
		}
		from := "hb" + a.limitKey(r)
		if !a.within(w, from, hopBadPerMin, time.Minute) {
			hopFail(w, http.StatusTooManyRequests, "rate_limited", "too many refused calls from this address")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, hopMaxBody))
		if err != nil {
			hopFail(w, http.StatusRequestEntityTooLarge, "too_large", "the request body is too large")
			return
		}
		app := r.Header.Get("X-HOP-App")
		if !slices.Contains(a.cfg.HopClients, app) {
			hopFail(w, http.StatusUnauthorized, "bad_signature", "unknown calling app")
			return
		}
		if err := a.nonces.Verify(r, body, app, []string{a.cfg.SSOSecret}, hop.MaxAge); err != nil {
			hopFail(w, http.StatusUnauthorized, err.Error(), "the request signature was refused")
			return
		}
		a.send.release(from) // a valid call is not a refused one
		if !a.within(w, "ha"+app, hopCallsPerMn, time.Minute) {
			hopFail(w, http.StatusTooManyRequests, "rate_limited", "too many calls in a minute")
			return
		}
		fn(w, r, body)
	}
}

func hopOK(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": data})
}

func hopFail(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{"ok": false, "error": code, "message": msg})
}

func hopServerErr(w http.ResponseWriter, what string, err error) {
	log.Printf("hop %s: %v", what, err)
	hopFail(w, http.StatusInternalServerError, "server_error", "something went wrong on the server")
}

func iso(t int64) any {
	if t == 0 {
		return nil
	}
	return time.Unix(t, 0).UTC().Format(time.RFC3339)
}

func (a *App) hopHealth(w http.ResponseWriter, r *http.Request, _ []byte) {
	dbState := "ok"
	checks := []map[string]any{{"name": "db", "ok": true, "detail": "sqlite"}}
	if err := a.db.Ping(); err != nil {
		dbState = "error"
		checks[0] = map[string]any{"name": "db", "ok": false, "detail": err.Error()}
	}
	checks = append(checks,
		map[string]any{"name": "sso", "ok": true, "detail": a.cfg.SSOURL},
		map[string]any{"name": "app", "ok": true, "detail": "browser-only conversion, no uploads"})
	hopOK(w, map[string]any{
		"app": "filehop", "version": a.cfg.Version, "uptime_s": int64(time.Since(a.started).Seconds()),
		"db": dbState, "storage": "none", "sso": "ok", "checks": checks,
	})
}

func (a *App) hopManifest(w http.ResponseWriter, r *http.Request, _ []byte) {
	hopOK(w, map[string]any{
		"app": "filehop", "name": "FileHop", "icon": "file", "base_url": a.cfg.BaseURL,
		"capabilities":  []string{"admin_api", "events", "zero_knowledge"},
		"content_types": []any{},
		"actions":       map[string]any{"user": []string{"revoke_sessions"}},
	})
}

func (a *App) hopStats(w http.ResponseWriter, r *http.Request, _ []byte) {
	s, err := a.db.Stats()
	if err != nil {
		hopServerErr(w, "stats", err)
		return
	}
	hopOK(w, map[string]any{"app": "filehop", "totals": s, "files_stored": 0})
}

func (a *App) hopUser(w http.ResponseWriter, r *http.Request, _ []byte) {
	u, err := a.db.UserBySub(r.PathValue("sub"))
	if errors.Is(err, db.ErrNotFound) {
		hopFail(w, http.StatusNotFound, "not_found", "this account never signed in here")
		return
	}
	if err != nil {
		hopServerErr(w, "user", err)
		return
	}
	hopOK(w, map[string]any{"sub": u.Sub, "id": u.ID, "name": u.Name, "email": u.Email, "status": u.Status,
		"created_at": iso(u.CreatedAt), "last_seen_at": iso(u.SeenAt), "content": map[string]int{}})
}

// hopUserAction runs one of the user actions the manifest lists. Only
// revoke_sessions exists: it signs the person out of every browser here and
// changes nothing else. An unknown action or an account that never signed in
// here is refused without touching anything.
func (a *App) hopUserAction(w http.ResponseWriter, r *http.Request, body []byte) {
	var req struct {
		Action string `json:"action"`
		Reason string `json:"reason"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		hopFail(w, http.StatusBadRequest, "bad_request", "the body must be JSON with an action")
		return
	}
	if req.Action != "revoke_sessions" {
		hopFail(w, http.StatusBadRequest, "unknown_action", "this app has no such action")
		return
	}
	sub := r.PathValue("sub")
	if _, err := a.db.UserBySub(sub); errors.Is(err, db.ErrNotFound) {
		hopFail(w, http.StatusNotFound, "not_found", "this account never signed in here")
		return
	} else if err != nil {
		hopServerErr(w, "action", err)
		return
	}
	n, err := a.db.DeleteSessions(sub)
	if err != nil {
		hopServerErr(w, "action revoke_sessions", err)
		return
	}
	log.Printf("hop action revoke_sessions sub=%s sessions=%d reason=%q", sub, n, clipRunes(req.Reason, 120))
	hopOK(w, map[string]any{"revoked": true, "sessions": n})
}

// ---------- account events from the hub ----------

type hopProfile struct {
	Sub         string `json:"sub"`
	HopID       string `json:"hop_id"`
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
	Status      string `json:"status"`
}

func (p hopProfile) id() string {
	if p.Sub != "" {
		return p.Sub
	}
	return p.HopID
}

type hopEventBody struct {
	ID   string          `json:"id"`
	Type string          `json:"type"`
	At   string          `json:"at"`
	Data json.RawMessage `json:"data"`
}

func (a *App) hopEvent(w http.ResponseWriter, r *http.Request, body []byte) {
	var e hopEventBody
	if err := json.Unmarshal(body, &e); err != nil || e.ID == "" || e.Type == "" {
		hopFail(w, http.StatusBadRequest, "bad_request", "an event needs an id and a type")
		return
	}
	var res map[string]any
	first, err := a.db.ApplyEvent(e.ID, func(tx db.EventTx) (err error) {
		res, err = applyEvent(tx, e)
		return err
	})
	switch {
	case errors.Is(err, db.ErrNotFound):
		hopOK(w, map[string]any{"ignored": true, "reason": "no such account here"})
	case errors.Is(err, db.ErrOlder):
		hopOK(w, map[string]any{"ignored": true, "reason": err.Error()})
	case err != nil: // nothing was stored: the hub tries again
		hopServerErr(w, "event "+e.Type, err)
	case !first:
		hopOK(w, map[string]any{"duplicate": true})
	default:
		hopOK(w, res)
	}
}

// eventTime is when the hub made the event (Unix seconds), 0 when it does not say.
func eventTime(at string) int64 {
	t, err := time.Parse(time.RFC3339, at)
	if err != nil {
		return 0
	}
	return t.Unix()
}

// applyEvent makes the change an event asks for. Retries arrive late and out of order, so a status or a
// profile older than the one already applied changes nothing. The status is read from account.status only: a
// profile event queued before a suspension still says "active".
func applyEvent(tx db.EventTx, e hopEventBody) (map[string]any, error) {
	var d struct {
		hopProfile
		Profile *hopProfile `json:"profile"`
	}
	_ = json.Unmarshal(e.Data, &d)
	p := d.hopProfile
	if d.Profile != nil {
		p = *d.Profile
	}
	sub, at := p.id(), eventTime(e.At)
	switch e.Type {
	case "profile.updated":
		name := p.DisplayName
		if name == "" {
			name = p.Name
		}
		return map[string]any{"sub": sub, "updated": true}, tx.UpdateProfile(sub, clipRunes(p.Email, 254), clipRunes(name, 80), at)
	case "account.status":
		status := db.StatusActive
		if p.Status != "" && p.Status != db.StatusActive {
			status = db.StatusSuspended
		}
		return map[string]any{"sub": sub, "status": status}, tx.SetStatus(sub, status, at)
	case "account.deleted":
		return map[string]any{"sub": sub, "deleted": true}, tx.DeleteUser(sub)
	case "session.revoked":
		n, err := tx.DeleteSessions(sub)
		return map[string]any{"sub": sub, "revoked": true, "sessions": n}, err
	case "app.secret_rotated":
		// The secret comes from the environment here; nothing to do but acknowledge.
		return map[string]any{"noted": true}, nil
	}
	// Anything newer than this release (api_tokens.revoked: FileHop takes no API keys) is acknowledged.
	return map[string]any{"ignored": true, "reason": "unknown event type"}, nil
}
