import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext, ReadonlyFooterDataProvider, Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { alignStats, createSpeedFooter, homePath } from "./footer.ts";

function harness() {
  let leaf = "first";
  let thinking: "xhigh" | "high" = "xhigh";
  let auto = true;
  let reads = 0;
  let disposals = 0;
  let renders = 0;
  let dimColor = 244;
  let onBranch: (() => void) | undefined;
  const entries: any[] = [
    { type: "message", message: { role: "assistant", usage: { input: 100, output: 200, cacheRead: 900, cacheWrite: 0, cost: { total: 0.25 } } } },
    { type: "compaction", usage: { input: 20, output: 30, cost: { total: 0.05 } } },
    { type: "usage", usage: { input: 5, output: 10, cost: { total: 0.02 } } },
    { type: "message", message: { role: "toolResult", usage: { input: 1, output: 2, cost: { total: 0.01 } } } },
  ];
  const statuses = new Map<string, string>();
  const ctx = {
    model: { provider: "openai-codex", id: "gpt-6-astra", contextWindow: 1_000_000, reasoning: true },
    sessionManager: {
      getSessionId: () => "test",
      getLeafId: () => leaf,
      getCwd: () => "/tmp/世界/project",
      getSessionName: () => "session",
      getEntries: () => { reads++; return entries; },
    },
    modelRegistry: { isUsingOAuth: () => true },
    getContextUsage: () => ({ percent: 12.5, contextWindow: 1_000_000, tokens: 125_000 }),
  } as unknown as ExtensionContext;
  const pi = {
    getThinkingLevel: () => thinking,
    getSettings: () => ({ compaction: { enabled: auto } }),
  } as Pick<ExtensionAPI, "getThinkingLevel" | "getSettings">;
  const data: ReadonlyFooterDataProvider = {
    getGitBranch: () => "main",
    getAvailableProviderCount: () => 2,
    getExtensionStatuses: () => statuses,
    onBranchChange: (fn) => { onBranch = fn; return () => { disposals++; }; },
  };
  const theme = { fg: (_color: string, text: string) => `\x1b[38;5;${dimColor}m${text}\x1b[39m` } as Theme;
  const footer = createSpeedFooter(ctx, pi, { requestRender: () => { renders++; } }, theme, data, () => "ultrafast");
  return {
    footer, statuses, entries, ctx,
    plain: (width: number) => footer.render(width).map(stripTerminalSequences),
    moveLeaf: () => { leaf += "x"; },
    thinking: () => { thinking = "high"; },
    disableAuto: () => { auto = false; },
    dimColor: (color: number) => { dimColor = color; },
    branch: () => onBranch?.(),
    counters: () => ({ reads, disposals, renders }),
  };
}

test("speed shares the model/effort row; usage, branch, context, and subscription survive", () => {
  const h = harness();
  const lines = h.plain(160);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /世界\/project \(main\) • session/);
  assert.match(lines[1], /gpt-6-astra • xhigh • ultrafast$/);
  assert.match(lines[1], /↑126 ↓242 R900 CH90.0% \$0.330 \(sub\) 12.5%\/1.0M \(auto\)/);
  assert.doesNotMatch(lines.join("\n"), /speed:|\(requested\)/);
  h.thinking(); h.disableAuto();
  assert.match(h.plain(160)[1], /gpt-6-astra • high • ultrafast$/);
  assert.doesNotMatch(h.plain(160)[1], /\(auto\)/);
});

test("all terminal widths are bounded, including ANSI styles and wide Unicode", () => {
  const h = harness();
  h.statuses.set("other", "other extension 世界 世界 世界");
  for (let width = 1; width <= 180; width++) {
    for (const line of h.footer.render(width)) assert.ok(visibleWidth(line) <= width, `width ${width}: ${line}`);
  }
  assert.deepEqual(h.footer.render(0), []);
  assert.equal(h.plain(35).length, 3);
  assert.match(h.plain(35)[2], /gpt-6-astra • xhigh • ultrafast$/);
});

test("other extensions share the location row when they fit, without duplicating speed", () => {
  const h = harness();
  h.statuses.set("z", "last\nstatus"); h.statuses.set("a", "first");
  h.statuses.set("openai-speed", "speed:ultrafast (requested)");
  const lines = h.plain(160);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /世界\/project \(main\) • session +first • last status$/);
  assert.doesNotMatch(lines.join("\n"), /speed:|requested/);
});

