# Upstream numerical core

Source is [HayatoKanee/tft-s19-sim at c2856c4](https://github.com/HayatoKanee/tft-s19-sim/tree/c2856c45a23456cce6ed61591aa67625d52704ae), distributed under [Apache-2.0](LICENSE). Original authors retain their rights.

The initial import keeps the combat, grid, study, random number, and unit code, the five season modules used by combat, their numerical tables, and two test fixtures. Each of these files was checked against its Git blob at the pinned revision. The crate manifest and module roots are local. The original viewer, portraits, web files, full match runner, economy, and training interface are excluded.

The first commit is the upstream reference. Follow-on commits identify local edits at the top of affected files. To review the delta, run `git diff $(git rev-list --max-parents=0 HEAD) HEAD -- crates/s19-core` from the project root.
