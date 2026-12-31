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
