//! Exercise the routes that turn the patch operands into actual combat events.
use super::*;
use crate::profile::{Ruleset, Tuning};

fn fight(key: usize, star: usize, items: Vec<Gear>, ruleset: Ruleset) -> Fight {
    let team = [Piece(key, star, 3, vec![]), Piece(0, 1, 7, vec![])];
    let enemy = [Piece(35, 1, 3, vec![]), Piece(9, 1, 4, vec![])];
    let battle = Battle {
        left: &team,
        right: &enemy,
        perks: [&[], &[]],
        stage: 3,
        scale: 100,
        loss: 6,
    };
    let gear = [items, vec![]];
    Fight::new(
        &battle,
        &mut Random::seed(&[3]),
        Model::Calibrated,
        StudyInputs {
            gear: [&gear, &[]],
            tuning: Tuning {
                ruleset,
                ..Tuning::default()
            },
            ..StudyInputs::default()
        },
        None,
    )
}

#[test]
fn jhin_uses_the_rank_base_for_both_clock_and_bonus_conversion() {
    for (rule, star, speed) in [
        (Ruleset::Tft, 3, 84),
        (Ruleset::Jcc, 2, 84),
        (Ruleset::Jcc, 3, 104),
    ] {
        let mut fight = fight(55, star, vec![], rule);
        let u = &mut fight.units[0];
        assert_eq!(u.tempo, speed);
        assert_eq!(u.bonus_speed_pct(0), 0);
        u.charge = 0;
        u.recharge(1, 0, Model::Calibrated);
        assert_eq!(u.charge, speed);
    }
}

#[test]
fn jcc_disco_frenzy_fires_on_fifth_not_fourth_cast() {
    let mut f = fight(81, 1, vec![], Ruleset::Jcc);
    let before = f.units[1].tempo;
    for count in 1..=6 {
        f.cast(0, 2, &[2, 3]);
        assert_eq!(f.units[0].casts, count);
        let delta = if count < 5 {
            0
        } else {
            round(f.units[1].stats().speed * 125)
        };
        assert_eq!(f.units[1].tempo, before + delta);
    }
}

#[test]
fn vi_budget_is_split_once_and_only_once() {
    for (star, n, direct, nearby) in [(1, 5, 130, 35), (2, 5, 200, 55), (3, 40, 8000, 500)] {
        let mut f = fight(87, star, vec![], Ruleset::Jcc);
        let amount = f.units[0].stats().power[star - 1];
        f.fists(0, 2, &[2, 3], amount);
        for (target, per_hit) in [(2, direct), (3, nearby)] {
            let all: Vec<_> = f
                .pending
                .iter()
                .flatten()
                .filter(|h| h.dst == target)
                .map(|h| h.raw)
                .collect();
            assert_eq!(all, vec![per_hit; n]);
        }
    }
}

#[test]
fn horn_temporarily_changes_mana_cost_and_has_no_free_attack_mana() {
    let mut f = fight(34, 1, vec![Gear::Horn], Ruleset::Jcc);
    let base = f.units[0].stats().cap;
    assert_eq!(f.units[0].cap, base + 130);
    assert_eq!(f.units[0].study.as_ref().unwrap().items.mana_on_hit, 0);
    f.now = 121;
    f.cast(0, 2, &[2, 3]);
    assert_eq!(f.units[0].cap, base);
    assert!(!f.units[0].wears(Gear::Horn));
    assert_eq!(f.units[0].study.as_ref().unwrap().items.mana_on_hit, 0);
}

#[test]
fn effective_item_bonuses_are_not_applied_twice() {
    for (item, expected) in [
        (Gear::Bloodthirster, 20),
        (Gear::Gunblade, 15),
        (Gear::SeekersArmguard, 25),
    ] {
        let f = fight(35, 1, vec![item], Ruleset::Jcc);
        assert_eq!(f.units[0].vamp, expected);
    }
}

