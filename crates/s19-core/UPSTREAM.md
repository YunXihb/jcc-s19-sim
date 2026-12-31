# Upstream numerical core

Source is [HayatoKanee/tft-s19-sim at c2856c4](https://github.com/HayatoKanee/tft-s19-sim/tree/c2856c45a23456cce6ed61591aa67625d52704ae), distributed under [Apache-2.0](LICENSE). Original authors retain their rights.

The initial import keeps the combat, grid, study, random number, and unit code, the five season modules used by combat, their numerical tables, and two test fixtures. Each of these files was checked against its Git blob at the pinned revision. The crate manifest and module roots are local. The original viewer, portraits, web files, full match runner, economy, and training interface are excluded.

The first commit is the upstream reference. Local edits to imported files are marked at the top of each file. To review changes including the working tree, run `git diff $(git rev-list --max-parents=0 HEAD) -- crates/s19-core` from the project root. Check `git status --short -- crates/s19-core` for new files.

Local work adds per-battle numerical profiles, event and damage reporting, timed equipment logs, geometry experiments, and tests. The optional JCC mitigation experiments default to off. The [calibration record](../../docs/校准与实测.md) lists numerical sources, observed differences, and unresolved mechanics. The workbench, observations, and recording analysis are maintained outside this crate.
