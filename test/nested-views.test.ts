// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Cell } from "../src/cell.js";
import { project, projectList } from "../src/projection.js";
import { Society } from "../src/society.js";
import { frameStory, listStory } from "../src/stories.js";

function subscriptions(soc: Society) {
  let count = 0;
  const subscribe = soc.rev.subscribe.bind(soc.rev);
  vi.spyOn(soc.rev, "subscribe").mockImplementation(listener => {
    const off = subscribe(listener);
    count++;
    return () => { count--; off(); };
  });
  return () => count;
}

const beat = (slug: string) => ({ slug, content: slug, subject: null, object: null });

describe("nested views", () => {
  it("releases the previous frame's cards on every render", () => {
    const soc = new Society(["once", "leaf", "end"].map(beat));
    soc.layP("first", "", "once", "leaf", "q-grounding");
    soc.layP("last", "", "leaf", "end", "q-grounding");
    const count = subscriptions(soc);
    const view = project(new Cell(0), () => frameStory(soc, {
      once: "once", end: "end", modeArm: () => document.createTextNode("leaf"),
    }));
    const host = document.createElement("div");
    host.append(view.node);
    expect(count()).toBe(2);
    for (let i = 0; i < 10; i++) soc.lay(beat(String(i)));
    expect(count()).toBe(2);
    expect(host.firstChild).toBe(view.node);
    view.destroy();
    expect(count()).toBe(0);
  });

  it("keeps one live row per key and disposes removed rows", () => {
    const soc = new Society([beat("a")]);
    const count = subscriptions(soc);
    const draw = vi.fn(() => document.createTextNode("a"));
    const list = listStory(soc, {
      slice: s => s.has("remove") ? [] : ["a"],
      superjectArm: draw,
    });
    soc.lay(beat("update"));
    soc.lay(beat("again"));
    expect(list.childNodes.length).toBe(1);
    soc.lay(beat("remove"));
    expect(list.childNodes.length).toBe(0);
    expect(count()).toBe(1);
    draw.mockClear();
    soc.lay(beat("later"));
    expect(draw).not.toHaveBeenCalled();
  });

  it("tears down changed rows and any remaining rows on list destruction", () => {
    const items = new Cell<readonly string[]>(["before"]);
    const detail = new Cell("one");
    const draw = vi.fn((name: string, value: string) => document.createTextNode(name + value));
    const list = projectList(items, document.createElement("div"), {
      key: () => "key",
      changed: (old, next) => old !== next,
      render: name => project(detail, value => draw(name, value)).node,
    });
    detail.set("two");
    items.set(["after"]);
    draw.mockClear();
    detail.set("three");
    expect(draw).toHaveBeenCalledTimes(1);
    expect(list.node.textContent).toBe("afterthree");
    list.destroy();
    detail.set("four");
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("ignores an old child still in the source's notification snapshot", () => {
    const value = new Cell(0);
    const draw = vi.fn((n: number) => document.createTextNode(String(n)));
    const parent = project(value, () => project(value, draw).node);
    value.set(1);
    expect(draw).toHaveBeenCalledTimes(2);
    parent.destroy();
  });
});
