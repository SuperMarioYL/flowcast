import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildSteps,
  assembleAsset,
  nameFromPath,
  type TimelineEvent,
} from "../src/record.js";
import { parseFlowAsset } from "../src/asset.js";

test("nameFromPath strips the .flow.json suffix", () => {
  assert.equal(nameFromPath("./login.flow.json"), "login");
  assert.equal(nameFromPath("/a/b/checkout.flow.json"), "checkout");
  assert.equal(nameFromPath("plain.json"), "plain");
});

test("buildSteps assigns sequential ids", () => {
  const timeline: TimelineEvent[] = [
    { kind: "goto", url: "https://x.io/login" },
    { kind: "interaction", action: "click", target: { css: "#go" } },
  ];
  const steps = buildSteps(timeline);
  assert.deepEqual(
    steps.map((s) => s.id),
    ["s1", "s2"],
  );
});

test("buildSteps collapses duplicate consecutive navigations", () => {
  const timeline: TimelineEvent[] = [
    { kind: "goto", url: "https://x.io/a" },
    { kind: "goto", url: "https://x.io/a" },
    { kind: "goto", url: "https://x.io/b" },
  ];
  const steps = buildSteps(timeline);
  assert.deepEqual(
    steps.map((s) => s.url),
    ["https://x.io/a", "https://x.io/b"],
  );
});

test("buildSteps folds consecutive fills on the same target to the last value", () => {
  const target = { css: "#user", xpath: "//*[@id='user']" };
  const timeline: TimelineEvent[] = [
    { kind: "interaction", action: "fill", target, value: "a" },
    { kind: "interaction", action: "fill", target, value: "al" },
    { kind: "interaction", action: "fill", target, value: "alice" },
  ];
  const steps = buildSteps(timeline);
  assert.equal(steps.length, 1);
  assert.equal(steps[0]?.value, "alice");
});

test("buildSteps keeps fills on different targets separate", () => {
  const timeline: TimelineEvent[] = [
    { kind: "interaction", action: "fill", target: { css: "#user", xpath: "/a" }, value: "alice" },
    { kind: "interaction", action: "fill", target: { css: "#pass", xpath: "/b" }, value: "pw" },
  ];
  const steps = buildSteps(timeline);
  assert.equal(steps.length, 2);
});

test("assembleAsset produces a schema-valid asset", () => {
  const timeline: TimelineEvent[] = [
    { kind: "goto", url: "https://x.io/login" },
    { kind: "interaction", action: "fill", target: { css: "#user" }, value: "alice" },
    { kind: "interaction", action: "click", target: { role: "button", name: "Login" } },
  ];
  const asset = assembleAsset("login", timeline);
  // Must not throw — validates against the same schema replay reads.
  const parsed = parseFlowAsset(asset);
  assert.equal(parsed.name, "login");
  assert.equal(parsed.steps.length, 3);
});

test("buildSteps collapses consecutive fills on a css-less element (role+name)", () => {
  // Element captured WITHOUT a css/xpath selector — only role+name/text/nth.
  // Old sameSelector returned false when both css were undefined, so every
  // keystroke became its own fill step instead of collapsing to the last value.
  const target = {
    role: "textbox",
    name: "Username",
    text: "Username",
    tagName: "input",
    nthOfType: 0,
  };
  const timeline: TimelineEvent[] = [
    { kind: "interaction", action: "fill", target: { ...target }, value: "a" },
    { kind: "interaction", action: "fill", target: { ...target }, value: "al" },
    { kind: "interaction", action: "fill", target: { ...target }, value: "alice" },
  ];
  const steps = buildSteps(timeline);
  assert.equal(steps.length, 1, "expected a single collapsed fill step");
  assert.equal(steps[0]?.action, "fill");
  assert.equal(steps[0]?.value, "alice");
});

test("buildSteps keeps css-less fills on different targets separate", () => {
  // Two different css-less textboxes (distinct role+name) must NOT collapse.
  const timeline: TimelineEvent[] = [
    {
      kind: "interaction",
      action: "fill",
      target: { role: "textbox", name: "Username", tagName: "input", nthOfType: 0 },
      value: "alice",
    },
    {
      kind: "interaction",
      action: "fill",
      target: { role: "textbox", name: "Password", tagName: "input", nthOfType: 1 },
      value: "pw",
    },
  ];
  const steps = buildSteps(timeline);
  assert.equal(steps.length, 2);
  assert.equal(steps[0]?.value, "alice");
  assert.equal(steps[1]?.value, "pw");
});

