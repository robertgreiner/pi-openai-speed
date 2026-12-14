/** OpenAI service-tier controls for Pi 1.3.0+. See README.md for caveats and usage. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { observe, record, type Measurement, type Speed, type SpeedSample } from "./metrics.ts";
import { createSpeedFooter } from "./footer.ts";

const ENTRY = "openai-speed-state";
const STATUS = "openai-speed";
const SPEEDS: Speed[] = ["normal", "fast", "ultrafast"];

export function parseSpeed(value: unknown): Speed | undefined {
  return typeof value === "string" && SPEEDS.includes(value as Speed) ? value as Speed : undefined;
}

// Explicit model IDs, never a family prefix: a new release may offer fewer tiers.
const ULTRAFAST = new Set(["gpt-6-astra", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.2-sol"]);

export function supported(model: { provider: string; id: string; api: string } | undefined, speed: Speed = "normal"): boolean {
  if (!model) return false;
  const responses = (model.provider === "openai-codex" && model.api === "openai-codex-responses") ||
    (model.provider === "openai" && model.api === "openai-responses");
  return responses && (ULTRAFAST.has(model.id) || (model.id === "gpt-6.3-astra" && speed !== "ultrafast"));
}

export function wireTier(speed: Speed, provider: string): string {
  return speed === "normal" ? "default" : speed === "fast" && provider === "openai-codex" ? "priority" : speed;
}

function readDefaults(path: string): { defaultSpeed?: Speed; fastFallback?: boolean } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const config = record(JSON.parse(text));
  if (!config) throw new Error("Speed defaults must be an object");
  const speed = parseSpeed(config.defaultSpeed);
  if (config.defaultSpeed !== undefined && !speed) throw new Error("Invalid defaultSpeed");
  return { defaultSpeed: speed, fastFallback: config.fastFallback === true };
}

export function readDefaultSpeed(path: string): Speed | undefined {
  return readDefaults(path).defaultSpeed;
}

export default function openaiSpeed(pi: ExtensionAPI, defaultsPath = join(getAgentDir(), "openai-speed.json")) {
  let speed: Speed = "normal";
  let defaultSpeed: Speed | undefined;
  let fastFallback = false;
  let explicitlySelected = false;
  let measurement: Measurement | undefined;
  let lastSample: SpeedSample | undefined;
  let footerInstalled = false;

  pi.registerFlag("speed", { type: "string", description: "OpenAI service tier: normal, fast, ultrafast (separate from thinking)" });

  function effectiveSpeed(model: ExtensionContext["model"]): Speed | undefined {
    if (supported(model, speed)) return speed;
    if (fastFallback && speed === "ultrafast" && supported(model, "fast")) return "fast";
  }

  function updateStatus(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") {
      const active = explicitlySelected && effectiveSpeed(ctx.model);
      ctx.ui.setStatus(STATUS, active ? `speed:${active} (requested)` : undefined);
      return;
    }
    // Pi's ctx.model is live. Reuse the same footer and branch watcher across
    // switches; a model's tier eligibility must not change the terminal layout.
    ctx.ui.setStatus(STATUS, undefined);
    if (footerInstalled === explicitlySelected) return;
    if (explicitlySelected) {
      ctx.ui.setFooter((tui, theme, data) => createSpeedFooter(ctx, pi, tui, theme, data,
        () => effectiveSpeed(ctx.model) ?? "speed paused"));
    } else {
      ctx.ui.setFooter(undefined);
    }
    footerInstalled = explicitlySelected;
  }

  function restore(ctx: ExtensionContext) {
    defaultSpeed = undefined;
    fastFallback = false;
    try {
      const defaults = readDefaults(defaultsPath);
      defaultSpeed = defaults.defaultSpeed;
      fastFallback = defaults.fastFallback === true;
    } catch {
      ctx.ui.notify("Cannot read openai-speed.json or invalid defaultSpeed; no default tier override applied.", "warning");
    }
    speed = defaultSpeed ?? "normal";
    explicitlySelected = defaultSpeed !== undefined;
    measurement = undefined;
    lastSample = undefined;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== ENTRY) continue;
      const saved = parseSpeed(record(entry.data)?.speed);
      if (saved) {
        speed = saved;
        explicitlySelected = true;
      }
    }
    updateStatus(ctx);
  }

  function select(next: Speed, ctx: ExtensionContext) {
    speed = next;
    explicitlySelected = true;
    lastSample = undefined;
    pi.appendEntry(ENTRY, { speed });
    updateStatus(ctx);
  }

  pi.on("session_start", (event, ctx) => {
    restore(ctx);
    // Persist the flag so a later /speed change wins across /reload and resume.
    if (event.reason !== "startup") return;
    const flag = pi.getFlag("speed");
    if (flag === undefined) return;
    const parsed = parseSpeed(flag);
    if (!parsed) {
      speed = "normal";
      explicitlySelected = false;
      updateStatus(ctx);
      ctx.ui.notify("Invalid --speed. Use normal, fast, or ultrafast; no tier override applied.", "error");
      return;
    }
    select(parsed, ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    if (footerInstalled) ctx.ui.setFooter(undefined);
    footerInstalled = false;
  });
  pi.on("session_tree", (_event, ctx) => restore(ctx));
  pi.on("model_select", (_event, ctx) => {
    measurement = undefined;
    lastSample = undefined;
    updateStatus(ctx);
  });

  pi.registerCommand("speed", {
    description: "OpenAI speed: normal | fast | ultrafast | status; no argument opens a picker",
    getArgumentCompletions: (prefix) => [...SPEEDS, "status"]
      .filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (args, ctx) => {
      let requested = args.trim().toLowerCase();
      if (requested === "status") {
        const sample = lastSample;
        const active = effectiveSpeed(ctx.model);
        const lines = [
          !explicitlySelected ? "OpenAI speed: no override."
            : active ? `OpenAI speed: ${active} requested.${active !== speed ? ` Saved: ${speed}.` : ""}`
            : `Saved: ${speed}. Unavailable on ${ctx.model?.id ?? "this model"}; no override.${supported(ctx.model) ? " Fast is available." : ""}`,
          `Configured default: ${defaultSpeed ?? "none"}. Saved session choices and --speed override it.`,
          "Thinking is unchanged. Faster tiers may consume more allowance; Pi's dollar estimate is not tier-aware here.",
        ];
        if (sample) {
          lines.push(`Last request: ${sample.requestedTier}; server reported: ${sample.reportedTier ?? "not supplied"}; ${sample.status}.`);
          if (sample.visibleTokensPerSecond !== undefined) lines.push(`Text: ${sample.visibleTokensPerSecond.toFixed(1)} tok/s; first text: ${sample.firstTextSeconds?.toFixed(2)}s; total: ${sample.elapsedSeconds.toFixed(2)}s.`);
          if (sample.provider === "openai-codex") lines.push("Codex's reported tier can stay 'default' for faster requests; execution/billing tier is unconfirmed.");
        }
        ctx.ui.notify(lines.join("\n"), "info");
        return;
      }
      if (!requested && !supported(ctx.model)) {
        ctx.ui.notify("No speed controls for this model. Speed preference unchanged.", "warning");
        return;
      }
      if (!requested && ctx.hasUI) {
        const labels = ["normal — standard tier", "fast — higher usage"];
        if (supported(ctx.model, "ultrafast")) labels.push("ultrafast — highest usage");
        const chosen = await ctx.ui.select("OpenAI speed (does not change thinking)", labels);
        if (!chosen) return;
        requested = SPEEDS[labels.indexOf(chosen)] ?? "";
      }
      const parsed = parseSpeed(requested);
      if (!parsed) {
        ctx.ui.notify("Usage: /speed normal|fast|ultrafast|status", "warning");
        return;
      }
      if (!supported(ctx.model, parsed)) {
        ctx.ui.notify(`${parsed} unavailable on ${ctx.model?.id ?? "this model"}. Speed preference unchanged.${supported(ctx.model) ? " Fast is available." : ""}`, "warning");
        return;
      }
      // Never change paid routing partway through an active agent/tool loop.
      if (!ctx.isIdle()) {
        ctx.ui.notify("Wait for the current response to finish before changing speed.", "warning");
        return;
      }
      select(parsed, ctx);
      ctx.ui.notify(`OpenAI: ${speed} requested. Thinking unchanged.${speed === "normal" ? "" : " Higher usage/cost applies; Pi's cost estimate may undercount."}`, "info");
    },
  });

  pi.on("before_provider_request", (event, ctx) => {
    measurement = undefined;
    lastSample = undefined;
    const payload = record(event.payload);
    const model = ctx.model;
    // This event lacks a model field: require both the selected model and wire model to match.
    const active = effectiveSpeed(model);
    if (!model || !active || !payload || payload.model !== model.id) return;
    const tier = explicitlySelected ? wireTier(active, model.provider) : payload.service_tier;
    const reasoning = record(payload.reasoning);
    measurement = {
      speed: active,
      requestedTier: typeof tier === "string" ? tier : "omitted",
      model: model.id,
      provider: model.provider,
      reasoningEffort: typeof reasoning?.effort === "string" ? reasoning.effort : undefined,
      startedAt: performance.now(),
    };
    // Override at the payload boundary: streamSimple drops a bare serviceTier option in Pi 1.3.0.
    if (explicitlySelected) return { ...payload, service_tier: tier };
  });

  pi.on("provider_stream_event", (event) => {
    if (!measurement || event.provider !== measurement.provider || event.model !== measurement.model) return;
    const sample = observe(measurement, event.data, performance.now());
    if (!sample) return;
    lastSample = sample;
    measurement = undefined;
    // Optional benchmark observers receive only sanitized timing/token metadata.
    pi.events.emit("openai-speed:sample", sample);
  });
  pi.on("message_end", (event) => {
    if (event.message.role === "assistant") measurement = undefined;
  });
}
