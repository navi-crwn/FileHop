package db

import (
	"database/sql"
	"errors"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// A database made before sessions.verified_at existed opens, gains the column
// once, and its old sessions count as never verified (so they are re-checked).
func TestOpenMigratesOldSessionsTable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	old, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`CREATE TABLE users (id INTEGER PRIMARY KEY, sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL)`,
		`CREATE TABLE sessions (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL)`,
		`INSERT INTO users (id, sub, created_at, seen_at) VALUES (1, 'a', 1, 1)`,
		`INSERT INTO sessions VALUES ('h-old', 1, ` + strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10) + `)`,
	} {
		if _, err := old.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	old.Close()

	for i := 0; i < 2; i++ { // twice: the migration is idempotent
		d, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		at, err := d.SessionVerifiedAt("h-old")
		if err != nil || at.Unix() != 0 {
			t.Fatalf("old session: %v %v", at, err)
		}
		if err := d.CreateSession("h-new", 1, time.Hour); err != nil {
			t.Fatal(err)
		}
		if at, err = d.SessionVerifiedAt("h-new"); err != nil || time.Since(at) > time.Minute {
			t.Fatalf("new session: %v %v", at, err)
		}
		_ = d.DeleteSession("h-new")
		// the account from before status_at/profile_at takes the first event, whatever its time
		if i == 0 {
			d.Close()
			continue
		}
		if _, err := d.ApplyEvent("e", func(tx EventTx) error { return tx.SetStatus("a", StatusSuspended, 5) }); err != nil {
			t.Fatal(err)
		}
		if u, err := d.UserBySub("a"); err != nil || u.Status != StatusSuspended {
			t.Fatalf("%+v %v", u, err)
		}
		d.Close()
	}
}

// When applying an event fails, neither the change nor the event id stays: the retry is a first try again.
func TestApplyEventStoresAllOrNothing(t *testing.T) {
	d, err := Open(filepath.Join(t.TempDir(), "x.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if _, err := d.SignIn("a", "a@example.org", "A", StatusActive, 100); err != nil {
		t.Fatal(err)
	}
	boom := errors.New("boom")
	if _, err := d.ApplyEvent("e1", func(tx EventTx) error {
		if err := tx.SetStatus("a", StatusSuspended, 200); err != nil {
			return err
		}
		return boom
	}); !errors.Is(err, boom) {
		t.Fatalf("got %v", err)
	}
	if u, _ := d.UserBySub("a"); u.Status != StatusActive {
		t.Fatal("half an event was stored")
	}
	apply := func() (bool, error) {
		return d.ApplyEvent("e1", func(tx EventTx) error { return tx.SetStatus("a", StatusSuspended, 200) })
	}
	if first, err := apply(); !first || err != nil {
		t.Fatalf("the retry: %v %v", first, err)
	}
	if first, err := apply(); first || err != nil {
		t.Fatalf("handled: %v %v", first, err)
	}
	// an older event is handled too: its retry is a duplicate
	if first, err := d.ApplyEvent("e0", func(tx EventTx) error { return tx.SetStatus("a", StatusActive, 150) }); !first || !errors.Is(err, ErrOlder) {
		t.Fatalf("older: %v %v", first, err)
	}
	if first, _ := d.ApplyEvent("e0", func(EventTx) error { t.Fatal("ran twice"); return nil }); first {
		t.Fatal("older event not stored")
	}
}

// After a rollback the previous release (1.5.0) works on this database with the statements it uses.
func TestThePreviousReleaseCanUseTheDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.SignIn("a", "a@example.org", "A", StatusActive, 100); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO users (sub, email, name, created_at, seen_at) VALUES ('b', '', '', 1, 1)
			ON CONFLICT(sub) DO UPDATE SET email = excluded.email, name = excluded.name, seen_at = excluded.seen_at`,
		`UPDATE users SET status = 'suspended' WHERE sub = 'b'`,
		`INSERT INTO sessions (hash, user_id, expires_at, verified_at) VALUES ('h', 1, 9999999999, 1)`,
		`INSERT OR IGNORE INTO events (id, at) VALUES ('e', 1)`,
	} {
		if _, err := d.sql.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	d.Close()
	// and forward again: what it wrote is repaired by the next sign-in
	if d, err = Open(path); err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if u, err := d.SignIn("b", "b@example.org", "B", StatusActive, 200); err != nil || u.Status != StatusActive || u.Name != "B" {
		t.Fatalf("%+v %v", u, err)
	}
	if u, err := d.SignIn("b", "b@example.org", "B", "", 300); err != nil || u.Status != StatusActive {
		t.Fatalf("a ticket without a status leaves it alone: %+v %v", u, err)
	}
}
