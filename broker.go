package main

import (
	"context"
	"encoding/hex"
	"hash/maphash"
	"runtime"
	"sync"
	"time"
)

// Each shard owns its map, including all room and mailbox mutations.
// Ordering by room prevents racing joins. Long polls never occupy a worker.
const (
	queueSize  = 128
	maxRooms   = 1024 // per shard
	maxCalls   = 192  // per shard
	perRoom    = 16
	staleAfter = 75 * time.Second
	callTTL    = 45 * time.Second
)

type message struct {
	Action  string `json:"action"`
	Room    string `json:"room"`
	Owner   string `json:"owner"`
	Peer    string `json:"peer"`
	Box     string `json:"box"`
	Minutes int    `json:"minutes"`
}
type offer struct {
	Peer  string `json:"peer"`
	Offer string `json:"offer"`
}
type response struct {
	status int
	wake   <-chan struct{}
	Error  string  `json:"error,omitempty"`
	Until  int64   `json:"until,omitempty"`
	Now    int64   `json:"now,omitempty"`
	Offers []offer `json:"offers,omitempty"`
	Answer string  `json:"answer,omitempty"`
	Waited bool    `json:"waited,omitempty"`
}
type job struct {
	ctx   context.Context
	body  message
	reply chan response
}
type broker struct {
	ctx     context.Context
	cancel  context.CancelFunc
	workers sync.WaitGroup
	queues  []chan job
	seed    maphash.Seed
}
type mailbox struct {
	offer, answer string
	deadline      time.Time
	ready         chan struct{}
}
type room struct {
	owner          string
	deadline, seen time.Time
	calls          map[string]*mailbox
	changed        chan struct{}
}
type shard struct {
	rooms map[string]*room
	calls int
}

func newBroker(parent context.Context) *broker {
	ctx, cancel := context.WithCancel(parent)
	n := min(16, max(2, runtime.GOMAXPROCS(0)))
	b := &broker{ctx: ctx, cancel: cancel, seed: maphash.MakeSeed(), queues: make([]chan job, n)}
	for i := range b.queues {
		q := make(chan job, queueSize)
		b.queues[i] = q
		b.workers.Add(1)
		go func() {
			defer b.workers.Done()
			s := shard{rooms: make(map[string]*room)}
			tick := time.NewTicker(10 * time.Second)
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case now := <-tick.C:
					s.expire(now)
				case j := <-q:
					if j.ctx.Err() != nil || ctx.Err() != nil {
						continue
					}
					r := s.apply(j.body, time.Now())
					// A caller can leave at any time. Never wait for it to read.
					select {
					case j.reply <- r:
					default:
					}
				}
			}
		}()
	}
	return b
}
func (b *broker) stop()                     { b.cancel(); b.workers.Wait() }
func fail(code int, reason string) response { return response{status: code, Error: reason} }

var unavailable = fail(503, "Room service busy. Try again shortly.")

