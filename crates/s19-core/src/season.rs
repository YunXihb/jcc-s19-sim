//! jcc-s19-sim only includes the five modules referenced by battle resolution.
pub mod armory;
pub(crate) mod beach;
pub mod items;
pub mod quests;
pub mod tours;

/// Expose the engine's planning suggestion separately from explicit placements.
pub fn suggested_instruments(
    board: &[crate::rules::Piece],
    gear: &[Vec<crate::combat::Gear>],
) -> Vec<i32> {
    suggested_instruments_avoiding(board, gear, 0)
}

/// Like suggested_instruments, excluding the reserved local cells (bits 0–27).
pub fn suggested_instruments_avoiding(
    board: &[crate::rules::Piece],
    gear: &[Vec<crate::combat::Gear>],
    reserved: u32,
) -> Vec<i32> {
    beach::placement(board, gear, [None; 2], reserved)
        .cells
        .into_iter()
        .flatten()
        .collect()
}