#[test]
fn rock_emblem_changes_critical_multiplier_only_in_jcc() {
    for rule in [Ruleset::Tft, Ruleset::Jcc] {
        let baseline = fight(35, 1, vec![], rule);
        let equipped = fight(35, 1, vec![Gear::RockEmblem], rule);
        let (a, b) = (&baseline.units[0], &equipped.units[0]);
        let bonus = (b.crit - a.crit, b.crit_percent() - a.crit_percent());
        assert_eq!(
            bonus,
            if rule == Ruleset::Jcc {
                (0, 20)
            } else {
                (20, 0)
            }
        );
        assert_eq!(b.max - a.max, 250);
    }
}

#[test]
fn mundo_healing_and_damage_scale_independently() {
    let recovery = |rule, power| {
        let mut f = fight(74, 1, vec![], rule);
        let u = &mut f.units[0];
        u.power = power;
        u.max = 2000;
        u.hp = 100;
        u.recover_mundo(0);
        let mut damage = vec![];
        for t in 1..=20 {
            if let Some(pulse) = u.recovery_tick(t) {
                damage.push(pulse.damage);
            }
        }
        (u.hp - 100, damage)
    };
    // At 2,000 HP the JCC sheet gives 450 + 12% max HP at either AP.
    assert_eq!(recovery(Ruleset::Jcc, 100), (690, vec![32; 5]));
    assert_eq!(recovery(Ruleset::Jcc, 200), (690, vec![44; 5]));
    assert_eq!(recovery(Ruleset::Tft, 200), (1050, vec![44; 5]));
}

fn duel_fight(left: &[Piece], right: &[Piece], left_gear: &[Vec<Gear>], ruleset: Ruleset) -> Fight {
    let battle = Battle {
        left,
        right,
        perks: [&[], &[]],
        stage: 3,
        scale: 100,
        loss: 6,
    };
    Fight::new(
        &battle,
        &mut Random::seed(&[7]),
        Model::Calibrated,
        StudyInputs {
            gear: [left_gear, &[]],
            tuning: Tuning {
                ruleset,
                ..Tuning::default()
            },
            ..StudyInputs::default()
        },
        None,
    )
}

#[test]
fn h1_ahri_foxfire_progresses_6_8_10_12_14_and_adds_heart_at_cap() {
    // 2-star Ahri (key 49): orb sequence 6, 8, 10, 12, 14, 14 (40 dmg each at 100 AP);
    // 350-damage heart bonus fires on reaching 14 orbs (cast 5 at 2★, cast 3 at 3★).
    for (star, expected_counts, expected_orb, expected_heart) in [
        (2, [6usize, 8, 10, 12, 14, 14], 40, 350),
        (3, [6usize, 10, 14, 14, 14, 14], 400, 2000),
    ] {
        let mut f = duel_fight(
            &[Piece(49, star, 24, vec![])],
            &[Piece(35, 2, 3, vec![]), Piece(53, 2, 4, vec![])],
            &[vec![]],
            Ruleset::Jcc,
        );
        for (cast_idx, &want_orbs) in expected_counts.iter().enumerate() {
            f.pending.iter_mut().for_each(Vec::clear);
            f.cast(0, 1, &[1, 2]);
            let queued: Vec<_> = f.pending.iter().flatten().copied().collect();
            let orbs: Vec<_> = queued.iter().filter(|h| h.raw == expected_orb).collect();
            let hearts: Vec<_> = queued.iter().filter(|h| h.raw == expected_heart).collect();
            assert_eq!(
                orbs.len(),
                want_orbs,
                "star={star} cast={} orb count",
                cast_idx + 1
            );
            assert_eq!(
                hearts.len(),
                usize::from(want_orbs == 14),
                "star={star} cast={} heart bonus",
                cast_idx + 1
            );
            if want_orbs == 14 {
                // Full-stack 14 orbs split across targets within 2 hexes (both foes 1 and 2).
                assert!(orbs.iter().any(|h| h.dst == 1) && orbs.iter().any(|h| h.dst == 2));
            } else {
                assert!(orbs.iter().all(|h| h.dst == 1));
            }
        }
    }
}

