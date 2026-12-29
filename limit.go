package main

import (
	"hash/maphash"
	"net"
	"net/http"
	"sync"
	"time"
)

// Fixed storage: no address strings retained, no per-visitor cleanup timers.
// Occasional bucket collisions share the same allowance. Only trust the edge
// client address when running behind Railway's reverse proxy.
type bucket struct {
	mu                sync.Mutex
	requests, creates float64
	at                time.Time
}
type limiter struct {
	seed    maphash.Seed
	railway bool
	buckets [4096]bucket
}

func (l *limiter) allow(r *http.Request, create bool) bool {
	ip, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		ip = r.RemoteAddr
	}
	if l.railway {
		if client := net.ParseIP(r.Header.Get("X-Real-IP")); client != nil {
			ip = client.String()
		}
	}
	b := &l.buckets[maphash.String(l.seed, ip)%uint64(len(l.buckets))]
	b.mu.Lock()
	defer b.mu.Unlock()
	now := time.Now()
	dt := max(0, now.Sub(b.at).Seconds())
	b.at = now
	b.requests = min(100, b.requests+dt*20)
	b.creates = min(12, b.creates+dt*0.2)
	if create {
		if b.creates < 1 {
			return false
		}
		b.creates--
	} else {
		if b.requests < 1 {
			return false
		}
		b.requests--
	}
	return true
}
