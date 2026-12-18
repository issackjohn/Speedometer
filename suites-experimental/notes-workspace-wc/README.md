# Notes Workspace

A Web Components and IndexedDB experimental workload modeling a three-pane notes workspace across two storage adapters:

-   `NotesWorkspace-WebComponents-IndexedDB` (native IndexedDB)
-   `NotesWorkspace-WebComponents-DexieJS` (Dexie `4.4.7`, `Dexie.debug = false`, genuine `Table` / `Collection` / `bulk*` APIs)

## Run and test

```sh
npm --prefix suites-experimental/notes-workspace-wc run dev   # standalone interactive workspace
npm --prefix suites-experimental/notes-workspace-wc run build
npm test
npm --prefix suites-experimental/notes-workspace-wc test
```

Open `/index.html?tags=notes-workspace&iterationCount=10&measurePrepare` to benchmark in Speedometer. Frame query flags on the suite URL include `durability=default`, `idb3=off`, `trace=1` (`window.notesStorageTrace`), and `verify=1` (`window.notesVerification`).

## Design & measurement boundaries

-   **Schema & corpus:** Five stores (`notebooks`, `notes`, `bodies`, out-of-line autoIncrement `revisions`, `tags`) with numeric `state` keys (`0` active, `1` archived, `2` trash), 8.5–16 KiB bodies for most notes (~87%; median 11.6 KiB, with ~13% larger multi-paragraph notes up to 32 KiB and 64 revisions on the flagship note, all strictly under 48 KiB with inline `Uint8Array` thumbnails, no `Blob`s), and 1-in-8 non-Latin rows (`ar`, `he`, `ja`, `hi`) alongside `en`, `es`, `de`, and `fr`.
-   **DOM caps:** Lists mount at most 20 rows (`50` fetched) and the reading pane mounts up to 16 initial body paragraphs and 12 revisions so layout does not dominate IndexedDB work.
-   **11 scored steps (zero ignored drain steps, zero inter-step spillover):** Every step asserts storage is idle at entry; reads and writes await transaction completion inside their step (`TrashTenOneByOne` renders optimistically while 10 concurrent `readwrite` transactions are queued, then awaits all 10 commits before settling), and `EmptyTrash` runs a three-store cascade delete and count check.
-   **Verification hashes:** Both backends match read order, counts, and FNV-1a hashes across complexity `0.25` (`f1a12922`), `0.5` (`e9a88fd4`), `1` (`d6f18354`), and `2` (`cdaaeb60`), including with `idb3=off`.

## Cross-browser calibration

Measured with `crossbench sp4` against `?tags=notes-workspace` on macOS `27.2.1` Apple M2 Pro (5 measured runs after 1 warmup, `2s` cool-down), alongside `trace=1` storage share (`dbMs / total`, `n = 5` post-warmup):

| Browser                 |           Score |       Native IDB |          DexieJS | `dbMs` share (Native / Dexie) |
| ----------------------- | --------------: | ---------------: | ---------------: | ----------------------------: |
| Chrome `159.0.8154.108` | `13.85 ± 0.10%` |  `71.41 ± 0.70%` |  `73.56 ± 0.61%` |               `63.0% / 66.4%` |
| Edge `159.0.4402.72`    | `13.08 ± 0.81%` |  `75.53 ± 0.70%` |  `77.91 ± 0.92%` |               `65.1% / 66.0%` |
| Firefox `162.0.1`       | `15.69 ± 1.35%` |  `61.57 ± 1.31%` |  `66.36 ± 1.41%` |               `71.0% / 73.8%` |
| Safari `27.2`           | `7.989 ± 0.51%` | `120.25 ± 1.31%` | `132.07 ± 0.79%` |               `85.5% / 86.9%` |