// --- fix-record-replay-duplicate-post-navigation -----------------------------
//
// The recorder listens to every main-frame framenavigated event and emitted a
// goto step even for the navigation just caused by a click/fill/select. A
// recorded POST form flow (goto /form, fill, click Submit, goto /result) then
// replayed with an extra GET /result after the POST. buildSteps now skips a
// goto that immediately follows an interaction; standalone gotos still capture.

test("buildSteps skips a goto that immediately follows an interaction", () => {
  const timeline: TimelineEvent[] = [
    { kind: "goto", url: "https://x.io/form" },
    { kind: "interaction", action: "fill", target: { css: "#name" }, value: "Lin" },
    { kind: "interaction", action: "click", target: { css: "#submit" } },
    { kind: "goto", url: "https://x.io/result" },
  ];
  const steps = buildSteps(timeline);
  assert.deepEqual(
    steps.map((s) => `${s.action}:${s.action === "goto" ? s.url : s.target?.css}`),
    ["goto:https://x.io/form", "fill:#name", "click:#submit"],
  );
});

test("buildSteps keeps a standalone goto not preceded by an interaction", () => {
  const timeline: TimelineEvent[] = [
    { kind: "goto", url: "https://x.io/a" },
    { kind: "interaction", action: "click", target: { css: "#next" } },
    { kind: "goto", url: "https://x.io/b" },
    { kind: "goto", url: "https://x.io/c" },
  ];
  const steps = buildSteps(timeline);
  assert.deepEqual(
    steps.filter((s) => s.action === "goto").map((s) => s.url),
    ["https://x.io/a", "https://x.io/c"],
  );
});

// --- fix-record-replay-duplicate-post-navigation (browser-backed) ------------

const FORM_HTML = `<!doctype html><html><body>
  <form id="f" method="POST" action="/result">
    <input id="name" name="name" />
    <button id="submitBtn" type="submit">Submit</button>
  </form>
  <script>
    document.getElementById("submitBtn").addEventListener("click", function (e) {
      e.preventDefault();
      setTimeout(function () { document.getElementById("f").submit(); }, 150);
    });
    window.addEventListener("load", function () {
      // Only auto-drive during recording: the overlay binding is present only
      // while record() runs.
      if (typeof window.__flowcastEmit !== "function") return;
      var input = document.getElementById("name");
      input.value = "Lin";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      setTimeout(function () {
        document.getElementById("submitBtn").click();
      }, 150);
    });
  </script>
</body></html>`;