test("token throughput shares the model row when it fits and falls back without duplication", () => {
  const h = harness();
  h.statuses.set("token-speed", "↓ 173.3 tok/s");
  h.statuses.set("other", "other status");
  const wide = h.plain(160);
  assert.match(wide[1], /gpt-6-astra • xhigh • ultrafast • ↓ 173.3 tok\/s$/);
  assert.equal(wide.length, 2);
  assert.match(wide[0], /other status$/);
  const narrow = h.plain(35);
  assert.match(narrow[2], /gpt-6-astra • xhigh • ultrafast$/);
  assert.equal(narrow[1], "other status ↓ 173.3 tok/s");
  for (let width = 1; width <= 180; width++) {
    for (const line of h.footer.render(width)) assert.ok(visibleWidth(line) <= width);
  }
  h.statuses.delete("token-speed");
  assert.doesNotMatch(h.plain(160).join("\n"), /tok\/s/);
});

test("6.2 Astra keeps Scout by the path and dims throughput beside the model", () => {
  const h = harness();
  h.ctx.model!.id = "gpt-6.2-astra";
  h.statuses.set("context-scout", "scout:auto");
  h.statuses.set("token-speed", "↓ 173.3 tok/s");
  const [location, stats, extra] = h.footer.render(100);
  assert.equal(extra, undefined);
  assert.ok(location.includes("\x1b[38;5;244mscout:auto\x1b[39m"));
  assert.match(stats, /\x1b\[38;5;244m[^\x1b]*gpt-6\.2-astra • xhigh • ultrafast • ↓ 173\.3 tok\/s\x1b\[39m/);
});

test("status packing respects the exact width boundary and preserves both primary rows", () => {
  const h = harness(), location = h.plain(160)[0];
  const status = "workflow:ready • 4 calls • 173ms";
  h.statuses.set("workflow", status);
  const needed = visibleWidth(location) + 2 + visibleWidth(status);
  const narrow = h.plain(needed - 1), fits = h.plain(needed);
  assert.equal(narrow.length, 3); assert.equal(narrow[0], location); assert.equal(narrow[1], status);
  assert.equal(fits.length, 2); assert.equal(fits[0], `${location}  ${status}`);
  h.statuses.clear();
  assert.equal(fits[1], h.plain(needed)[1]);
});

test("inline and overflow statuses are dim and recolor with the active theme", () => {
  const h = harness(); h.statuses.set("workflow", "workflow:ready");
  assert.ok(h.footer.render(160)[0].includes("\x1b[38;5;244mworkflow:ready\x1b[39m"));
  assert.ok(h.footer.render(35)[1].startsWith("\x1b[38;5;244m"));
  h.dimColor(250); h.footer.invalidate();
  assert.ok(h.footer.render(160)[0].includes("\x1b[38;5;250mworkflow:ready\x1b[39m"));
  assert.ok(h.footer.render(35)[1].startsWith("\x1b[38;5;250m"));
  assert.equal(h.statuses.get("workflow"), "workflow:ready");
  h.statuses.set("warning", "\x1b[31mALERT\x1b[39m");
  assert.ok(h.footer.render(160)[0].includes("\x1b[31mALERT\x1b[39m"));
});

test("blank statuses add no row and oversized statuses do not displace shorter ones", () => {
  const h = harness();
  h.statuses.set("blank", " \n\t "); h.statuses.set("ansi-only", "\x1b[31m\x1b[39m");
  assert.equal(h.plain(160).length, 2);
  h.statuses.set("a", "long-".repeat(50)); h.statuses.set("b", "ready");
  const lines = h.plain(80);
  assert.equal(lines.length, 3); assert.match(lines[0], /ready$/); assert.match(lines[1], /^long-/);
  assert.equal(lines.join("\n").match(/ready/g)?.length, 1);
  for (let width = 1; width <= 200; width++) {
    for (const line of h.footer.render(width)) assert.ok(visibleWidth(line) <= width);
  }
});

test("cache avoids rescanning history each frame and branch watcher is disposed", () => {
  const h = harness(); h.footer.render(160); h.footer.render(80);
  assert.equal(h.counters().reads, 1);
  h.moveLeaf(); h.footer.render(80);
  assert.equal(h.counters().reads, 2);
  h.footer.invalidate(); h.footer.render(80);
  assert.equal(h.counters().reads, 3);
  h.branch(); assert.equal(h.counters().renders, 1);
  h.footer.dispose(); assert.equal(h.counters().disposals, 1);
});

test("path shortening uses path boundaries; alignment keeps the right label intact", () => {
  assert.equal(homePath("/home/person/work", "/home/person"), "~/work");
  assert.equal(homePath("/home/person", "/home/person"), "~");
  assert.equal(homePath("/home/person-two/work", "/home/person"), "/home/person-two/work");
  assert.equal(homePath("/home/person/work", undefined), "/home/person/work");
  assert.equal(stripTerminalSequences(alignStats("many many many stats", "model • fast", 16)), "m…  model • fast");
});
