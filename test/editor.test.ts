import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { editorHtml, startEditor } from "../src/ui/editor.js";
import { writeFlowAsset, readFlowAsset, type FlowAsset } from "../src/asset.js";
import { replayAsset } from "../src/replay.js";
import { validateAssetCommand } from "../src/cli.js";
import { injectValue, resolveParams } from "../src/params.js";

const SAMPLE: FlowAsset = {
  version: "1",
  name: "sample",
  params: [],
  steps: [
    { id: "s1", action: "goto", url: "https://example.com/login" },
    { id: "s2", action: "fill", target: { css: "#u" }, value: "alice" },
  ],
};

test("editorHtml is a self-contained page with the editor endpoints", () => {
  const html = editorHtml();
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /\/api\/asset/);
  assert.match(html, /parameterize/);
});

async function tmpAsset(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "flowcast-edit-"));
  const path = join(dir, "sample.flow.json");
  await writeFlowAsset(path, SAMPLE);
  return path;
}

async function chromiumAvailable(): Promise<boolean> {
  try {
    const { chromium } = await import("playwright");
    const b = await chromium.launch({ headless: true });
    await b.close();
    return true;
  } catch {
    return false;
  }
}

async function waitForEditorLoaded(page: import("playwright").Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = document.getElementById("status");
    return !!s && s.textContent !== null && s.textContent.startsWith("Loaded");
  });
}

test("editor serves GET /api/asset with the on-disk asset", async () => {
  const path = await tmpAsset();
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    const res = await fetch(handle.url + "api/asset");
    const data = (await res.json()) as { path: string; asset: FlowAsset };
    assert.equal(data.path, path);
    assert.equal(data.asset.name, "sample");
    assert.equal(data.asset.steps.length, 2);
  } finally {
    handle.stop();
  }
});

test("POST /api/asset validates and writes a parameterized asset back to disk", async () => {
  const path = await tmpAsset();
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    const edited: FlowAsset = {
      version: "1",
      name: "sample-edited",
      params: [{ key: "account", required: true, default: "alice" }],
      steps: [
        { id: "s1", action: "goto", url: "https://example.com/login" },
        { id: "s2", action: "fill", target: { css: "#u" }, value: "{{account}}" },
      ],
    };
    const res = await fetch(handle.url + "api/asset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(edited),
    });
    const data = (await res.json()) as { ok: boolean };
    assert.equal(data.ok, true);

    // Disk round-trips through the schema.
    const onDisk = await readFlowAsset(path);
    assert.equal(onDisk.name, "sample-edited");
    assert.equal(onDisk.params[0]?.key, "account");
    assert.equal(onDisk.steps[1]?.value, "{{account}}");

    const raw = await readFile(path, "utf8");
    assert.match(raw, /\{\{account\}\}/);
  } finally {
    handle.stop();
  }
});

test("POST /api/asset rejects a malformed asset with 400", async () => {
  const path = await tmpAsset();
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    const res = await fetch(handle.url + "api/asset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: "1", name: "", steps: [] }),
    });
    assert.equal(res.status, 400);
    const data = (await res.json()) as { ok: boolean; error: string };
    assert.equal(data.ok, false);
    assert.ok(data.error.length > 0);
  } finally {
    handle.stop();
  }
});

// --- fix-edit-command-hangs-when-tab-closed-without-save-close ---------------
//
// `done` was resolved ONLY by `stop()`, reachable solely via `POST /api/close`
// (or an external handle.stop()). Closing the browser tab without clicking
// "Save & close" fires no server-observable event, so `flowcast edit` hung on a
// leaked port forever with no SIGINT handler. The fix registers SIGINT/SIGTERM
// handlers in startEditor that call stop() (and remove themselves on stop), so
// Ctrl-C frees the port and resolves done. We exercise it by invoking the
// registered handler directly (no real signal needed).

test("editor SIGINT handler resolves done and removes itself on stop", async () => {
  const path = await tmpAsset();
  const before = new Set(process.listeners("SIGINT"));
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    const added = process.listeners("SIGINT").filter((h) => !before.has(h));
    assert.ok(added.length >= 1, "startEditor must register a SIGINT handler");

    // Invoke the handler the way a real Ctrl-C would.
    const handler = added[0] as (() => void) | undefined;
    assert.ok(handler, "SIGINT handler present");
    await handler!();

    // done must resolve promptly (stop() ran).
    await Promise.race([
      handle.done,
      new Promise<void>((_, rej) =>
        setTimeout(
          () => rej(new Error("done did not resolve after SIGINT")),
          1000,
        ),
      ),
    ]);

    // The handler must be removed after stop() so it doesn't leak across
    // repeated editor sessions (and so the process can exit normally).
    const after = process.listeners("SIGINT").filter((h) => !before.has(h));
    assert.equal(after.length, 0, "SIGINT handler removed after stop");
  } finally {
    handle.stop();
  }
});

