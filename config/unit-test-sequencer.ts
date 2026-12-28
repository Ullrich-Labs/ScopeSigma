import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { orderUnitFiles } from "../src/verification/unit-test-groups";
import durations from "./unit-test-durations.json" with { type: "json" };

// Vitest 4.1.12 keeps the original CLI input internally, but its resolved
// sequence.shuffle object is collapsed to the tests flag. Keep this narrow
// adapter covered by the sequencer tests when upgrading Vitest.
type Shuffle = boolean | { files?: boolean; tests?: boolean };
type CliOptions = { _cliOptions?: { sequence?: { shuffle?: Shuffle } } };

export default class UnitTestSequencer extends BaseSequencer {
  async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const ordered = await super.sort(files);
    const configured = this.ctx.vite.config.test?.sequence?.shuffle;
    const cli = (this.ctx as typeof this.ctx & CliOptions)._cliOptions?.sequence?.shuffle;
    const rawShuffle = typeof configured === "object" && typeof cli === "object"
      ? { ...configured, ...cli } : cli ?? configured ?? this.ctx.config.sequence.shuffle;
    const shuffleFiles = typeof rawShuffle === "object" ? rawShuffle.files === true : rawShuffle === true;
    const paths = files.map(file => relative(this.ctx.config.root, file.moduleId).replaceAll("\\", "/"));
    const ranks = new Map(orderUnitFiles(paths, durations.durationMs, shuffleFiles ? this.ctx.config.sequence.seed : undefined).map((path, index) => [path, index]));
    const baseRank = new Map(ordered.map((file, index) => [file, index]));
    const result = ordered.sort((a, b) => {
      // BaseSequencer establishes contiguous project/group blocks. Preserve
      // those blocks and every non-DB file order unless shuffling was requested.
      if (a.project.name !== b.project.name || (!shuffleFiles && a.project.name !== "db-isolated" && !a.project.name.startsWith("serial-"))) return baseRank.get(a)! - baseRank.get(b)!;
      return ranks.get(relative(this.ctx.config.root, a.moduleId).replaceAll("\\", "/"))! - ranks.get(relative(this.ctx.config.root, b.moduleId).replaceAll("\\", "/"))!;
    });
    if (shuffleFiles) {
      for (const name of new Set(result.map(file => file.project.name))) {
        const order = result.filter(file => file.project.name === name).map(file => relative(this.ctx.config.root, file.moduleId).replaceAll("\\", "/"));
        this.ctx.logger.log(`[${name} shuffle] seed=${this.ctx.config.sequence.seed} order=${order.join(",")}`);
      }
    }
    return result;
  }
}
