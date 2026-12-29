package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"
)

type relaySigner struct {
	endpoint string
	private  ed25519.PrivateKey
}

type admission struct {
	URL    string `json:"url"`
	Ticket string `json:"ticket"`
}

func relayConfig() *relaySigner {
	endpoint := os.Getenv("RELAY_URL")
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "wss" || u.Hostname() == "" || u.User != nil || u.String() != "wss://"+u.Host || strings.ContainsAny(u.Host, ";'") {
		return nil
	}
	seed, err := base64.RawURLEncoding.DecodeString(os.Getenv("RELAY_SEED"))
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil
	}
	return &relaySigner{endpoint, ed25519.NewKeyFromSeed(seed)}
}

// Signing occurs outside the room workers. Each ticket grants a single role
// for one random pair, separate from both the room handle and guest ID.
func (s *relaySigner) admit(resp *response, host bool, now time.Time) {
	if resp.pair == "" || s == nil {
		return
	}
	role := "g"
	if host {
		role = "h"
	}
	data := fmt.Sprintf("pd1.%s.%s.%d.%d", resp.pair, role, now.Add(30*time.Second).Unix(), resp.expiry.Unix())
	sig := ed25519.Sign(s.private, []byte(data))
	resp.Relay = &admission{s.endpoint, data + "." + base64.RawURLEncoding.EncodeToString(sig)}
}
