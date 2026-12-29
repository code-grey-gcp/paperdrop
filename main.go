package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"hash/maphash"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed dist/client
var bundle embed.FS

// Cache immutable asset metadata and compressed text once, before serving traffic.
func ui(relay *relaySigner) http.Handler {
	connect := "connect-src 'self'"
	if relay != nil {
		connect += " " + relay.endpoint
	}
	type asset struct {
		body, gzip []byte
		etag       string
	}
	assets := map[string]asset{}
	files, err := fs.Sub(bundle, "dist/client")
	if err != nil {
		panic(err)
	}
	err = fs.WalkDir(files, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		a := asset{body: b, etag: fmt.Sprintf("W/\"%x\"", sha256.Sum256(b))}
		switch path.Ext(name) {
		case ".html", ".css", ".js", ".svg":
			var out bytes.Buffer
			z := gzip.NewWriter(&out)
			if _, err = z.Write(b); err != nil {
				return err
			}
			if err = z.Close(); err != nil {
				return err
			}
			a.gzip = out.Bytes()
		}
		assets["/"+name] = a
		return nil
	})
	if err != nil {
		panic(err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.URL.Path
		if key == "/" {
			key = "/index.html"
		}
		a, ok := assets[key]
		if !ok {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'; "+connect)
		h.Set("ETag", a.etag)
		if strings.HasPrefix(key, "/assets/") {
			h.Set("Cache-Control", "public,max-age=31536000,immutable")
		} else {
			h.Set("Cache-Control", "no-cache")
		}
		if a.gzip != nil {
			h.Set("Vary", "Accept-Encoding")
		}
		if r.Header.Get("If-None-Match") == a.etag {
			w.WriteHeader(304)
			return
		}
		if ct := mime.TypeByExtension(path.Ext(key)); ct != "" {
			h.Set("Content-Type", ct)
		}
		data := a.body
		if a.gzip != nil && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") && !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip;q=0") && r.Header.Get("Range") == "" {
			h.Set("Content-Encoding", "gzip")
			data = a.gzip
		}
		http.ServeContent(w, r, key, time.Time{}, bytes.NewReader(data))
	})
}
func respond(w http.ResponseWriter, v response) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if v.status != 0 {
		w.WriteHeader(v.status)
	}
	_ = json.NewEncoder(w).Encode(v)
}
func routes(b *broker) http.Handler {
	mux := http.NewServeMux()
	relay := relayConfig()
	mux.Handle("GET /", ui(relay))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if b.ctx.Err() != nil {
			http.Error(w, "stopping", 503)
			return
		}
		w.WriteHeader(200)
		_, _ = io.WriteString(w, "ok")
	})
	// Bound the number of simultaneous bodies and hanging polls independently
	// of the work queues. Back pressure is explicit rather than unbounded.
	slots := make(chan struct{}, 1024)
	limits := &limiter{seed: maphash.MakeSeed(), railway: os.Getenv("RAILWAY_ENVIRONMENT_ID") != ""}
	rejectBusy := func(w http.ResponseWriter) {
		w.Header().Set("Retry-After", "5")
		respond(w, fail(429, "Too many requests. Give it a moment and try again."))
	}
	mux.HandleFunc("POST /api/signal", func(w http.ResponseWriter, r *http.Request) {
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			respond(w, unavailable)
			return
		}
		if !limits.allow(r, false) {
			rejectBusy(w)
			return
		}
		ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if ct != "application/json" || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			respond(w, fail(403, "Use the room page."))
			return
		}
		if r.ContentLength > 26000 {
			respond(w, fail(413, "Connection message too large."))
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 26000)
		defer r.Body.Close()
		var m message
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		decodeErr := dec.Decode(&m)
		if decodeErr == nil {
			decodeErr = dec.Decode(&struct{}{})
			if decodeErr == io.EOF {
				decodeErr = nil
			} else if decodeErr == nil {
				decodeErr = errors.New("extra JSON")
			}
		}
		if decodeErr != nil {
			var large *http.MaxBytesError
			if errors.As(decodeErr, &large) {
				respond(w, fail(413, "Connection message too large."))
				return
			}
			respond(w, fail(400, "Invalid connection message."))
			return
		}
		if m.Action == "create" && !limits.allow(r, true) {
			rejectBusy(w)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 7*time.Second)
		defer cancel()
		if relay == nil {
			m.Fallback = false
			if m.Action == "retry" {
				respond(w, fail(503, "Relay unavailable."))
				return
			}
		}
		if m.Action == "retry" && !limits.allow(r, true) {
			rejectBusy(w)
			return
		}
		resp := b.handle(ctx, m)
		relay.admit(&resp, m.Action == "answer", time.Now())
		if r.Context().Err() == nil {
			respond(w, resp)
		}
	})
	return mux
}
func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	b := newBroker(ctx)
	defer b.stop()
	srv := &http.Server{Addr: ":" + port, Handler: routes(b), ReadHeaderTimeout: 4 * time.Second, ReadTimeout: 8 * time.Second, WriteTimeout: 18 * time.Second, IdleTimeout: 55 * time.Second, MaxHeaderBytes: 16384, BaseContext: func(net.Listener) context.Context { return ctx }}
	var group sync.WaitGroup
	group.Add(1)
	go func() {
		defer group.Done()
		<-ctx.Done()
		shutdown, done := context.WithTimeout(context.Background(), 8*time.Second)
		defer done()
		if err := srv.Shutdown(shutdown); err != nil {
			_ = srv.Close()
		}
	}()
	log.Printf("Paperdrop listening on port %s", port)
	err := srv.ListenAndServe()
	cancel()
	group.Wait()
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
