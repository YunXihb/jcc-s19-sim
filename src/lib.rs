//! Deterministic, headless formation analysis for JCC S19.
pub mod batch;
pub mod board;
pub mod catalog;
pub mod evaluation;
mod input;
pub mod optimization;
pub mod report;
pub mod timed;

pub use input::{DraftSide, Member, Options, Placement, Prepared, Request, Track, TraitCount};
pub use s19sim::profile::{calibration, panel_changes, Ruleset};

#[cfg(test)]
mod regression;
