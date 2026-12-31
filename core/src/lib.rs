//! Bastion – core engine.
//!
//! Everything that does not need a window lives here so it can be tested on
//! its own: the Star Citizen gRPC telemetry client, schema extraction from the
//! game executable, the Game.log tailer and kill parser, the aUEC ledger,
//! the UEX Corp API client and local storage.

pub mod i18n;
pub mod applog;
pub mod blueprints;
pub mod cargo;
pub mod channels;
pub mod contracts;
pub mod playtime;
pub mod diagnostics;
pub mod engine;
pub mod bugreport;
pub mod events;
pub mod gamelog;
pub mod images;
pub mod keybinds;
pub mod json;
pub mod ledger;
pub mod loadout;
pub mod names;
pub mod places;
pub mod problems;
pub mod rs;
pub mod schema;
pub mod settings;
pub mod shards;
pub mod ships;
pub mod stash;
pub mod store;
pub mod telemetry;
pub mod timers;
pub mod counters;
pub mod uex;
pub mod updater;

pub use engine::Engine;
pub use events::CoreEvent;