// --- editor-parameterize-goto-url-and-extract-value ---------------------------
//
// Replay substitutes {{param}} on four step surfaces (goto url, fill value,
// select value, extract attr), but the editor rendered an editable field +
// "→ parameterize" pill ONLY for fill/select: a goto url sat in a disabled
// input and an extract attribute was not rendered at all — url: "{{host}}"
// could only be produced by hand-editing the JSON. The fix renders editable
// fields (data-f="url" / data-f="value") with the same pill for goto and
// extract steps, and parameterize() writes the ref into step.url for goto.

test("editorHtml renders editable url/attribute fields with parameterize pills for goto and extract steps", () => {
  const html = editorHtml();
  // goto steps get an editable url field wired to step.url...
  assert.match(html, /data-f="url"/, "goto url must be an editable data-f=url field");
  // ...and extract steps join fill/select in the editable value group.
  assert.match(
    html,
    /s\.action === "fill" \|\| s\.action === "select" \|\| s\.action === "extract"/,
    "extract steps must render the editable value field",
  );
  // parameterize() must write the {{key}} ref into the surface replay
  // substitutes for that action: step.url for goto (as a URL-valid template,
  // see fix-editor-goto-parameterize-url-template below), step.value otherwise.
  assert.match(
    html,
    /new URL\(step\.url/,
    "goto parameterize must parse the current url into a valid template",
  );
  assert.match(
    html,
    /step\.url = parsed\.protocol/,
    "goto parameterize must rewrite step.url as a scheme-bearing template",
  );
});

test("editor round-trips an asset with parameterized goto url and extract attribute", async () => {
  const dir = await mkdtemp(join(tmpdir(), "flowcast-edit-param-"));
  const path = join(dir, "param.flow.json");
  // The shape the editor's new url/attribute fields + pills produce.
  const edited: FlowAsset = {
    version: "1",
    name: "param-asset",
    params: [
      { key: "host", required: true, default: "127.0.0.1:8080" },
      { key: "attr", required: true, default: "href" },
    ],
    steps: [
      { id: "s1", action: "goto", url: "http://{{host}}/login" },
      { id: "s2", action: "fill", target: { css: "#u" }, value: "alice" },
      { id: "s3", action: "extract", target: { css: "#u" }, value: "{{attr}}" },
    ],
  };
  await writeFlowAsset(path, edited);
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    // The editor-produced shape validates and persists (server-side Zod).
    const res = await fetch(handle.url + "api/asset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(edited),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    assert.equal(data.ok, true, `editor must accept the parameterized asset: ${data.error}`);

    // Disk round-trips the parameterized surfaces.
    const onDisk = await readFlowAsset(path);
    assert.equal(onDisk.steps[0]?.url, "http://{{host}}/login");
    assert.equal(onDisk.steps[2]?.value, "{{attr}}");
  } finally {
    handle.stop();
  }
  await rm(dir, { recursive: true, force: true });
});

test("editor rejects a goto url edited to an invalid value (cannot persist a broken asset)", async () => {
  const path = await tmpAsset();
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    const res = await fetch(handle.url + "api/asset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...SAMPLE,
        steps: [
          { id: "s1", action: "goto", url: "not a url" },
          { id: "s2", action: "fill", target: { css: "#u" }, value: "alice" },
        ],
      }),
    });
    assert.equal(res.status, 400);
    const data = (await res.json()) as { ok: boolean; error: string };
    assert.equal(data.ok, false);
    assert.match(data.error, /url/, "the error must point at the url");

    // The on-disk asset is unchanged by the rejected save.
    const onDisk = await readFlowAsset(path);
    assert.equal(onDisk.steps[0]?.url, "https://example.com/login");
  } finally {
    handle.stop();
  }
});

// --- fix-editor-goto-parameterize-url-template -------------------------------
//
// parameterize() on a goto step wrote the bare "{{key}}" into step.url, which
// StepSchema rejects (z.string().url()) — Save returned 400 and the asset could
// not be saved. The fix keeps the url a valid template by replacing only the
// hostname (preserving scheme, port, path, query, hash) and defaulting the new
// param to the previous host.