#[test]
fn h2_jhin_four_shot_cycle_pierce_at_13_and_voices_at_17() {
    // 2-star Jhin (key 55) at D4 (local 24 -> global 52) facing two collinear foes along col 3:
    // Braum at A4 (opp local 3 -> global 24) and Garen behind at C4 (opp local 17 -> global 10).
    // Shots 1..4 count down mana 3,2,1,0; shot 4 empowers with JCC 2★ +132% AD +21% AP;
    // shot 12 still hits only front foe (no pierce) while shot 13 pierces through to foe 2;
    // shot 17 escalates violin voices from 1..3 up to 4 per pierced target.
    let mut f = duel_fight(
        &[Piece(55, 2, 24, vec![])],
        &[Piece(35, 2, 3, vec![]), Piece(53, 2, 17, vec![])],
        &[vec![]],
        Ruleset::Jcc,
    );
    f.units[0].crit = 0; // eliminate crit randomness for exact formula check
    f.units[1].max = 100_000;
    f.units[1].hp = 100_000;
    f.units[2].max = 100_000;
    f.units[2].hp = 100_000;

    let ad = f.units[0].ad_x2() + 2 * (f.units[0].bonus_speed_pct(f.now) * 4 / 5);
    let expected_base = f.units[0].attack * ad / 200;
    let expected_violin = 40 * ad / 200;
    let expected_fourth = expected_base + (132 * ad + 2 * 21 * f.units[0].power) / 200;

    for shot in 1..=17 {
        f.pending.iter_mut().for_each(Vec::clear);
        f.units[0].charge = 400;
        f.basic(0, 1);
        let queued: Vec<_> = f.pending.iter().flatten().copied().collect();
        let expected_mana = 4 - ((shot - 1) % 4 + 1);
        assert_eq!(f.units[0].mana, expected_mana, "shot {shot}");

        let foe1: Vec<_> = queued.iter().copied().filter(|h| h.dst == 1).collect();
        let foe2: Vec<_> = queued.iter().copied().filter(|h| h.dst == 2).collect();
        let main1 = foe1.iter().find(|h| h.basic).expect("main hit on foe 1");
        let violins1: Vec<_> = foe1.iter().filter(|h| !h.basic).collect();

        if shot % 4 == 0 {
            assert_eq!(f.units[0].action, "empowered", "shot {shot}");
            assert_eq!(main1.raw, expected_fourth, "shot {shot} 4th-shot formula");
        } else {
            assert_eq!(main1.raw, expected_base, "shot {shot} base shot");
        }
        assert!(violins1.iter().all(|h| h.raw == expected_violin));

        match shot {
            1 => {
                assert_eq!(violins1.len(), 1, "shot 1 has 1 violin voice");
                assert!(foe2.is_empty(), "shot 1 does not pierce");
            }
            4 => {
                assert_eq!(violins1.len(), 3, "shot 4 caps at 3 violin voices");
                assert!(foe2.is_empty(), "shot 4 does not pierce");
            }
            12 => {
                assert_eq!(violins1.len(), 3, "shot 12 still has 3 violin voices");
                assert!(foe2.is_empty(), "shot 12 does not pierce yet");
            }
            13 => {
                assert_eq!(violins1.len(), 1, "shot 13 resets cycle count to 1 voice");
                assert_eq!(
                    foe2.len(),
                    2,
                    "shot 13 activates line piercing onto backline foe 2 (1 main + 1 violin)"
                );
                assert_eq!(foe2[0].raw, expected_base * 40 / 100);
            }
            17 => {
                assert_eq!(
                    violins1.len(),
                    4,
                    "shot 17 escalates violin voices strictly past 3 (1 -> 4)"
                );
                assert_eq!(
                    foe2.len(),
                    5,
                    "shot 17 pierces with escalated 4 voices onto foe 2 (1 main + 4 violins)"
                );
            }
            _ => {}
        }
    }
}

