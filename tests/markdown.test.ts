import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, safeHref, slugify } from "../src/web/markdown";

const guide = (name: string) => readFileSync(join(import.meta.dirname, "..", "src", "web", "guides", `${name}.md`), "utf8");

describe("the guide reader", () => {
  it("reads headings, paragraphs, lists and tables", () => {
    const blocks = parseMarkdown(
      "## Getting in\n\nYou need the\njoin link.\n\n1. Open it.\n2. Tap **Sign in**.\n\n- one\n- two\n\n| Part | Shows |\n| --- | --- |\n| Home | **Your dues** |\n",
    );
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "paragraph", "list", "list", "table"]);
    expect(blocks[0]).toMatchObject({ level: 2, text: "Getting in", id: "getting-in" });
    expect(blocks[1]).toMatchObject({ content: [{ kind: "text", text: "You need the join link." }] });
    expect(blocks[2]).toMatchObject({ ordered: true, items: [[{ text: "Open it." }], [{ text: "Tap " }, { kind: "strong" }, { text: "." }]] });
    expect(blocks[3]).toMatchObject({ ordered: false });
    expect(blocks[4]).toMatchObject({ header: [[{ text: "Part" }], [{ text: "Shows" }]], rows: [[[{ text: "Home" }], [{ kind: "strong" }]]] });
  });

  it("keeps only safe links and never treats text as HTML", () => {
    expect(safeHref("https://app.bblcricket.workers.dev")).toBe("https://app.bblcricket.workers.dev");
    expect(safeHref("/slots")).toBe("/slots");
    for (const bad of ["javascript:alert(1)", "//evil.example", "http://plain.example", "data:text/html,x"]) expect(safeHref(bad)).toBeNull();
    expect(parseInline("[click](javascript:alert(1))")).toEqual([{ kind: "text", text: "click" }, { kind: "text", text: ")" }]);
    expect(parseMarkdown("<script>alert(1)</script>")).toEqual([{ kind: "paragraph", content: [{ kind: "text", text: "<script>alert(1)</script>" }] }]);
  });

  it("doesn't get stuck on a stray table line", () => {
    expect(parseMarkdown("| not a table\nnext line")).toHaveLength(1);
  });

  it("makes stable anchors", () => {
    expect(slugify("Who can do what")).toBe("who-can-do-what");
    expect(slugify("Members and admins")).toBe("members-and-admins");
  });

  it("reads both guides into their sections", () => {
    const sections = (md: string) =>
      parseMarkdown(md).flatMap((b) => (b.kind === "heading" && b.level === 2 ? [b.text] : []));
    expect(sections(guide("user"))).toEqual([
      "Getting in",
      "Home",
      "Paying",
      "What the labels mean",
      "How your share is worked out",
      "Finding details",
    ]);
    expect(sections(guide("admin"))).toEqual([
      "Setting up the club",
      "Members and admins",
      "Subscribers",
      "Slots",
      "Match days",
      "Money",
      "Changing fees",
      "Checking and correcting",
    ]);
    // Every table row has as many cells as its header.
    for (const md of [guide("user"), guide("admin")]) {
      for (const b of parseMarkdown(md)) if (b.kind === "table") for (const row of b.rows) expect(row).toHaveLength(b.header.length);
    }
  });
});
