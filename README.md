# party

Generalized Tizen TV + Phone WebSocket & Webhook foundation for building arbitrary living-room party games.

**Stack:** Bun, TypeScript, SolidJS, WebSockets, Tizen 8 (`.wgt`)

## Architecture

- [`shared/protocol.ts`](shared/protocol.ts) — Shared room, player, action, WebSocket, and webhook types.
- [`server/game.ts`](server/game.ts) — `GameDefinition` contract, `GameContext`, and `GameRegistry`.
- [`server/webhooks.ts`](server/webhooks.ts) — `WebhookManager` with HMAC-SHA256 signing (`WEBHOOK_URLS`, `WEBHOOK_SECRET`).
- [`server/roomManager.ts`](server/roomManager.ts) — Game-agnostic room lifecycle, VIP failover, timers, state versioning, and webhook emission.
- [`server/index.ts`](server/index.ts) — Bun HTTP/WebSocket server, static SPA host, and `/api/rooms/:code/events` inbound webhook endpoint.
- [`web/src/games/registry.ts`](web/src/games/registry.ts) — Frontend `GameUiDefinition` registry for pairing a `TvView` and `MobileView` per `gameId`.
- [`web/src/lib/tizen.ts`](web/src/lib/tizen.ts) — Tizen TV input/power helpers (`Return` key exit modal, screen keep-awake).

## Adding a Game

1. Add shared types in `shared/games/<id>.ts`.
2. Implement a `GameDefinition` in `server/games/<id>.ts` and register it in [`server/games/index.ts`](server/games/index.ts).
3. Implement `TvView` and `MobileView` in `web/src/games/<id>/` and register them in [`web/src/games/index.ts`](web/src/games/index.ts).

## Webhooks

- **Outbound:** Set `WEBHOOK_URLS` (comma-separated) and optionally `WEBHOOK_SECRET` (signs `X-Webhook-Signature` with `sha256=<hmac>`).
- **Inbound:** `POST /api/rooms/:code/events` (or `/api/rooms/:code/webhook`) with `{ "event": "...", "payload": ... }`, authenticated via `X-Host-Token`, `Authorization: Bearer <token>`, or `X-Webhook-Signature`.

## Public and private deployment

The default is **public-safe mode**: legacy shared Spotify endpoints and callbacks, Music Quiz,
PriceGuess (production MongoDB), inbound/outbound webhooks and debug navigation are disabled.
Categories, Most Likely and Quiz use their built-in fallback content without runtime LLM calls.
Do not provide Spotify, Corti, MongoDB or webhook credentials to the public instance.

Set `LEK_ORIGIN=https://your-party-host.example` to pin the public URL. Use an isolated
container/VPS and reverse proxy only this hostname over HTTPS (including WebSocket upgrades).
Do not expose the Bun port or the existing home wildcard ingress to the Internet.
If a single trusted Caddy reverse proxy is in front, set `LEK_TRUST_PROXY_IP` to its exact
backend peer IP, and have Caddy overwrite forwarded client addresses. Otherwise forwarded
headers are ignored and rate limits apply to the direct peer. Use edge rate limiting for
distributed abuse. Four-character room codes are invitations, not private account credentials.

The server binds actions to a registered socket and room, generates independent private
reconnect tokens, and limits room creation, joins, messages, frame sizes and connection/room
counts. Players with an old ID-only session must rejoin once. Idle public rooms expire after
30 minutes; the maximum is 32 rooms and 450 live connections, with at most 64 per peer.
Drawings retain the existing 200 KB data cap; WikiRace fetches have a timeout/size cap.
These are conservative first-instance limits, not a substitute for load testing.

For the trusted home-only setup, set `LEK_PRIVATE_MODE=1` and `LEK_PRIVATE_KEY` to a random
secret of at least 24 characters (for example, generate with `openssl rand -hex 32`).
All private pages, API calls and WebSockets require HTTP Basic authentication (username
`lek`, password the configured key). Use HTTPS; do not expose this mode publicly.
Webhooks retain their own host-token/signature authentication. Authorize Spotify at
`/spotify` in the authenticated browser; OAuth uses expiring, one-use state bound to
the initiating browser. Private guests with the key are trusted users of the shared
legacy account, not isolated Spotify tenants. Confirm the Tizen WebView accepts Basic
auth and WebSocket upgrades before switching your home deployment.

Public availability, provider permissions, real-Tizen playback, stable egress policies
for Wikimedia/map tiles, reviewed question banks and a public product snapshot still
need separate verification before launch.

## Development

```bash
bun install
bun run dev:server
bun run dev:web
bun test
```

## Tizen `.wgt`

```bash
bun run build:wgt
apps2samsung-cli install partygame.wgt --tv <TV_IP>
```
