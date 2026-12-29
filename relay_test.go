package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

func TestFallback(t *testing.T) {
	s := shard{rooms: map[string]*room{}}
	now := time.Now()
	s.apply(makeRoom(), now)
	retry := message{Action: "retry", Room: id, Peer: other, Box: token}
	answer := message{Action: "answer", Room: id, Owner: token, Peer: other, Box: id, Fallback: true}
	check := message{Action: "check", Room: id, Peer: other}
	offer := message{Action: "offer", Room: id, Peer: other, Box: token}
	assertDenied := func(when time.Time) {
		t.Helper()
		if s.apply(retry, when).status == 0 {
			t.Fatal("unexpected retry")
		}
	}
	assertDenied(now)
	s.apply(offer, now)
	assertDenied(now)
	direct := s.apply(answer, now)
	if direct.pair != "" || !s.apply(check, now).Fallback {
		t.Fatal("incorrect direct answer")
	}
	assertDenied(now.Add(6 * time.Second))
	now = now.Add(9 * time.Second)
	if s.apply(retry, now).status != 0 || s.calls != 1 {
		t.Fatal("retry must replace one mailbox")
	}
	assertDenied(now)
	if r := s.apply(check, now); r.pair != "" || r.Answer != "" || r.wake == nil {
		t.Fatal("stale answer or premature access")
	}
	listen := s.apply(message{Room: id, Owner: token, Action: "listen"}, now)
	if len(listen.Offers) != 1 || !listen.Offers[0].Retry {
		t.Fatal("missing fallback")
	}
	fake := answer
	fake.Owner = other
	if s.apply(fake, now).status != 403 {
		t.Fatal("unauthorized answer")
	}
	host := s.apply(answer, now)
	guest := s.apply(check, now)
	if host.pair != guest.pair || len(host.pair) != 32 {
		t.Fatal("missing pair")
	}
	assertDenied(now.Add(10 * time.Second))
	t.Setenv("RELAY_URL", "wss://example.org")
	t.Setenv("RELAY_SEED", base64.RawURLEncoding.EncodeToString(make([]byte, 32)))
	signer := relayConfig()
	for role, r := range map[string]response{"h": host, "g": guest} {
		signer.admit(&r, role == "h", now)
		ticket := r.Relay.Ticket
		fields := strings.Split(ticket, ".")
		if len(fields) != 6 || fields[1] != host.pair || fields[2] != role || !r.expiry.Equal(s.rooms[id].deadline) {
			t.Fatal("incorrect ticket scope")
		}
		sig, err := base64.RawURLEncoding.DecodeString(fields[5])
		if err != nil || !ed25519.Verify(signer.private.Public().(ed25519.PublicKey), []byte(strings.Join(fields[:5], ".")), sig) {
			t.Fatal("invalid ticket")
		}
	}
	s.apply(message{Action: "clear", Room: id, Peer: other}, now)
	if s.calls != 0 || s.apply(check, now).status != 410 {
		t.Fatal("mailbox retained")
	}
	s.apply(offer, now)
	answer.Fallback = false
	s.apply(answer, now)
	assertDenied(now.Add(10 * time.Second))
}
func TestNoRelay(t *testing.T) {
	t.Setenv("RELAY_SEED", "")
	t.Setenv("RELAY_URL", "wss://example.org")
	if relayConfig() != nil {
		t.Fatal("missing signing seed")
	}
	t.Setenv("RELAY_SEED", base64.RawURLEncoding.EncodeToString(make([]byte, 32)))
	for _, endpoint := range []string{"", "ws://example.org", "wss://example.org/route", "wss://example.org;"} {
		t.Setenv("RELAY_URL", endpoint)
		if relayConfig() != nil {
			t.Fatal("unsafe endpoint", endpoint)
		}
	}
}
