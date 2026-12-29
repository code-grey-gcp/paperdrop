# Paperdrop

An account-free, temporary gallery for photos and artwork. Create a room, send its eight-character code or QR invite, and keep the host tab open. Anyone with the code can enter an unlocked room. Use a trusted group.

## Run locally

Use Node 24 and Go 1.23 or newer. No Go dependencies or database are required.

```sh
npm ci
npm run build
go build -trimpath -ldflags="-s -w" -o paperdrop .
PORT=8080 ./paperdrop
```

Open http://localhost:8080. Use HTTPS for another device, including a phone. The app uses the secure-context Web Crypto API. To rebuild both parts and start a development instance, run `npm run dev`.

## Room controls

Choose 2, 4, 6 or 8 people including the host, and a lifetime of 15 minutes, 1 hour, 4 hours or 8 hours. Hosts can lock entry, change posting permissions, hide guest download controls and remove any photo. A guest can remove their own photo while connected. Removing a photo cannot revoke copies. Tap the online count for the anonymous roster. Choosing photos means the picker was launched. The status resets on cancel or after 45 seconds. No filenames or selection contents are broadcast before sharing.

Choose up to 40 still JPEG, PNG or WebP images per room, with a 32 MiB input limit per file and a 64 MiB total for shared copies. Files are inspected and rendered locally to strip metadata. Shared copies are up to 3,072 pixels on the long side and 8 MiB each. Save originals separately.

## What runs where

- Svelte 5 and Vite build the UI. A single Go executable embeds and serves it, precompressing static text once and caching assets by content hash.
- The host browser holds the gallery for late arrivals and distributes guest submissions. A separate ordered WebRTC data channel per guest uses 16 KiB chunks and bounded queues. Same-origin tabs on one device can use BroadcastChannel.
- The Go service exchanges short-lived connection offers and answers. It sees a room handle derived from the code. Web Crypto encrypts connection descriptions with a key derived from that code. Invitations use URL fragments. Codes are invitations with limited entropy. Keep them private.
- WebRTC can disclose IP addresses to connected peers. Cloudflare and Google STUN assist network discovery. If a direct join times out, a configured Cloudflare Worker can forward encrypted WebSocket frames for that guest. The other guests stay on their existing connections. The online panel marks relayed guests. There is no file upload endpoint or cloud photo backup.
- Tabs may be suspended by mobile operating systems. Keep the host in the foreground. Closing it, reaching the time limit, or restarting the server ends room availability.

## Optional Cloudflare fallback

For a direct connection, the host and guest exchange WebRTC descriptions only. A guest that receives a valid answer but no initial room state within nine seconds makes one fallback attempt. The host checks the lock and available spaces again. A working direct connection never opens a relay socket. If a connected device switches networks and loses its session, rejoin using the room code.

Each retry uses fresh browser-generated P-256 ECDH keys. The existing encrypted signaling exchange authenticates their public keys. AES-GCM protects each ordered message with separate sequence numbers for each direction. The Worker sees IP addresses, timing, packet sizes and a random pair identifier. It never receives the room code or the decryption key. Treat the code like an invitation, and share it only with trusted people.

The Go service signs role-specific admission tickets with Ed25519. Each ticket has a 30-second connection window. A Durable Object pairs exactly two sockets, hibernates when idle, and closes the pair on disconnect, session expiry or a transfer limit (144 MiB or 24,000 messages per direction). It uses an alarm for expiry and saves no photo data. Railway serves the app and handles small signaling messages including tickets. The photo bytes bypass Railway.

### Self-hosting the relay

1. Generate an Ed25519 pair with <code>node -e 'const j=require("node:crypto").generateKeyPairSync("ed25519").privateKey.export({format:"jwk"});console.log({PUBLIC_KEY:j.x,RELAY_SEED:j.d})'</code> in a private terminal. Keep the seed out of source control and build logs.
2. Deploy the Worker from the project root with <code>npx wrangler deploy --config relay/wrangler.jsonc --var PUBLIC_KEY:YOUR_PUBLIC_KEY --var ORIGIN:https://your-app.example</code>. Use the exact app origin without a trailing slash. Choose a unique Worker name in the config if needed. Pass both variables again on each deployment.
3. Set the Go service variables `RELAY_SEED` to the private seed and `RELAY_URL` to the Worker origin, for example `wss://your-relay.example.workers.dev` without a trailing slash. Redeploy the Go service. Leaving either variable unset disables fallback.

The [Workers Free plan](https://developers.cloudflare.com/durable-objects/platform/pricing/) has daily limits shared across the account. Exhaustion can interrupt fallback until the limits reset. Direct joins remain independent of the relay. A paid Cloudflare plan has different billing.

## Operations

Deploy the root Dockerfile on Railway with one replica. It builds the UI, runs the Go tests and ships only the non-root static binary. The runtime reads PORT and serves GET /healthz. Multiple replicas would need shared signaling or routing by room. No background requests to the app's public URL are necessary. The host keeps a cancellable signaling request open while a room is active.

Each worker owns its room maps. Requests use bounded mailboxes and one-slot replies. HTTP handlers wait for notifications outside workers, with request cancellation and deadlines. The service reaps stale hosts and expired offers. Signaling bodies are capped at 26,000 bytes. Rate limiting uses a fixed-size in-memory table, and capacity exhaustion returns 429 or 503. Public deployments still benefit from upstream traffic controls.

## Checks

```sh
npm run check
node --experimental-transform-types --test tests/*.mjs
npm run build
go vet ./...
go test -race ./...
go test -run '^$' -bench=. -benchmem
```

The image tests cover mismatched MIME types, malformed files, animations, size limits and oversized dimensions. Relay tests check ordered delivery, encryption and replay rejection. Go tests cover host authorization, mailbox signaling, retry gating, signed tickets, cancellation, overload, expiry and repeated cleanup.
