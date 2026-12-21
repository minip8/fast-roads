# Multiplayer

The rules that are not obvious from the code. The wire format is documented in `src/net/protocol.ts`, the relay's limits in
`RELAY_DEFAULTS` (`server/relay.ts`), room settings in `src/net/race.ts` and the leaderboard's shapes in
`src/net/leaderboard.ts`.

## Model

- Each client simulates only its own car and sends its state 30-60 times a second on the unreliable lane. Every other car
  is a proxy: a `RemoteCar` extrapolates it to the present and blends corrections out.
- The relay runs no physics. It keeps rooms, a shared clock, the lap board and race weekends, and forwards car states as
  the bytes sent, with the player byte overwritten so a claimed id is never trusted.
- Code above the transport never assumes the unreliable lane orders or delivers anything, although WebSocket does.
- A `join` needs an existing room and `create` a free code, so a mistyped code is an error and not an empty room.
- The welcome's token gives a player back its id, host role and race entry after a reload. It is a bearer secret.

## Contacts

1. Each client resolves its own car against the proxies (`Session.resolveContacts`) and applies its own half at
   once. It sums the impulse its car received over each `CHUNK_SECS` (0.1 s) of contact with one car and sends that
   as one `contact` event (time: the chunk's first tick), so a long lean costs 10 messages a second, not 120.
2. A received event is applied only if our simulation had no contact with that car from `W` before the event's
   time to the moment it arrived, where `W = clamp(0.08 + rtt + 2 jitter, 0.12, 0.5)` s. Otherwise our simulation
   already gave us our half, and the event is ignored.
3. Having applied one, we do not collide with that car's proxy until `W` after the event's time, so our own late
   detection of the same hit cannot add a second half. A sustained contact our simulation missed is carried on by
   the events.
4. Applying: the impulse (the opposite of what the sender's car received; the solver already split it by the two
   masses) becomes a velocity change `I / m` and a yaw-rate change from its lever arm, taken in our car's frame at
   the event's time (our pose is kept for 128 ticks) and turned to our heading now; no positional push. Capped at 20
   m/s and 3 rad/s. Events older than 1 s on arrival are dropped.

So every hit is applied once on each side: by both simulations when both see it (the usual case), and from the
event on the side that missed it. A hit both sides see at different moments more than `W` apart counts twice; one
seen by neither (both proxies wrong the same way) is lost.

Our car is not collidable from joining, after every restart and while paused, until its box grown by `CLEAR_MARGIN` has
overlapped no other car for `CLEAR_SECS`. A car that is itself not collidable counts in that test only if its player id is
lower than ours: otherwise two cars restarting onto the same spot would wait for each other for ever.

## Race weekends

The relay times every phase on its own clock and announces it (`session`). Clients need no timers beyond `serverTime(now)`.

- **Timed qualifying**: a lap begun before the flag still counts, up to `overtimeSecs` after it.
- **One-shot qualifying**: entrants are released `ONE_SHOT_GAP` apart in join order. The clients hold their own cars; the
  relay does not police it. A car due out also waits while another passes the start spot.
- **Race**: the lights' random hold is chosen and announced when the race starts, and clients hold their cars until
  `goAt`, so there is no jump start to police. Lap 1 is timed from `goAt`. After the winner, every car finishes at its
  next crossing, or is `outOfTime` after `finishSecs`.
- **Classification** (`classify`): laps, then last crossing plus penalties (60 s for each car short of its mandatory
  stops), then grid slot.
- **Joining during a race** makes a spectator: on track, never collided with, not classified. A racer who comes back with
  its token is racing again, from its pit box.
- **Host**: when the host drops, the role is held `hostGrace` for it to return, then goes to the longest present.
- **Tyre wear** is a multiplier on the F1's wear. `CarInfo.race.wearScale` scales each car so a setting means about the
  same number of laps in all of them.

### In the car (`src/weekend.ts`)

- Laps in a room never touch the time trial's best times (`Session.setStoreTag`).
- The game never brakes for the driver in the pits. Between the limit lines the limiter only cuts the throttle.
- Over the limit there by more than `PIT.speedTolKmh` is a strike at once and another every second, whatever the room's
  track limits setting, and there is no service on that visit.
- Service starts at rest with the car's centre in the box. Overshooting costs the stop: there is no reversing.
- Where the box is past the start/finish line, crossing the line in the lane on the last lap is the finish, so the last
  chance to stop is a lap earlier.
- **Track limits**: all four wheels out is a strike, however it came about. The car must be back for `REJOIN_SECS` before
  another counts. Every third strike brings 3 s on the pit limiter, served on the track and while driving, never in the
  gravel or the pit lane.
- A restart in a race, or in one-shot qualifying after the release, is a recovery: at rest near where the car was, held
  `RECOVERY_SECS` as a ghost, so it never gains ground.
- An online race goes on while the menu is open: the car is parked as a ghost. A hidden tab gets no frames, so its car is
  frozen and sent as paused.

### Weather (`src/net/weather.ts`)

Keyframes a minute apart, generated from the session's seed and interpolated by the clients, with more sent before they
run out. Rain comes in showers (a two-state Markov chain) and wetness follows it: dW/dt = r (1 - W) / 150 s -
max(0, 1 - 3r) W / 900 s, so heavy rain soaks the track in minutes and it dries over about a quarter of an hour.

## Race vs AI (`src/offline.ts`)

The real `Relay` runs in the page over a `LoopbackNet`. The player is its host, and each AI driver is another client with
its own `Session` and `Multiplayer`, so every rule above applies to them too. All clocks are `OfflineRace.t`, which only
advances while the game runs: the menu pauses everything and nothing times out meanwhile.

## Leaderboard

Plain HTTP + JSON on the relay's address: `GET` and `POST /leaderboard/<circuit>/<car>`.

- `<car>` is the car's best-times key (`storeKey`) without its dot, so a physics change that bumps the key starts a fresh
  board with nothing to change on the relay.
- Submissions are sent as `text/plain`, which saves the CORS preflight.
- Laps are trusted beyond plausibility (`checkSubmission`). Making it real would mean replaying the inputs headlessly.
- The game sends only laps the player drove from start to finish (`LapGate`): no autopilot, lead-in, room or dev-flag laps.
- Player ids are never sent back to anyone.

## On Cloudflare (`server/cf/`)

One Durable Object per room and one per leaderboard, on the Free plan.

- Plain WebSockets, not hibernating: cars send 40 states a second, so an object with players is never idle.
- Nothing about a room is stored. An evicted object loses it, and a later `join` gets `noRoom`.
- `performance.now()` only advances after I/O there and has millisecond steps, which adds up to about 1 ms of clock error.
- Workers sockets have no `bufferedAmount`, so states queue for a slow client instead of being dropped.
- The Free plan allows 100,000 requests a day with incoming messages billed 20 to 1: about 13.7 player-hours. Past that,
  joining fails until 00:00 UTC and nothing is charged (limits read 2026-11-17).
- Keep `MAX_PLAYERS` at 24 or less: an object has a soft limit of 1,000 requests a second.

### Deploying

1. `npx wrangler login`
2. `npm run relay:deploy` prints `https://fast-roads-relay.<subdomain>.workers.dev`. It restarts the objects, so everyone in
   a room is disconnected (a reload rejoins). Settings are `vars` in `server/cf/wrangler.jsonc`.
3. Put that address, as `wss://...`, in `.env.production` or `VITE_RELAY_URL`. It is read at build time.
4. `npm run deploy:site` builds and uploads `dist/` as the Worker `fast-roads`.

The Node relay speaks plain `ws://`: a page served over https needs a TLS proxy in front of it.