test("parameterize on a goto step produces a valid URL template that saves, validates and replays", async (t) => {
  if (!(await chromiumAvailable())) {
    t.skip("Chromium not installed (run: npx playwright install chromium)");
    return;
  }
  const { chromium } = await import("playwright");
  const requested: string[] = [];
  const fixture = createServer((req, res) => {
    requested.push(req.url ?? "");
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<!doctype html><html><body><input id="u" /></body></html>');
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const fixturePort = (fixture.address() as AddressInfo).port;

  const dir = await mkdtemp(join(tmpdir(), "flowcast-edit-goto-"));
  const path = join(dir, "goto-param.flow.json");
  const initial: FlowAsset = {
    version: "1",
    name: "goto-param",
    params: [],
    steps: [
      {
        id: "s1",
        action: "goto",
        url: `http://example.com:${fixturePort}/login?next=%2Fhome#top`,
      },
      { id: "s2", action: "fill", target: { css: "#u" }, value: "alice" },
    ],
  };
  await writeFlowAsset(path, initial);
  const handle = await startEditor(path, { open: false, log: () => {} });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.on("dialog", (d) => {
      void d.accept("host");
    });
    await page.goto(handle.url);
    await waitForEditorLoaded(page);
    await page.click('[data-param="0"]');
    await page.waitForFunction(() => {
      const el = document.querySelector('input[data-f="url"]') as HTMLInputElement | null;
      return !!el && el.value.includes("{{host}}");
    });

    const producedUrl = await page.inputValue('input[data-f="url"]');
    assert.equal(
      producedUrl,
      `http://{{host}}:${fixturePort}/login?next=%2Fhome#top`,
      "hostname is replaced while scheme/port/path/query/hash are preserved",
    );

    const saveResponse = page.waitForResponse(
      (r) => r.url().endsWith("/api/asset") && r.request().method() === "POST",
    );
    await page.click("#save");
    const res = await saveResponse;
    assert.equal(res.status(), 200);
    assert.equal(((await res.json()) as { ok: boolean }).ok, true);

    // Persisted asset validates and defaults the new param to the old host.
    const persisted = await readFlowAsset(path);
    assert.equal(
      persisted.steps[0]?.url,
      `http://{{host}}:${fixturePort}/login?next=%2Fhome#top`,
    );
    assert.equal(
      persisted.params.find((p) => p.key === "host")?.default,
      "example.com",
    );
    const lines: string[] = [];
    assert.equal(
      await validateAssetCommand(path, (l) => lines.push(l)),
      true,
      "flowcast validate must accept the parameterized goto asset",
    );

    // Replaying the persisted asset substitutes the host param and navigates.
    const replayResult = await replayAsset(persisted, {
      params: { host: "127.0.0.1" },
      headless: true,
      log: () => {},
    });
    assert.equal(replayResult.ok, true);
    assert.equal(replayResult.stepsRun, 2);
    assert.ok(
      requested.some((u) => u.startsWith("/login")),
      "the substituted URL must reach the local fixture",
    );
  } finally {
    await browser.close();
    handle.stop();
    fixture.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("parameterize leaves an unparseable goto url unchanged instead of writing a broken template", async (t) => {
  if (!(await chromiumAvailable())) {
    t.skip("Chromium not installed (run: npx playwright install chromium)");
    return;
  }
  const { chromium } = await import("playwright");
  const path = await tmpAsset();
  const handle = await startEditor(path, { open: false, log: () => {} });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.on("dialog", (d) => {
      void d.accept("host");
    });
    await page.goto(handle.url);
    await waitForEditorLoaded(page);
    await page.fill('input[data-f="url"]', "not-a-url");
    await page.click('[data-param="0"]');
    assert.equal(await page.inputValue('input[data-f="url"]'), "not-a-url");
    assert.equal(await page.locator("#paramList .prow").count(), 0);
  } finally {
    await browser.close();
    handle.stop();
  }
});

// --- fix-editor-reload-from-disk-cache ---------------------------------------
//
// GET /api/asset returned the startup-cached `current` object, so "Reload from
// disk" restored the stale snapshot and Save overwrote external edits (e.g. a
// `replay --heal` writeback). GET now re-reads and validates the file, and POST
// rejects a stale snapshot with 409 instead of clobbering the disk.

test("editor reload returns an external on-disk edit instead of the startup cache", async () => {
  const path = await tmpAsset();
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    const initialRes = await fetch(handle.url + "api/asset");
    const initial = (await initialRes.json()) as { asset: FlowAsset };
    assert.equal(initial.asset.name, "sample");

    const external: FlowAsset = {
      version: "1",
      name: "healed-by-replay",
      params: [],
      steps: [
        { id: "s1", action: "goto", url: "https://example.com/login" },
        {
          id: "s2",
          action: "fill",
          target: { css: "#u-v2" },
          value: "alice",
          healHistory: [
            {
              at: "2026-12-19T00:00:00.000Z",
              from: { css: "#u" },
              to: { css: "#u-v2" },
              reason: "selector drifted",
            },
          ],
        },
      ],
    };
    await writeFlowAsset(path, external);

    const res = await fetch(handle.url + "api/asset");
    assert.equal(res.status, 200);
    const reloaded = (await res.json()) as { asset: FlowAsset };
    assert.equal(reloaded.asset.name, "healed-by-replay");
    assert.equal(reloaded.asset.steps[1]?.target?.css, "#u-v2");
    assert.equal(reloaded.asset.steps[1]?.healHistory?.length, 1);
    assert.deepEqual(reloaded.asset, await readFlowAsset(path));
  } finally {
    handle.stop();
  }
});

test("editor rejects a stale POST with 409 and leaves the external edit untouched", async () => {
  const path = await tmpAsset();
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    const initialRes = await fetch(handle.url + "api/asset");
    const initial = (await initialRes.json()) as { asset: FlowAsset };

    const externalRaw = `${JSON.stringify(
      {
        version: "1",
        name: "external-edit",
        params: [],
        steps: [
          { id: "s1", action: "goto", url: "https://example.com/login" },
          { id: "s2", action: "fill", target: { css: "#u" }, value: "alice" },
        ],
      },
      null,
      2,
    )}\n`;
    await writeFile(path, externalRaw, "utf8");

    const res = await fetch(handle.url + "api/asset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(initial.asset),
    });
    assert.equal(res.status, 409);
    const data = (await res.json()) as { ok: boolean; error: string };
    assert.equal(data.ok, false);
    assert.match(data.error, /stale/i);
    assert.match(data.error, /Reload from disk/i);
    assert.equal(
      await readFile(path, "utf8"),
      externalRaw,
      "the external edit must stay byte-for-byte unchanged",
    );
  } finally {
    handle.stop();
  }
});

