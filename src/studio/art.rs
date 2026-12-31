// Adapted from HayatoKanee/tft-s19-sim (c2856c4) viewer/art.rs for AlphaJCC S19.
// Embeds the 94 champion portraits from web/portraits/ (Data Dragon 16.24.1; see
// web/portraits/NOTICE.md) and maps zero-based upstream unit keys to JCC hero IDs.
use jcc_s19_sim::catalog::CATALOG;
use std::sync::LazyLock;

macro_rules! pictures {
    ($($i:literal),*) => { &[$(include_bytes!(concat!("../../web/portraits/", stringify!($i), ".png")).as_slice()),*] };
}

const ICONS: &[&[u8]] = pictures!(
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
    26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49,
    50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73,
    74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93
);

pub(super) fn data_url(bytes: &[u8]) -> Result<String, &'static str> {
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "webp"
    } else {
        return Err("expected PNG, JPEG or WebP");
    };
    const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut uri = format!("data:image/{mime};base64,");
    uri.reserve(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = u32::from_be_bytes([0, c[0], *c.get(1).unwrap_or(&0), *c.get(2).unwrap_or(&0)]);
        for i in 0..4 {
            uri.push(if i > c.len() {
                '='
            } else {
                B64[((n >> (18 - 6 * i)) & 63) as usize] as char
            });
        }
    }
    Ok(uri)
}

/// Compact deterministic JSON array of `[jcc_hero_id, "data:image/png;base64,..."]`
/// in catalog order (`CATALOG.heroes`), matching `tools/build_grid_converter.mjs` byte-for-byte.
pub(super) fn bundled_portraits_json() -> &'static str {
    static CACHE: LazyLock<String> = LazyLock::new(|| {
        assert_eq!(CATALOG.heroes.len(), ICONS.len(), "portrait count mismatch");
        let mut out = String::with_capacity(5_300_000);
        out.push('[');
        for (idx, hero) in CATALOG.heroes.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            let bytes = ICONS[hero.key];
            let uri = data_url(bytes).expect("bundled portrait PNG");
            out.push('[');
            out.push_str(&hero.id.to_string());
            out.push_str(",\"");
            out.push_str(&uri);
            out.push_str("\"]");
        }
        out.push(']');
        out
    });
    CACHE.as_str()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn all_94_bundled_portraits_match_jcc_hero_ids() {
        let parsed: Value = serde_json::from_str(bundled_portraits_json()).unwrap();
        let rows = parsed.as_array().unwrap();
        assert_eq!(rows.len(), 94);
        assert_eq!(rows.len(), CATALOG.heroes.len());

        let mut kda_akali = None;
        let mut td_akali = None;
        for (row, hero) in rows.iter().zip(&CATALOG.heroes) {
            let pair = row.as_array().unwrap();
            assert_eq!(pair[0].as_u64().unwrap(), u64::from(hero.id));
            let uri = pair[1].as_str().unwrap();
            assert!(uri.starts_with("data:image/png;base64,iVBOR"));
            if hero.id == 5550 {
                kda_akali = Some(uri.to_owned());
            } else if hero.id == 5551 {
                td_akali = Some(uri.to_owned());
            }
        }
        assert!(kda_akali.is_some() && td_akali.is_some());
        assert_ne!(
            kda_akali, td_akali,
            "K/DA Akali (5550) and True Damage Akali (5551) must keep distinct portraits"
        );
    }

    #[test]
    fn restrict_formats_and_pad_base64() {
        for (bytes, tail) in [
            (b"\xff\xd8\xff".as_slice(), "/9j/"),
            (b"\xff\xd8\xffa", "/9j/YQ=="),
            (b"\xff\xd8\xffab", "/9j/YWI="),
        ] {
            assert_eq!(
                data_url(bytes).unwrap(),
                format!("data:image/jpeg;base64,{tail}")
            );
        }
        assert!(data_url(b"<svg/>").is_err());
    }
}
