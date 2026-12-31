//! Sparse health observations are evidence, never battle inputs. Match the
//! nearest frame and hold the terminal state if a simulation finishes early.
use super::Actual;
use crate::{batch::Batch, report::STEP_MS, Prepared};
use s19sim::combat::LIMIT;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HealthReading {
    pub actor: usize,
    pub at_ms: u32,
    pub percent: f64,
}

#[derive(Debug, Serialize)]
pub struct HealthCheck {
    pub actor: usize,
    pub at_ms: u32,
    pub tick: usize,
    pub observed_pct: f64,
    pub mean_pct: f64,
    pub min_pct: f64,
    pub max_pct: f64,
    pub error_pp: f64,
    pub ended_before: u32,
}

impl Prepared {
    pub(super) fn sample_health(
        &self,
        runs: u32,
        actual: &Actual,
        actors: usize,
    ) -> Result<(Batch<'_>, Vec<HealthCheck>), String> {
        if actual.health.is_empty() {
            return Ok((self.sample(runs)?, vec![]));
        }
        let step = STEP_MS as u32;
        let mut seen = BTreeSet::new();
        let mut points = Vec::with_capacity(actual.health.len());
        for reading in &actual.health {
            let HealthReading {
                actor,
                at_ms,
                percent,
            } = *reading;
            if actor >= actors || !(0.0..=100.0).contains(&percent) {
                return Err("血量观测的开局编号越界或百分比超出 0 至 100".into());
            }
            if at_ms > step * LIMIT as u32 || actual.duration_ms.is_some_and(|end| at_ms > end) {
                return Err("血量观测晚于战斗结束或超过推演上限".into());
            }
            let tick = ((at_ms + step / 2) / step) as usize;
            if !seen.insert((actor, tick)) {
                return Err(format!(
                    "棋子 {actor} 在第 {tick} 步有多条血量观测，请保留一条"
                ));
            }
            points.push(HealthCheck {
                actor,
                at_ms,
                tick,
                observed_pct: percent,
                mean_pct: 0.,
                min_pct: 100.,
                max_pct: 0.,
                error_pp: 0.,
                ended_before: 0,
            });
        }
        points.sort_by_key(|p| (p.actor, p.tick));
        let batch = self.sample_frames(runs, |run, maxima| {
            for p in &mut points {
                let i = p.tick.min(run.ticks as usize);
                if i < p.tick {
                    p.ended_before += 1;
                }
                let hp = run
                    .frames
                    .get(i)
                    .and_then(|f| f.get(p.actor))
                    .ok_or("缺少生命记录")?
                    .1;
                let cap = *maxima
                    .get(i)
                    .and_then(|f| f.get(p.actor))
                    .filter(|&&v| v > 0)
                    .ok_or("生命上限记录无效")?;
                let pct = 100.0 * f64::from(hp.clamp(0, cap)) / f64::from(cap);
                p.mean_pct += pct;
                p.min_pct = p.min_pct.min(pct);
                p.max_pct = p.max_pct.max(pct);
            }
            Ok(())
        })?;
        for p in &mut points {
            p.mean_pct /= f64::from(runs);
            p.error_pp = p.mean_pct - p.observed_pct;
        }
        Ok((batch, points))
    }
}