func (b *broker) send(ctx context.Context, m message) response {
	if ctx.Err() != nil || b.ctx.Err() != nil {
		return unavailable
	}
	q := b.queues[maphash.String(b.seed, m.Room)%uint64(len(b.queues))]
	result := make(chan response, 1)
	select {
	case q <- job{ctx, m, result}:
	default:
		return unavailable
	}
	select {
	case <-ctx.Done():
		return unavailable
	case <-b.ctx.Done():
		return unavailable
	case r := <-result:
		return r
	}
}
func (b *broker) handle(ctx context.Context, m message) response {
	r := b.send(ctx, m)
	if r.wake == nil {
		return r
	}
	// Notifications are closed by a single owning worker. This also wakes
	// simultaneous readers on expiry or shutdown, without extra goroutines.
	t := time.NewTimer(5500 * time.Millisecond)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return unavailable
	case <-b.ctx.Done():
		return unavailable
	case <-r.wake:
	case <-t.C:
	}
	r = b.send(ctx, m)
	r.Waited = true
	r.wake = nil
	return r
}
func (s *shard) clear(r *room, id string) {
	if c := r.calls[id]; c != nil {
		if c.ready != nil {
			close(c.ready)
		}
		delete(r.calls, id)
		s.calls--
	}
}
func (s *shard) drop(id string, r *room) {
	for p := range r.calls {
		s.clear(r, p)
	}
	close(r.changed)
	delete(s.rooms, id)
}
func (s *shard) expire(now time.Time) {
	for id, r := range s.rooms {
		if !r.deadline.After(now) || now.Sub(r.seen) > staleAfter {
			s.drop(id, r)
			continue
		}
		for p, c := range r.calls {
			if !c.deadline.After(now) {
				s.clear(r, p)
			}
		}
	}
}
func validID(x string) bool {
	if len(x) != 64 {
		return false
	}
	var a [32]byte
	_, err := hex.Decode(a[:], []byte(x))
	return err == nil
}
func validBox(x string) bool {
	if len(x) < 40 || len(x) > 24000 {
		return false
	}
	for _, c := range x {
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '+' || c == '/' || c == '=' {
			continue
		}
		return false
	}
	return true
}
func (s *shard) apply(m message, now time.Time) response {
	invalid := fail(400, "Invalid connection request.")
	if !validID(m.Room) {
		return invalid
	}
	r := s.rooms[m.Room]
	if r != nil && (!r.deadline.After(now) || now.Sub(r.seen) > staleAfter) {
		s.drop(m.Room, r)
		r = nil
	}
	if m.Action == "create" {
		if !validID(m.Owner) {
			return invalid
		}
		switch m.Minutes {
		case 15, 60, 240, 480:
		default:
			return invalid
		}
		if r != nil {
			return fail(409, "Code already used. Please try again.")
		}
		if len(s.rooms) >= maxRooms {
			return unavailable
		}
		r = &room{owner: m.Owner, deadline: now.Add(time.Duration(m.Minutes) * time.Minute), seen: now, changed: make(chan struct{}), calls: make(map[string]*mailbox)}
		s.rooms[m.Room] = r
	}
	if r == nil {
		return fail(404, "Room not found. Check the code or ask the host for a new invite.")
	}
	if (m.Action == "close" || m.Action == "answer" || m.Action == "listen") && m.Owner != r.owner {
		return fail(403, "Host only.")
	}
	switch m.Action {
	case "lookup", "create":
		return response{Until: r.deadline.UnixMilli(), Now: now.UnixMilli()}
	case "close":
		s.drop(m.Room, r)
		return response{}
	case "listen":
		r.seen = now
		var offers []offer
		for peer, c := range r.calls {
			if !c.deadline.After(now) {
				s.clear(r, peer)
				continue
			}
			if c.answer == "" {
				offers = append(offers, offer{peer, c.offer})
			}
		}
		if len(offers) == 0 {
			return response{wake: r.changed}
		}
		return response{Offers: offers}
	}
	if !validID(m.Peer) {
		return invalid
	}
	c := r.calls[m.Peer]
	if c != nil && !c.deadline.After(now) {
		s.clear(r, m.Peer)
		c = nil
	}
	switch m.Action {
	case "offer":
		if !validBox(m.Box) {
			return invalid
		}
		if c != nil || len(r.calls) >= perRoom || s.calls >= maxCalls {
			return fail(429, "Too many connection attempts. Try again shortly.")
		}
		r.calls[m.Peer] = &mailbox{offer: m.Box, deadline: now.Add(callTTL), ready: make(chan struct{})}
		s.calls++
		close(r.changed)
		r.changed = make(chan struct{})
	case "clear":
		s.clear(r, m.Peer)
	case "answer", "check":
		if c == nil {
			return fail(410, "The invite timed out. Try joining again.")
		}
		if m.Action == "check" {
			return response{Answer: c.answer, wake: c.ready}
		}
		if !validBox(m.Box) {
			return invalid
		}
		if c.ready != nil {
			c.answer = m.Box
			c.offer = ""
			close(c.ready)
			c.ready = nil
		}
	default:
		return invalid
	}
	return response{}
}
