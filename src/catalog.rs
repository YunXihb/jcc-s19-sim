//! Checked translations between JCC form IDs, Chinese labels and numeric core keys.
use s19sim::combat::Gear;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Reference {
    Id(u32),
    Text(String),
}
impl Reference {
    fn matches(&self, id: u32, name: &str) -> bool {
        match self {
            Self::Id(n) => *n == id,
            Self::Text(s) => s.trim() == name || s.trim().parse::<u32>().ok() == Some(id),
        }
    }
}
#[derive(Debug, Serialize, Deserialize)]
pub struct Hero {
    pub id: u32,
    pub key: usize,
    pub name: String,
    pub traits: Vec<u32>,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct Item {
    pub id: u32,
    pub name: String,
    pub tag: Gear,
    pub trait_id: Option<u32>,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct Trait {
    pub id: u32,
    pub name: String,
    pub thresholds: Vec<usize>,
    pub group: Option<usize>,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct Catalog {
    pub heroes: Vec<Hero>,
    pub items: Vec<Item>,
    pub traits: Vec<Trait>,
}

pub static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../data/catalog.json")).expect("invalid bundled catalog")
});

impl Catalog {
    pub fn hero(&self, r: &Reference) -> Result<&Hero, String> {
        let mut v = self.heroes.iter().filter(|h| r.matches(h.id, &h.name));
        let Some(one) = v.next() else {
            return Err(format!("未收录的棋子 {r:?}，请用中文名或四位形态编号"));
        };
        if let Some(other) = v.next() {
            return Err(format!(
                "{} 有多个形态，请用编号 {} 或 {}",
                one.name, one.id, other.id
            ));
        }
        Ok(one)
    }
    pub fn item(&self, r: &Reference) -> Result<&Item, String> {
        self.items
            .iter()
            .find(|it| r.matches(it.id, &it.name))
            .ok_or_else(|| format!("未适配的装备 {r:?}，请查看 catalog"))
    }
}
