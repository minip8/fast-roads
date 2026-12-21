# Multiplayer

Owner-authoritative: each client simulates only its own car and sends its state; the others are proxies it collides
against. The relay (`server/`) runs no physics. `docs/net.md` has the contact rules, race weekend rules and deployment;
update it when those change. The wire format is documented in `protocol.ts` itself.

- This folder is bundled into the relay too: no DOM, Node or game imports. `ids.ts` imports nothing, and `idsCheck.ts`
  makes the typecheck fail when a car or circuit is missing from it.
- `decodeMessage` must never throw, whatever it is given.
- A wire change needs a new `PROTOCOL_VERSION`; old clients are told to reload.
- The same `Relay` runs on Node (`server/ws.ts`), on Cloudflare Durable Objects (`server/cf/`) and in the page for Race vs
  AI (`src/offline.ts`), so it takes its clock and timers from outside.
- `RelayRoom` and `LeaderBoard` in `server/cf/worker.ts` are exported by name for `wrangler.jsonc`. They look unused.
- Race vs AI reads `OfflineRace.t`, never the wall clock: the menu pauses the whole race.
- Leaderboard laps are reported by the client and only checked for plausibility.