#[test]
fn h3_braum_shield_523_expires_at_4s_and_stuns_adjacent_only() {
    // 2-star Braum (key 35): bare HP 1980, shield = 325 + 10% * 1980 = 523 for 16 ticks (4s).
    // Adjacent foe takes 180 magic base + 6-tick (1.5s) stun; distant foe takes neither.
    let mut f = duel_fight(
        &[Piece(35, 2, 3, vec![])],
        &[Piece(53, 2, 3, vec![]), Piece(55, 2, 27, vec![])],
        &[vec![]],
        Ruleset::Jcc,
    );
    assert_eq!(f.units[0].max, 1980);
    assert_eq!(f.dist(0, 1), 1);
    assert!(f.dist(0, 2) > 1);
    let cast_t = f.now;
    f.cast(0, 1, &[1, 2]);
    assert_eq!(f.units[0].shield, 523);
    assert_eq!(f.units[0].expires, cast_t + 16);

    // Queued spell hits hit adjacent foe (1) with raw=180 & stun=6, never distant foe (2).
    let hits: Vec<_> = f.pending.iter().flatten().copied().collect();
    assert!(hits
        .iter()
        .any(|h| h.dst == 1 && h.raw == 180 && h.stun == 6 && h.school == School::Magic));
    assert!(!hits.iter().any(|h| h.dst == 2));

    // Advance clock directly to verify shield persists through tick 15 and clears at tick 16 (4.0 s).
    f.pending.iter_mut().for_each(Vec::clear);
    f.now = cast_t + 15;
    f.begin_tick();
    assert_eq!(f.units[0].shield, 523, "shield must still hold at tick 15");
    f.now = cast_t + 16;
    f.begin_tick();
    assert_eq!(
        f.units[0].shield, 0,
        "shield must expire at tick 16 (4.0 s)"
    );
}

#[test]
fn h4_garen_heal_truncates_to_715_distinguishes_overheal_and_applies_weaken() {
    // 2-star Garen (key 53): bare HP 2340; 435 + 2340 * 12 / 100 = 715 (integer truncation,
    // vs 715.8 rounded to 716 in tooltip). Wave hits apply 16-tick (4.0 s) weaken.
    let mut f = duel_fight(
        &[Piece(53, 2, 3, vec![])],
        &[Piece(35, 2, 3, vec![])],
        &[vec![]],
        Ruleset::Jcc,
    );
    assert_eq!(f.units[0].max, 2340);
    // Case A: enough missing HP -> full theoretical 715 heal.
    f.units[0].hp = 1000;
    f.cast(0, 1, &[1]);
    assert_eq!(f.units[0].hp - 1000, 715);
    // Settle the wave packet and check weaken duration (16 ticks = 4.0 s in Calibrated).
    let wave: Vec<_> = f.pending.iter_mut().flat_map(|q| q.drain(..)).collect();
    assert!(wave.iter().any(|h| h.dst == 1 && h.weaken));
    f.settle(wave);
    assert_eq!(f.units[1].weaken, f.now + 16);

    // Case B: near full HP (200 missing) -> effective heal capped at 200 (515 overheal).
    f.units[0].hp = 2140;
    f.cast(0, 1, &[1]);
    assert_eq!(f.units[0].hp, 2340);
}

#[test]
fn h5_shield_40_hp_30_hit_100_splits_40_30_30_and_dies_once() {
    let mut f = duel_fight(
        &[Piece(55, 2, 24, vec![])],
        &[Piece(35, 2, 3, vec![])],
        &[vec![]],
        Ruleset::Jcc,
    );
    f.ledger = Some(Ledger {
        damage: Some(vec![]),
        ..Default::default()
    });
    f.units[1].hp = 30;
    f.units[1].shield = 40;
    let hit = Hit {
        school: School::True,
        ..Hit::new(0, 1, 100, false)
    };
    f.settle(vec![hit]);
    let rec = &f.ledger.as_ref().unwrap().damage.as_ref().unwrap()[0];
    assert_eq!(rec.after_defense, 100);
    assert_eq!(rec.contact.absorbed, 40);
    assert_eq!(rec.contact.hp_lost, 30);
    assert_eq!(rec.contact.overkill, 30);
    assert_eq!(f.units[0].dealt, 30);
    assert_eq!(f.units[0].dealt_to_shields, 40);
    assert_eq!(f.units[0].dealt + f.units[0].dealt_to_shields, 70);
    assert_eq!(f.units[1].hp, 0);
    assert_eq!(f.units[1].shield, 0);
    // A subsequent hit onto the dead target produces no second death or damage.
    f.settle(vec![Hit {
        school: School::True,
        ..Hit::new(0, 1, 50, false)
    }]);
    assert_eq!(f.ledger.as_ref().unwrap().damage.as_ref().unwrap().len(), 1);
}

