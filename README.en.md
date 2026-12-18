**English** | [简体中文](README.md)

<picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="assets/presentation/hero-mobile-dark.svg">
  <source media="(max-width: 640px)" srcset="assets/presentation/hero-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="assets/presentation/hero-dark.svg">
  <img src="assets/presentation/hero-light.svg" width="1000" alt="Record, edit and replay parameterized browser flows with steps and locator clues stored in a structured asset.">
</picture>

**Record, edit and replay parameterized browser flows with steps and locator clues stored in a structured asset.**

[![Version](https://img.shields.io/badge/version-0.10.0-blue)](https://github.com/SuperMarioYL/flowcast/releases)
[![Node.js](https://img.shields.io/badge/node-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-Apache--2.0-green)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/SuperMarioYL/flowcast/ci.yml?branch=main&label=ci)](https://github.com/SuperMarioYL/flowcast/actions/workflows/ci.yml)

[Website](https://flowcast.lei6393.com) · [Demo record](docs/demo-results.json)

## Why use it

Repeated logins, forms and extraction tasks often share fixed steps with a few changing inputs. FlowCast saves steps in .flow.json and injects input parameters for repeatable review and execution. When a page changes, replay first tries existing locator clues; optional model repair follows only after those fail.

## Architecture

<picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="assets/presentation/architecture-mobile-dark.svg">
  <source media="(max-width: 640px)" srcset="assets/presentation/architecture-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="assets/presentation/architecture-dark.svg">
  <img src="assets/presentation/architecture-light.svg" width="1000" alt="The Zod schema in asset.ts defines actions, parameters and SelectorBundle. record captures browser actions, params resolves variables and replay executes goto/fill/click/select/waitFor/extract through Playwright. heal submits DOM and clues to the configured model and records healHistory; the local editor updates assets.">
</picture>

The Zod schema in asset.ts defines actions, parameters and SelectorBundle. record captures browser actions, params resolves variables and replay executes goto/fill/click/select/waitFor/extract through Playwright. heal submits DOM and clues to the configured model and records healHistory; the local editor updates assets.

Source entry points: [src/asset.ts](src/asset.ts) · [src/params.ts](src/params.ts) · [src/replay.ts](src/replay.ts) · [src/record.ts](src/record.ts) · [src/heal.ts](src/heal.ts) · [src/cli.ts](src/cli.ts) · [schema/flow-asset.schema.json](schema/flow-asset.schema.json)

## Install

Requires Node.js 22+ and Chromium. The example starts a temporary local HTTP server and uses a real headless browser, without a remote site.

```bash
git clone https://github.com/SuperMarioYL/flowcast.git
cd flowcast
npm ci
npm run build
npx playwright install chromium
```

## Quickstart

A self-contained script supplies complete HTML and a four-step asset, injects name=Lin, fills the form and extracts the result. It uses no LLM and does not validate remote sites or healing.

```bash
node examples/presentation-demo.mjs
```

Complete inputs and execution steps are included in the commands above and the [demo record](docs/demo-results.json).

## Usage

```bash
node dist/cli.js validate examples/login-and-export.flow.json
node dist/cli.js record login.flow.json --url https://example.com/login
node dist/cli.js edit login.flow.json
node dist/cli.js replay login.flow.json --param account=alice
node dist/cli.js replay login.flow.json --heal
```
Use an accessible real page for recording; `login.flow.json` is the file produced in that step. `--headed` shows replay and `--timeout <ms>` sets the per-step timeout. `replay --heal` re-locates against the live DOM with your own `FLOWCAST_LLM_API_KEY` and writes the repair back by default; `--no-write` repairs only the current run without saving. Parameters must be declared by the asset or referenced by a step: a missing required value, or a `--param` key the asset does not use, is an error. An `extract` step fails when its attribute is absent instead of silently returning an empty value, and action failures name the step id.

In the editor, both a `goto` URL and an `extract` attribute name are editable and parameterizable: clicking "→ parameterize" on a `goto` step replaces the host with `{{key}}` while preserving scheme, port, path, query and fragment, producing a valid URL template. Recording does not emit a `goto` step for navigation already caused by the preceding `click`/`fill`/`select`, and replay skips `page.goto` when the page is already at the target URL. "Reload from disk" re-reads the file, and saving a stale snapshot after an external edit returns a conflict instead of overwriting it.

## Recorded demo

<picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="assets/presentation/process-mobile-dark.svg">
  <source media="(max-width: 640px)" srcset="assets/presentation/process-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="assets/presentation/process-dark.svg">
  <img src="assets/presentation/process-light.svg" width="1000" alt="A self-contained script supplies complete HTML and a four-step asset, injects name=Lin, fills the form and extracts the result. It uses no LLM and does not validate remote sites or healing.">
</picture>

### Replay the local form

Returns ok=true, stepsRun=4 and Hello, Lin.

```text
$ node examples/presentation-demo.mjs
{
  "ok": true,
  "stepsRun": 4,
  "extracted": {
    "result": "Hello, Lin"
  },
  "healed": false
}
```

The 60-second recording script is [docs/demo.tape](docs/demo.tape): it replays the bundled `examples/login-and-export.flow.json`, breaks the click step's selector with `examples/demo_break_selector.mjs` to show the real selector miss, then demonstrates `--heal` re-locating and writing the repair back. The recording uses a tiny deterministic local stub responder (`examples/demo_llm_stub.mjs`) instead of a real provider; with your own `FLOWCAST_LLM_API_KEY` and base URL, the same `--heal` path calls your provider. It needs network access to that remote fixture.

## Capabilities and integration

<picture>
  <source media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="assets/presentation/integrations-mobile-dark.svg">
  <source media="(max-width: 640px)" srcset="assets/presentation/integrations-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="assets/presentation/integrations-dark.svg">
  <img src="assets/presentation/integrations-light.svg" width="1000" alt="Normal replay needs no model. record and edit use an interactive browser; validate checks asset structure and parameters only. With heal enabled, page DOM is sent to the configured Chat Completions service.">
</picture>

Normal replay needs no model. record and edit use an interactive browser; validate checks asset structure and parameters only. With heal enabled, page DOM is sent to the configured Chat Completions service.

## Configuration

Healing reads `FLOWCAST_LLM_API_KEY` (or OPENAI_API_KEY), `FLOWCAST_LLM_BASE_URL` and `FLOWCAST_LLM_MODEL`. Steps accept timeoutMs and redundant CSS, XPath, role/name, text and structural clues. The example asset contains only public demo credentials, no private secrets; inspect values in real recorded assets.

## Roadmap and scope

Recording, editing, validation, replay and optional repair are implemented. Hosted scheduling, team collaboration and failure notifications remain future service directions.

- Layout, authentication and business-logic changes can invalidate an asset; replay and model repair do not guarantee permanent success.
- The demo's `--heal` step uses a local stub responder rather than a live model provider, and does not test the recording UI.

![Terminal recording](assets/demo.gif) · [Recording script](docs/demo.tape)

## License

[Apache-2.0](LICENSE) © 2026 SuperMarioYL
