package main

import (
	"context"
	"fmt"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

var id = strings.Repeat("a", 64)
var token = strings.Repeat("b", 64)
var other = strings.Repeat("c", 64)

func makeRoom() message { return message{Action: "create", Room: id, Owner: token, Minutes: 15} }
func TestExpiryAndLimits(t *testing.T) {
	s := shard{rooms: map[string]*room{}}
	now := time.Now()
	for n := 0; n < 10000; n++ {
		if s.apply(makeRoom(), now).status != 0 {
			t.Fatal("create")
		}
		if s.apply(message{Room: id, Action: "close", Owner: other}, now).status != 403 {
			t.Fatal("permission")
		}
		for i := 0; i <= perRoom; i++ {
			peer := fmt.Sprintf("%064x", i)
			r := s.apply(message{Room: id, Action: "offer", Peer: peer, Box: other}, now)
			if (i == perRoom) != (r.status == 429) {
				t.Fatal("capacity")
			}
		}
		s.expire(now.Add(callTTL))
		if s.calls != 0 || len(s.rooms[id].calls) != 0 {
			t.Fatal("mail retained")
		}
		s.expire(now.Add(staleAfter + time.Second))
		if len(s.rooms) != 0 {
			t.Fatal("room retained")
		}
	}
}
func TestSignal(t *testing.T) {
	b := newBroker(context.Background())
	defer b.stop()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	b.send(ctx, makeRoom())
	r := b.send(ctx, message{Room: id, Owner: token, Action: "listen"})
	b.send(ctx, message{Room: id, Peer: other, Action: "offer", Box: token})
	select {
	case <-r.wake:
	case <-ctx.Done():
		t.Fatal("host asleep")
	}
	if len(b.send(ctx, message{Room: id, Owner: token, Action: "listen"}).Offers) != 1 {
		t.Fatal("missing offer")
	}
	c := message{Room: id, Peer: other, Action: "check"}
	check := b.send(ctx, c)
	b.send(ctx, message{Room: id, Peer: other, Action: "answer", Owner: token, Box: other})
	select {
	case <-check.wake:
	case <-ctx.Done():
		t.Fatal("guest asleep")
	}
	if b.handle(ctx, c).Answer != other {
		t.Fatal("missing answer")
	}
	b.send(ctx, message{Action: "close", Room: id, Owner: token})
	if b.send(ctx, c).status != 404 {
		t.Fatal("open after close")
	}
}
func TestCancelAndStop(t *testing.T) {
	before := runtime.NumGoroutine()
	ctx, cancel := context.WithCancel(context.Background())
	b := newBroker(ctx)
	b.send(ctx, makeRoom())
	var wg sync.WaitGroup
	for i := 0; i < 256; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = b.handle(ctx, message{Action: "listen", Room: id, Owner: token})
		}()
	}
	sub, end := context.WithCancel(ctx)
	end()
	if b.handle(sub, makeRoom()).status != 503 {
		t.Fatal("canceled")
	}
	cancel()
	b.stop()
	wg.Wait()
	if b.send(context.Background(), makeRoom()).status != 503 {
		t.Fatal("still running")
	}
	if runtime.NumGoroutine() > before+2 {
		t.Fatal("workers retained")
	}
}
func TestHTTP(t *testing.T) {
	b := newBroker(context.Background())
	defer b.stop()
	h := routes(b)
	for _, v := range []struct {
		ct, body string
		status   int
	}{
		{"image/png", "test", 403}, {"application/json", "{", 400}, {"application/json", "{}{}", 400}, {"application/json", `{"file":"xyz"}`, 400}, {"application/json", strings.Repeat(" ", 27000) + "{}", 413}, {"application/json", `{"room":"short","action":"create"}`, 400},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/api/signal", strings.NewReader(v.body))
		r.Header.Set("Content-Type", v.ct)
		h.ServeHTTP(w, r)
		if w.Code != v.status {
			t.Fatalf("got %d want %d", w.Code, v.status)
		}
	}
	for _, path := range []string{"/", "/healthz", "/favicon.svg"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", path, nil)
		h.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("missing %s", path)
		}
	}
}
func BenchmarkLookup(b *testing.B) {
	x := newBroker(context.Background())
	defer x.stop()
	ctx := context.Background()
	x.send(ctx, makeRoom())
	b.ReportAllocs()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			x.send(ctx, message{Action: "lookup", Room: id})
		}
	})
}
func TestOverload(t *testing.T) {
	b := newBroker(context.Background())
	defer b.stop()
	h := routes(b)
	for i := 0; i < 13; i++ {
		req := httptest.NewRequest("POST", "/api/signal", strings.NewReader(fmt.Sprintf(`{"action":"create","room":"%064x","owner":"%s","minutes":15}`, i, token)))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if i == 12 && w.Code != 429 || i != 12 && w.Code != 200 {
			t.Fatal("unexpected admission", i, w.Code)
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/healthz", nil))
	if w.Code != 200 {
		t.Fatal("health check unavailable")
	}
}
