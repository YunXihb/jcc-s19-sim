//! Local A1–D7 coordinates always face the opposing team. Only the display has a pixel pitch.
use s19sim::grid::{center, DIST};
use serde::Serialize;

pub const COLUMNS: usize = 7;
pub const ROWS_PER_SIDE: usize = 4;
pub const HALF: usize = ROWS_PER_SIDE * COLUMNS;
pub const CELLS: usize = 2 * HALF;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Board,
    Opponent,
}

impl Side {
    pub fn index(self) -> usize {
        match self {
            Self::Board => 0,
            Self::Opponent => 1,
        }
    }
    pub fn other(self) -> Self {
        match self {
            Self::Board => Self::Opponent,
            Self::Opponent => Self::Board,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub struct Tile(u8);

impl Tile {
    pub fn parse(label: &str) -> Result<Self, String> {
        let value = label.trim().to_ascii_uppercase();
        match value.as_bytes() {
            [row @ b'A'..=b'D', col @ b'1'..=b'7'] => {
                Ok(Self((row - b'A') * COLUMNS as u8 + col - b'1'))
            }
            _ => Err(format!("无效站位 {label:?}，请使用 A1 至 D7")),
        }
    }
    pub fn local(self) -> i32 {
        i32::from(self.0)
    }
    pub fn label(self) -> String {
        format!(
            "{}{}",
            (b'A' + self.0 / COLUMNS as u8) as char,
            1 + self.0 % COLUMNS as u8
        )
    }
    pub fn global(self, side: Side) -> usize {
        match side {
            Side::Board => HALF + self.0 as usize,
            Side::Opponent => HALF - 1 - self.0 as usize,
        }
    }
    pub fn from_global(cell: usize) -> Option<(Side, Self)> {
        if cell >= CELLS {
            return None;
        }
        Some(if cell < HALF {
            (Side::Opponent, Self((HALF - 1 - cell) as u8))
        } else {
            (Side::Board, Self((cell - HALF) as u8))
        })
    }
    pub fn mirror_columns(self) -> Self {
        let row = self.0 / COLUMNS as u8;
        Self((row + 1) * COLUMNS as u8 - 1 - self.0 % COLUMNS as u8)
    }
}

#[derive(Serialize)]
pub struct Hex {
    pub cell: usize,
    pub side: Side,
    pub at: String,
    pub x: f64,
    pub y: f64,
    pub neighbors: Vec<usize>,
}
#[derive(Serialize)]
pub struct Grid {
    pub columns: usize,
    pub rows_per_side: usize,
    pub pitch: f64,
    pub cells: Vec<Hex>,
}
pub fn grid(pitch: f64) -> Result<Grid, String> {
    if !pitch.is_finite() || pitch <= 0. || pitch > 1e6 {
        return Err("显示间距应为 (0, 1000000] 内的有限数".into());
    }
    let cells = (0..CELLS)
        .map(|cell| {
            let (side, tile) = Tile::from_global(cell).unwrap();
            let (x, y) = center(cell);
            Hex {
                cell,
                side,
                at: tile.label(),
                x: f64::from(x) * pitch / 2.,
                y: f64::from(y) * 3f64.sqrt() * pitch / 2.,
                neighbors: (0..CELLS).filter(|&i| DIST[cell][i] == 1).collect(),
            }
        })
        .collect();
    Ok(Grid {
        columns: COLUMNS,
        rows_per_side: ROWS_PER_SIDE,
        pitch,
        cells,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_coordinates_roundtrip_and_rotation_preserves_all_distances() {
        let view = grid(80.).unwrap();
        assert_eq!(view.cells.len(), 56);
        for a in &view.cells {
            let local = Tile::parse(&a.at).unwrap();
            assert_eq!(a.cell, local.global(a.side));
            assert_eq!(55 - a.cell, local.global(a.side.other()));
            assert_eq!(local, local.mirror_columns().mirror_columns());
            for b in &view.cells {
                assert_eq!(DIST[a.cell][b.cell], DIST[55 - a.cell][55 - b.cell]);
                if a.neighbors.contains(&b.cell) {
                    assert!(((a.x - b.x).hypot(a.y - b.y) - 80.).abs() < 1e-8);
                }
            }
        }
        assert!(Tile::from_global(56).is_none());
        assert_eq!(Tile::parse("A4").unwrap().global(Side::Board), 31);
        assert_eq!(Tile::parse("a4").unwrap().global(Side::Opponent), 24);
        for label in ["", "A0", "B8", "AA1", "E1", "Ａ４", "D9"] {
            assert!(Tile::parse(label).is_err());
        }
        for pitch in [0., -1., f64::NAN, f64::INFINITY] {
            assert!(grid(pitch).is_err());
        }
    }
}
