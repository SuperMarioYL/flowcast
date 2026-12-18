/**
 * record — capture a human walkthrough into a `.flow.json` asset.
 *
 * Launches a headed Chromium (via Playwright), injects the recorder overlay,
 * and listens for captured interactions plus navigations. When the user closes
 * the window the collected events are folded into a validated FlowAsset and
 * written to disk.
 *
 * The event→step folding (`buildSteps`) is a pure function so it can be unit
 * tested without a browser; the Playwright orchestration (`record`) is the thin
 * I/O shell around it.
 */
import { chromium } from "playwright";
import type { Browser, BrowserContext } from "playwright";

import {
  emptyAsset,
  writeFlowAsset,
  type FlowAsset,
  type Step,
} from "./asset.js";
import {
  EMIT_BINDING,
  overlayScript,
  type CapturedEvent,
} from "./recorder-overlay.js";

/** A raw event in the recording timeline: either a navigation or an interaction. */
export type TimelineEvent =
  | { kind: "goto"; url: string }
  | ({ kind: "interaction" } & CapturedEvent);

export interface RecordOptions {
  /** Start URL to open before handing control to the user. */
  startUrl?: string;
  /** Friendly asset name; defaults to the output file stem. */
  name?: string;
  /** Override the browser launch (used in tests). */
  launch?: () => Promise<Browser>;
}

/**
 * Fold a raw event timeline into validated steps. Pure + deterministic:
 * - assigns stable ids (s1, s2, …);
 * - collapses consecutive `fill` events on the same target into the last value
 *   (typing fires many change events; we want the final value);
 * - drops a redundant leading `goto` that duplicates the very first navigation;
 * - skips a `goto` emitted for a navigation already caused by the immediately
 *   preceding interaction (click/fill/select). Replaying that interaction
 *   performs the navigation itself, so keeping the trailing `goto` re-issues
 *   it (e.g. an extra GET after a POST form submit).
 */
export function buildSteps(timeline: readonly TimelineEvent[]): Step[] {
  const steps: Step[] = [];
  let counter = 0;
  const nextId = () => `s${++counter}`;
  let lastWasInteraction = false;

  for (const ev of timeline) {
    if (ev.kind === "goto") {
      // A navigation that follows an interaction is a side effect of that
      // interaction; replaying the interaction reproduces it. Only the
      // immediately-following goto is dropped; a later standalone goto stays.
      const followsInteraction = lastWasInteraction;
      lastWasInteraction = false;
      if (followsInteraction) continue;
      const last = steps[steps.length - 1];
      // Collapse duplicate consecutive navigations to the same URL.
      if (last && last.action === "goto" && last.url === ev.url) continue;
      steps.push({ id: nextId(), action: "goto", url: ev.url });
      continue;
    }

    lastWasInteraction = true;
    if (ev.action === "fill") {
      const last = steps[steps.length - 1];
      const sameTarget =
        last && last.action === "fill" && sameBundle(last.target, ev.target);
      if (sameTarget && last) {
        last.value = ev.value ?? "";
        last.label = ev.label ?? last.label;
        continue;
      }
      steps.push({
        id: nextId(),
        action: "fill",
        target: ev.target,
        value: ev.value ?? "",
        label: ev.label,
      });
      continue;
    }

    if (ev.action === "select") {
      steps.push({
        id: nextId(),
        action: "select",
        target: ev.target,
        value: ev.value ?? "",
        label: ev.label,
      });
      continue;
    }

    // click
    steps.push({
      id: nextId(),
      action: "click",
      target: ev.target,
      label: ev.label,
    });
  }

  return steps;
}

/** Structural shape shared by a recorded Step target and a CapturedEvent target. */
type BundleLike = {
  css?: string;
  xpath?: string;
  role?: string;
  name?: string;
  text?: string;
  nthOfType?: number;
  tagName?: string;
};

/**
 * Decide whether two selector bundles point at the same element, so consecutive
 * `fill` events collapse to the last value. Prefers css / xpath (the
 * authoritative record-time clues); when BOTH sides lack css AND xpath (e.g. a
 * textbox captured only by role+name/text — no id, no stable class), falls back
 * to role+name, then text, then tagName+nthOfType. Without this fallback every
 * keystroke on a css-less element became its own fill step, corrupting the asset.
 */
function sameBundle(
  a: BundleLike | undefined,
  b: BundleLike | undefined,
): boolean {
  if (!a || !b) return false;
  // Authoritative clue: if either side has css, it must match.
  if (a.css !== undefined || b.css !== undefined) {
    return a.css !== undefined && a.css === b.css;
  }
  if (a.xpath !== undefined || b.xpath !== undefined) {
    return a.xpath !== undefined && a.xpath === b.xpath;
  }
  // No css/xpath on either side: fall back to the next distinguishing clue.
  if (
    a.role !== undefined &&
    a.role === b.role &&
    a.name !== undefined &&
    a.name === b.name
  ) {
    return true;
  }
  if (a.text !== undefined && a.text === b.text) return true;
  if (
    a.tagName !== undefined &&
    a.tagName === b.tagName &&
    a.nthOfType !== undefined &&
    a.nthOfType === b.nthOfType
  ) {
    return true;
  }
  return false;
}

/** Assemble a complete, validated asset from a name and a timeline. */
export function assembleAsset(name: string, timeline: TimelineEvent[]): FlowAsset {
  const shell = emptyAsset(name);
  const steps = buildSteps(timeline);
  return { ...shell, steps };
}

/** Derive a readable asset name from an output path (file stem). */
export function nameFromPath(outPath: string): string {
  const base = outPath.split(/[\\/]/).pop() ?? outPath;
  return base.replace(/\.flow\.json$/i, "").replace(/\.json$/i, "") || "flow";
}

/**
 * Run an interactive recording session and write the asset to `outPath`.
 * Resolves with the written asset once the user closes the browser window.
 */
export async function record(
  outPath: string,
  opts: RecordOptions = {},
): Promise<FlowAsset> {
  const name = opts.name ?? nameFromPath(outPath);
  const timeline: TimelineEvent[] = [];

  const browser = opts.launch
    ? await opts.launch()
    : await chromium.launch({ headless: false });

  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext();
    const page = await context.newPage();

    // Receive interaction events from the in-page overlay.
    await context.exposeBinding(EMIT_BINDING, (_source, payload: string) => {
      try {
        const ev = JSON.parse(payload) as CapturedEvent;
        timeline.push({ kind: "interaction", ...ev });
      } catch {
        /* ignore malformed payloads */
      }
    });

    // Inject the overlay into every document (top frame + future navigations).
    await context.addInitScript({ content: overlayScript(EMIT_BINDING) });

    // Record top-level navigations as `goto` steps.
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (!url || url === "about:blank") return;
      timeline.push({ kind: "goto", url });
    });

    if (opts.startUrl) {
      await page.goto(opts.startUrl);
    }

    // Wait until the user closes the window (or the context is disposed).
    await waitForClose(context, browser);

    const asset = assembleAsset(name, timeline);
    await writeFlowAsset(outPath, asset);
    return asset;
  } catch (err) {
    // A setup or start-URL failure must not leave the launched Chromium
    // running (it would keep the Node event loop alive and orphan the window).
    if (context) await context.close().catch(() => {});
    await browser.close().catch(() => {});
    throw err;
  }
}

/** Resolve when the browser context or browser is closed by the user. */
function waitForClose(
  context: import("playwright").BrowserContext,
  browser: Browser,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    context.on("close", finish);
    browser.on("disconnected", finish);
  });
}