test("record then replay of a POST form flow does not duplicate navigation", async (t) => {
  let chromiumMod: typeof import("playwright");
  try {
    chromiumMod = await import("playwright");
    const b = await chromiumMod.chromium.launch({ headless: true });
    await b.close();
  } catch {
    t.skip("Chromium not installed (run: npx playwright install chromium)");
    return;
  }
  const { createServer } = await import("node:http");
  const { AddressInfo } = await import("node:net");
  const { mkdtemp, rm, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { record } = await import("../src/record.js");
  const { readFlowAsset } = await import("../src/asset.js");
  const { replayAsset } = await import("../src/replay.js");

  const requests: string[] = [];
  let onPost: (() => void) | undefined;
  const postSeen = new Promise<void>((resolve) => {
    onPost = resolve;
  });
  const server = createServer((req, res) => {
    const method = req.method ?? "GET";
    const path = req.url ?? "/";
    requests.push(`${method} ${path}`);
    if (path === "/form") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(FORM_HTML);
      return;
    }
    if (path === "/result" && method === "POST") {
      req.resume();
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body><span id="done">saved</span></body></html>`);
      onPost?.();
      return;
    }
    // Any extra GET /result (or anything else) is rejected.
    res.writeHead(405, { "content-type": "text/plain" });
    res.end("method not allowed");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const dir = await mkdtemp(join(tmpdir(), "flowcast-record-"));
  const outPath = join(dir, "walk.flow.json");
  const browser = await chromiumMod.chromium.launch({ headless: true });
  try {
    const recording = record(outPath, {
      startUrl: `${base}/form`,
      launch: async () => browser,
    });
    await postSeen;
    await new Promise((r) => setTimeout(r, 200));
    await browser.close();
    const recorded = await recording;

    // Recorded asset has the initial goto, the fill and the click, but no
    // trailing duplicate goto to /result.
    assert.equal(recorded.steps[0]?.action, "goto");
    assert.equal(recorded.steps[0]?.url, `${base}/form`);
    assert.ok(recorded.steps.some((s) => s.action === "fill" && s.value === "Lin"));
    assert.ok(recorded.steps.some((s) => s.action === "click"));
    assert.ok(
      !recorded.steps.some((s) => s.action === "goto" && s.url?.endsWith("/result")),
      "the navigation caused by the submit click must not be recorded as a goto",
    );
    // Persisted asset parses too.
    const fromDisk = await readFlowAsset(outPath);
    assert.equal(fromDisk.steps.length, recorded.steps.length);

    // Replay the recorded flow plus an extract on the result page.
    const replayAssetObj = {
      ...recorded,
      steps: [
        ...recorded.steps,
        { id: "s99", action: "extract" as const, target: { css: "#done" } },
      ],
    };
    requests.length = 0;
    const result = await replayAsset(replayAssetObj, {
      headless: true,
      log: () => {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.extracted.s99, "saved");
    assert.equal(
      requests.filter((r) => r === "GET /form").length,
      1,
      `expected one GET /form, got: ${requests.join(", ")}`,
    );
    assert.equal(
      requests.filter((r) => r === "POST /result").length,
      1,
      `expected one POST /result, got: ${requests.join(", ")}`,
    );
    assert.equal(
      requests.filter((r) => r === "GET /result").length,
      0,
      `replay must not re-issue GET /result, got: ${requests.join(", ")}`,
    );
  } finally {
    await browser.close().catch(() => {});
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// --- fix-record-close-browser-on-failure ------------------------------------
//
// record() launched Chromium and had no cleanup around context setup or the
// start-URL navigation: a rejection leaked the browser/context and kept the
// CLI's event loop alive. The failure path must close both and rethrow the
// original error; the success path still writes the asset.

function fakeRecordBrowser(opts: {
  gotoError?: Error;
  autoClose?: boolean;
}): {
  browser: import("playwright").Browser;
  counts: { contextClose: number; browserClose: number };
} {
  const counts = { contextClose: 0, browserClose: 0 };
  const contextHandlers: Record<string, Array<() => void>> = {};
  let navigatedHandler: ((frame: unknown) => void) | undefined;
  let currentUrl = "";
  const frame = { url: () => currentUrl };
  const page = {
    on(event: string, handler: (frame: unknown) => void) {
      if (event === "framenavigated") navigatedHandler = handler;
    },
    mainFrame() {
      return frame;
    },
    async goto(url: string) {
      if (opts.gotoError) throw opts.gotoError;
      currentUrl = url;
      navigatedHandler?.(frame);
    },
  };
  const context = {
    async newPage() {
      return page;
    },
    async exposeBinding() {},
    async addInitScript() {},
    on(event: string, handler: () => void) {
      (contextHandlers[event] ??= []).push(handler);
      if (opts.autoClose && event === "close") {
        setTimeout(() => handler(), 0);
      }
    },
    async close() {
      counts.contextClose++;
    },
  };
  const browser = {
    async newContext() {
      return context;
    },
    on() {},
    async close() {
      counts.browserClose++;
    },
  };
  return {
    browser: browser as unknown as import("playwright").Browser,
    counts,
  };
}

test("record closes context and browser when start-URL navigation fails", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { record } = await import("../src/record.js");
  const dir = await mkdtemp(join(tmpdir(), "flowcast-record-"));
  try {
    const boom = new Error("net::ERR_NAME_NOT_RESOLVED");
    const { browser, counts } = fakeRecordBrowser({ gotoError: boom });
    await assert.rejects(
      () =>
        record(join(dir, "out.flow.json"), {
          startUrl: "https://nonexistent.invalid/login",
          launch: async () => browser,
        }),
      /ERR_NAME_NOT_RESOLVED/,
    );
    assert.equal(counts.contextClose, 1);
    assert.equal(counts.browserClose, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("record still writes the asset on the success path (fake browser)", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { record } = await import("../src/record.js");
  const { readFlowAsset } = await import("../src/asset.js");
  const dir = await mkdtemp(join(tmpdir(), "flowcast-record-"));
  try {
    const out = join(dir, "ok.flow.json");
    const { browser, counts } = fakeRecordBrowser({ autoClose: true });
    const asset = await record(out, {
      startUrl: "https://example.test/start",
      launch: async () => browser,
    });
    assert.equal(asset.name, "ok");
    assert.equal(counts.browserClose, 0, "success path must not need to close the browser");
    const fromDisk = await readFlowAsset(out);
    assert.equal(fromDisk.name, "ok");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