test("editor GET then POST still saves when no external change occurred", async () => {
  const path = await tmpAsset();
  const handle = await startEditor(path, { open: false, log: () => {} });
  try {
    const initialRes = await fetch(handle.url + "api/asset");
    const initial = (await initialRes.json()) as { asset: FlowAsset };
    const edited: FlowAsset = { ...initial.asset, name: "edited-after-get" };
    const res = await fetch(handle.url + "api/asset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(edited),
    });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { ok: boolean }).ok, true);
    assert.equal((await readFlowAsset(path)).name, "edited-after-get");
  } finally {
    handle.stop();
  }
});

// --- fix-editor-preserve-empty-default ---------------------------------------
//
// collect() built params with `default: p.default || undefined`, dropping a
// defined empty-string default and turning a runnable asset into "Missing
// required parameter(s)". The fix omits only genuinely absent values.

test("editor Save preserves an empty-string param default and omits an absent one", async (t) => {
  if (!(await chromiumAvailable())) {
    t.skip("Chromium not installed (run: npx playwright install chromium)");
    return;
  }
  const { chromium } = await import("playwright");
  const dir = await mkdtemp(join(tmpdir(), "flowcast-edit-empty-"));
  const path = join(dir, "empty-default.flow.json");
  const initial: FlowAsset = {
    version: "1",
    name: "empty-default",
    params: [
      { key: "prefix", default: "", required: false, description: "" },
      { key: "suffix", default: "pre", required: true },
      { key: "plain", required: false },
    ],
    steps: [
      { id: "s1", action: "fill", target: { css: "#u" }, value: "{{prefix}}x" },
    ],
  };
  await writeFlowAsset(path, initial);
  const handle = await startEditor(path, { open: false, log: () => {} });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(handle.url);
    await waitForEditorLoaded(page);
    const saveResponse = page.waitForResponse(
      (r) => r.url().endsWith("/api/asset") && r.request().method() === "POST",
    );
    await page.click("#save");
    const res = await saveResponse;
    assert.equal(res.status(), 200);

    const onDisk = await readFlowAsset(path);
    const byKey = new Map(onDisk.params.map((p) => [p.key, p]));
    assert.equal(byKey.get("prefix")?.default, "", "empty default must survive Save");
    assert.equal(byKey.get("suffix")?.default, "pre");
    assert.equal(byKey.get("plain")?.default, undefined);
    assert.equal(byKey.get("suffix")?.required, true);
    assert.equal(byKey.get("prefix")?.required, false);

    const values = resolveParams(onDisk);
    assert.equal(values.prefix, "");
    assert.equal(injectValue(onDisk.steps[0]?.value ?? "", values), "x");
    const lines: string[] = [];
    assert.equal(
      await validateAssetCommand(path, (l) => lines.push(l)),
      true,
      "the saved asset must still validate",
    );
  } finally {
    await browser.close();
    handle.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
