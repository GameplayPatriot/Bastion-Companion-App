# SDK version

| Item | Value |
|---|---|
| Game version | Star Citizen Alpha 5.0.0 |
| Telemetry schema | `sc.game.telemetry.v1` |
| Rust crates | 0.2.1 |
| Telemetry Viewer | 0.2.1 |

## Changes in sc-5.0.5

The telemetry schema is unchanged from sc-5.0.4.

### Fixed

- `sc-telemetry-client` increases the wait between reconnect attempts
  when connections are slow to fail, for example on Windows while the
  game isn't running. Before this fix, the wait stayed at about 1 second.
  If the game starts during a long wait, an app can take up to about
  36 seconds to connect. To connect sooner, call
  `GameTask::reconnect_now` or set `Dial::fast_until`. Thanks to
  @eugenebednik for the report and the fix
  ([#7](https://github.com/cig-oss/starcitizen-sdk/issues/7),
  [#8](https://github.com/cig-oss/starcitizen-sdk/pull/8)).
- `sc-telemetry-client` and the Telemetry Viewer detect a lost connection
  when the game's computer goes offline without closing the link. The
  system probes a link after 10 seconds of silence. On Linux, the link
  ends after about 30 seconds without an answer. Windows uses its own
  number of probes.

### Added

- `sc-telemetry-client` exports `KEEPALIVE_IDLE`, `KEEPALIVE_INTERVAL`,
  and `KEEPALIVE_PROBES`.

### Documentation

- The README introduces the SDK, links to the official and developer
  sites, and explains how to take part.

## Schema source

The `.proto` files in `crates/sc-telemetry-proto/proto` are copies of the
game source at these revisions:

| File | Revision |
|---|---|
| `sc/game/telemetry/v1/api.proto` | Perforce change 13359035, plus the comment fix in pending change 13422319 |
| `sc/game/telemetry/v1/types.proto` | Perforce change 13267051 |
