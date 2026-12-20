import { describe, expect, it } from "vitest";
import { batch, Cell } from "../src/cell.js";
import { Society } from "../src/society.js";

describe("notification failures", () => {
  it("finishes the wave and allows later batches to notify every cell", () => {
    const first = new Cell(0);
    const second = new Cell(0);
    const seen: number[] = [];
    const error = new Error("first observer failed");
    first.subscribe(value => { if (value) throw error; });
    first.subscribe(value => seen.push(value));
    second.subscribe(value => seen.push(value));

    expect(() => batch(() => {
      first.set(1);
      second.set(2);
    })).toThrow(error);
    batch(() => second.set(3));

    expect(seen).toEqual([0, 0, 1, 2, 3]);
  });

  it("preserves the transaction error when a subscriber also throws", () => {
    const soc = new Society();
    const guard = new Error("transaction guard failed");
    soc.rev.subscribe(() => soc.all());

    expect(() => soc.layAtomic(() => {
      soc.lay({ slug: "partial", content: "", subject: null, object: null });
      throw guard;
    })).toThrow(guard);
  });
});
