//! Record actual relocation decisions, including a skill resolving on its original hex.
use super::Fight;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MovementKind {
    Walk,
    OpeningJump,
    Sweep,
    Strafe,
    Dive,
    Cross,
    Land,
    Return,
    Pull,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Movement {
    pub tick: i32,
    pub actor: usize,
    pub kind: MovementKind,
    pub from: usize,
    pub to: usize,
    /// Target of the move, or the pulling unit for a forced pull.
    pub related: Option<usize>,
}

impl Fight {
    pub(super) fn relocate(
        &mut self,
        actor: usize,
        to: usize,
        kind: MovementKind,
        related: Option<usize>,
    ) {
        if let Some(ledger) = self.ledger.as_mut() {
            ledger.movements.push(Movement {
                tick: self.now,
                actor,
                kind,
                from: self.units[actor].cell,
                to,
                related,
            });
        }
        self.units[actor].cell = to;
    }
}
