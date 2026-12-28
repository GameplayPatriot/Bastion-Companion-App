# Official Star Citizen telemetry schema

`api.proto` and `types.proto` are unmodified copies of the telemetry schema
from the official Star Citizen SDK, release sc-5.0.5 for game 5.0.0
(https://github.com/cig-oss/starcitizen-sdk, commit
00ce583d9a1788de2fa23da08b6840db21c7c2a0, `crates/sc-telemetry-proto/proto/sc/game/telemetry/v1/`).
The schema files are unchanged since sc-5.0.4.

They are used under the Star Citizen Developer Terms and Licence in `LICENSE`.
`NOTICE` and `SDK_VERSION.md` come from the same release.

Changes: none to the `.proto` files. `../official.protoset` is the same two
files compiled into a Protocol Buffers descriptor set
(`protoc -I. --include_imports --descriptor_set_out=official.protoset
sc/game/telemetry/v1/api.proto sc/game/telemetry/v1/types.proto`), which
Bastion builds into the app to read the game's telemetry.

Bastion is unofficial and independent. It is neither endorsed nor supported by
Roberts Space Industries or Cloud Imperium Games.
