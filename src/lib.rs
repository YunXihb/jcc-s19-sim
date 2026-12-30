//! Deterministic, headless formation analysis for JCC S19.
pub mod batch;
pub mod board;
pub mod catalog;
mod input;
pub mod report;

pub use input::{Member, Options, Placement, Prepared, Request, Track, TraitCount};
pub use s19sim::profile::{panel_changes, Ruleset};

#[cfg(test)]
mod regression;