#[test]
fn t3_guardian_aura_holds_during_lethal_batch_and_drops_after() {
    // 2 Guardians (Lillia key 6 + Leona key 58) grant team aura; killing Leona keeps aura
    // while Lillia lives; killing Lillia preserves aura for simultaneous hits in the same batch,
    // then removes aura once the batch settles.
    let mut f = duel_fight(
        &[
            Piece(6, 2, 2, vec![]),
            Piece(58, 2, 4, vec![]),
            Piece(49, 2, 26, vec![]),
        ],
        &[Piece(55, 2, 24, vec![])],
        &[vec![], vec![], vec![]],
        Ruleset::Jcc,
    );
    let ahri_armor_with_aura = f.units[2].armor;
    let aura_val = f.units[2].aura;
    assert!(aura_val > 0, "2 Guardians must grant team armor/MR aura");
    assert!(f.units[0].armor > f.units[0].stats().armor + aura_val);

    // Clear any K/DA opening shields so lethal true hits actually kill each Guardian.
    f.units[0].shield = 0;
    f.units[1].shield = 0;

    // Kill first Guardian (Leona, index 1): aura remains because Lillia (index 0) is alive.
    f.units[1].hp = 1;
    f.settle(vec![Hit {
        school: School::True,
        ..Hit::new(3, 1, 10, false)
    }]);
    assert_eq!(f.units[1].hp, 0);
    assert_eq!(f.units[2].aura, aura_val);
    assert_eq!(f.units[2].armor, ahri_armor_with_aura);

    // Simultaneous batch: hit kills last Guardian (index 0) AND hits Ahri (index 2) in same batch.
    // Ahri still has the aura during this batch; after settle(), aura drops to 0.
    f.ledger = Some(Ledger {
        damage: Some(vec![]),
        ..Default::default()
    });
    f.units[0].hp = 1;
    f.settle(vec![
        Hit {
            school: School::True,
            ..Hit::new(3, 0, 10, false)
        },
        Hit::new(3, 2, 100, false),
    ]);
    let ahri_hit = f
        .ledger
        .as_ref()
        .unwrap()
        .damage
        .as_ref()
        .unwrap()
        .iter()
        .find(|d| d.contact.target == 2)
        .unwrap();
    assert_eq!(
        ahri_hit.resistance, ahri_armor_with_aura,
        "simultaneous hit in lethal batch still sees Guardian aura"
    );
    assert_eq!(f.units[2].aura, 0);
    assert_eq!(f.units[2].armor, ahri_armor_with_aura - aura_val);
}

#[test]
fn t4_country_alistar_requires_strictly_over_450_bonus_hp() {
    // Country (517) Alistar (key 50): opening passive grants personal.durability = 15 ONLY when
    // max_hp - base_hp > 450 (450 -> 0, 451 -> 15!).
    let durability_with_extra = |extra_hp: u16| {
        let left = [Piece(50, 2, 3, vec![])];
        let right = [Piece(35, 2, 3, vec![])];
        let battle = Battle {
            left: &left,
            right: &right,
            perks: [&[], &[]],
            stage: 3,
            scale: 100,
            loss: 6,
        };
        let history = AugmentHistory {
            units: vec![HolderHistory {
                cell: 3,
                boosts: crate::season::items::Boosts {
                    health: extra_hp,
                    ..Default::default()
                },
                ..Default::default()
            }],
            ..Default::default()
        };
        let f = Fight::new(
            &battle,
            &mut Random::seed(&[7]),
            Model::Calibrated,
            StudyInputs {
                history: [Some(&history), None],
                tuning: Tuning {
                    ruleset: Ruleset::Jcc,
                    ..Tuning::default()
                },
                ..StudyInputs::default()
            },
            None,
        );
        f.units[0]
            .study
            .as_ref()
            .map_or(0, |s| s.personal.durability)
    };
    assert_eq!(
        durability_with_extra(450),
        0,
        "450 bonus HP must NOT trigger Country"
    );
    assert_eq!(
        durability_with_extra(451),
        15,
        "451 bonus HP MUST trigger Country (+15% durability)"
    );
}

// The 19.2e notice lists simultaneous hits for these three champions.
// This is a model regression, not evidence that the live game is correct.
#[test]
fn duplicate_casters_keep_separate_same_tick_contacts() {
    for (key, expected) in [(25, 300), (22, 440), (34, 265)] {
        let left = [Piece(key, 1, 0, vec![]), Piece(key, 1, 1, vec![])];
        let right = [Piece(6, 1, 0, vec![])];
        let battle = Battle {
            left: &left,
            right: &right,
            perks: [&[], &[]],
            stage: 3,
            scale: 100,
            loss: 6,
        };
        let mut f = Fight::new(
            &battle,
            &mut Random::seed(&[7]),
            Model::Calibrated,
            StudyInputs {
                tuning: Tuning {
                    ruleset: Ruleset::Jcc,
                    ..Tuning::default()
                },
                ..Default::default()
            },
            Some(Ledger::default()),
        );
        for u in &mut f.units[..2] {
            u.power = 100;
            u.amp = 100;
            u.crit = 0;
            u.encore = 0;
        }
        let v = &mut f.units[2];
        v.hp = 10_000;
        v.max = 10_000;
        v.resist = 0;
        v.shield = 0;
        f.trigger = Trigger::Cast;
        f.cast(0, 2, &[2]);
        f.cast(1, 2, &[2]);
        let ticks: Vec<_> = f
            .pending
            .iter()
            .enumerate()
            .filter_map(|(tick, row)| (!row.is_empty()).then_some(tick))
            .collect();
        assert_eq!(ticks.len(), 1, "key {key}");
        f.now = ticks[0] as i32;
        let hits = std::mem::take(&mut f.pending[ticks[0]]);
        f.settle(hits);
        let contacts = &f.ledger.as_ref().unwrap().contacts;
        let mut settled: Vec<_> = contacts
            .iter()
            .map(|c| (c.source, c.target, c.displayed))
            .collect();
        settled.sort_unstable();
        assert_eq!(
            settled,
            vec![(0, 2, expected), (1, 2, expected)],
            "key {key}"
        );
        assert_eq!(f.units[2].hp, 10_000 - 2 * expected);
    }
}

#[test]
fn ezreal_splash_keeps_primary_and_adjacent_packets() {
    let mut f = fight(18, 1, vec![], Ruleset::Jcc);
    f.ledger = Some(Ledger::default());
    f.units[0].power = 100;
    f.units[0].bonus = 0;
    f.units[0].amp = 100;
    f.units[0].crit = 0;
    f.units[0].encore = 0;
    for v in &mut f.units[2..] {
        v.hp = 10_000;
        v.max = 10_000;
        v.armor = 0;
        v.shield = 0;
    }
    assert_eq!(f.dist(2, 3), 1);
    f.trigger = Trigger::Cast;
    f.cast(0, 2, &[2, 3]);
    f.now = 4;
    let hits = std::mem::take(&mut f.pending[4]);
    f.settle(hits);
    let mut contacts: Vec<_> = f
        .ledger
        .unwrap()
        .contacts
        .iter()
        .map(|c| (c.source, c.target, c.displayed))
        .collect();
    contacts.sort_unstable();
    assert_eq!(contacts, vec![(0, 2, 253), (0, 3, 83)]);
}
