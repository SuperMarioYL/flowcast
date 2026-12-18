# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.10.0] - 2026-12-19

### Fixed
- **editor goto parameterization now saves a valid URL template**: the
  parameterize pill on a `goto` step overwrote `step.url` with a bare
  `{{key}}` reference, which the schema's URL validation rejects, so Save
  returned 400 and left the asset untouched. The editor now replaces the
  parsed URL's host with `{{key}}` while keeping scheme, port, path, query and
  hash (and defaults the new param to the previous host), so the parameterized
  step validates and saves. Fill/select parameterization still writes
  `{{key}}` into `step.value`.
- **record/replay no longer duplicate interaction-caused navigation**:
  recording a click that submits a POST form captured the resulting navigation
  as a trailing `goto`, and replay re-issued an extra GET of the destination
  while reporting success. `buildSteps` now drops a `goto` that immediately
  follows a click/fill/select interaction, and replay skips `page.goto` when
  the page has already reached the substituted URL.
- **editor Reload re-reads from disk and stale saves are rejected**: `GET
  /api/asset` served the startup cache, so "Reload from disk" showed stale
  content and Save could overwrite an external `replay --heal` write. GET now
  re-reads and validates the file, and Save rejects a changed on-disk signature
  with HTTP 409 without touching the file.
- **asset writes are atomic**: `writeFlowAsset` wrote directly over the target
  with truncation, so a failed or interrupted save could destroy the previous
  valid `.flow.json`. Writes now go to a sibling temp file, are fsynced and
  atomically renamed over the target; on failure the temp file is removed and
  the original asset is left unchanged.
- **editor Save preserves empty-string parameter defaults**: the page script
  mapped params with `default: p.default || undefined`, dropping `default: ""`
  and turning a runnable asset into a missing-parameter error. Defined empty
  defaults and descriptions are now kept.
- **malformed heal replies can no longer select candidate 0**:
  `parseHealChoice` coerced `null`, `""`, `false`, `true` and `[]` with
  `Number()` into valid-looking indices, so a malformed model answer picked an
  arbitrary candidate. Only JSON numbers (or strict numeric strings) are
  accepted; anything else returns null and replay rethrows the original
  selector miss.
- **record closes the browser when startup fails**: a failing navigation or
  context setup left the launched Chromium open and kept the CLI process
  alive. `record()` now closes the context and browser before rethrowing the
  original error.

## [0.9.0] - 2026-11-16

### Fixed
- **`validate` now checks parameters, as both READMEs promised**: the command
  only parsed the asset schema and printed `Valid`, so an asset whose replay
  fails immediately still passed CI. Verified: an asset declaring `account`
  as required (used by a `fill`) and an asset whose `goto` url is
  `https://{{host}}/login` with no declared `host` both printed `Valid` and
  exited 0, while `replay` refused them with `Missing required parameter(s)`.
  `validate` now runs the same parameter check replay does — required params
  need a value (default or otherwise) and every `{{key}}` must be declared or
  defaulted — and exits 1 through the existing `Invalid:` path. No browser and
  no model are involved.
- **`--heal` can now see non-interactive targets**: the live-DOM snapshot only
  collected interactive elements (`a, button, input, select, textarea, [role],
  [onclick]`) for every action except `fill`/`select`, but `extract` and
  `waitFor` legitimately target result spans, status divs and table cells.
  Verified: with a result `<span>` on the page, the candidate list contained
  only `#q` and `#go`; a stubbed model answer of index 0 healed the `extract`
  step onto the textbox, the heal was recorded in `healHistory`, and the step
  then extracted `""` while the run reported success. The snapshot now includes
  the failed bundle's tag name for `extract`/`waitFor` and orders those matches
  first, so the real target is a candidate.
- **`extract` fails loudly when the attribute is gone**: the step coalesced a
  missing attribute to `""` (`getAttribute(...) ?? ""`), so a site rename such
  as `href` → `data-href` printed `extract = ""` and `Replay succeeded` with
  exit 0 — indistinguishable from genuinely empty data. Verified: extracting
  `href` from a `<span>` reported success with an empty value. A `null`
  attribute now throws `Attribute "href" not found on the matched element.`
  Text extraction (no attribute) still returns the trimmed text content.
- **misspelled `--param` keys are rejected**: overrides were merged blindly, so
  `replay asset.flow.json --param accuont=alice` on an asset declaring
  `account` ran with the asset's default and exited 0. Verified against a live
  replay. The CLI now compares override keys with the asset's declared params
  plus every `{{key}}` its steps reference and throws
  `Unknown --param key(s): accuont. This asset declares/uses: account.` before
  launching a browser.

### Changed
- **action failures name the step**: errors raised after a selector resolved
  (hidden element, timeout, detached node, absent extract attribute) now read
  `Step "s2" (click) failed: <Playwright message>` instead of a bare Playwright
  message with no step context. Selector misses keep their dedicated
  `SelectorMissError` and heal semantics.

## [0.8.0] - 2026-10-14

### Fixed
- **releases now ship their artifacts**: at v0.7.0 the GitHub Release carried
  zero assets — the release workflow packed the npm tarball + checksums and
  stopped at `actions/upload-artifact` (a workflow artifact), while the
  publisher's local-dist path assumed "release.yml will attach them on the
  tagged CI run". Each side delegated to the other, so nothing was attached.
  The release workflow now type-checks and runs the full test suite before
  packing, waits briefly for the release to exist (it is created right after
  the tag push), and uploads `dist/*.tgz` + `dist/checksums.txt` to the
  release with `gh release upload --clobber` (idempotent on re-runs).
- **`--heal` infra failures no longer mask the selector miss**: the heal
  hook's contract is "return a fresh bundle or null so replay re-throws the
  original `SelectorMissError`", but an exception inside the hook escaped —
  a chat fetch failure (network error, provider 5xx, timeout) or a
  `page.evaluate` race where a navigation destroyed the execution context
  mid-snapshot replaced the actionable error with a raw infra message
  (verified by probe: a throwing `evaluate` rejected `hook.heal` with
  "Execution context was destroyed"). `createHealHook` now converts both
  failures into a logged reason plus `null`, so replay still reports the
  selector miss and the heal-failure cause stays visible.

### Security
- **the local editor rejects cross-origin writes**: the `flowcast edit`
  server accepted a cross-origin `POST /api/asset` with `content-type:
  text/plain` — a CORS simple request needs no preflight, so any web page
  open in the user's browser could rewrite the `.flow.json` on disk while the
  editor ran (verified by probe: an attacker asset was persisted with status
  200); a rebound DNS name pointing at 127.0.0.1 could additionally read the
  asset. The server now validates the `Host` header against the bound server
  and rejects POSTs whose `Origin` (when present) is not the editor's own
  (403). `curl` and same-origin saves are unaffected.

## [0.7.0] - 2026-09-11

### Fixed
- **`--timeout`/`--port` typos hung replay or crashed edit**: both numeric CLI
  options were coerced with a bare `Number(v)`, so a value like `--timeout 5s`
  silently became `NaN`. For `--timeout`, NaN flowed unchecked into Playwright
  and disabled the per-step timeout entirely — a replay against a missing
  selector hung forever with no error (verified: >150s with zero progress vs.
  a ~1s `SelectorMissError` with a valid timeout). For `edit --port`, NaN
  reached `server.listen(NaN)` and crashed with a raw `RangeError` that never
  named the flag. Both options now validate as integers at the parsing layer
  and reject bad input with a readable error naming the flag and the value
  (`Invalid --timeout "5s": expected a positive integer`). `--timeout 0` is
  rejected too (it previously insta-failed every step); `--port 0` remains
  valid (random free port, matching the documented default).

### Added
- **editor parameterization for `goto` urls and `extract` attribute values**:
  replay substitutes `{{param}}` on four step surfaces (goto url, fill value,
  select value, extract attribute), but the editor's editable field +
  "→ parameterize" pill only covered fill/select — a goto url sat in a
  disabled input and an extract attribute was not rendered at all, so
  `url: "{{host}}"` could only be produced by hand-editing the JSON. The
  editor now renders editable url and attribute fields with the same pill for
  goto/extract steps, and `parameterize()` writes the `{{key}}` ref into
  `step.url` for goto steps (auto-declaring the param with the current url as
  its default). Saves flow through the same Zod validation, so a goto url
  edited to an invalid value is rejected and the on-disk asset is untouched.

### Changed
- **package-lock.json version lockstep**: the lockfile's embedded package
  version (root and `packages.""`) had read `0.1.0` since the first release —
  five releases stale — and still carried a root `license: MIT` while
  package.json is Apache-2.0. The lock is regenerated during the v0.7.0
  lockstep, and a new `test/version.test.ts` asserts the VERSION file,
  package.json, package-lock.json (both embedded copies), and
  `web/site.json` `content_version` all agree, plus a matching CHANGELOG
  section — so no version surface can silently lag again.

## [0.6.0] - 2026-08-29

### Fixed
- **label-forwarded checkbox/radio/button clicks double-captured**: the
  recorder overlay's click handler emitted a click for the `<label>` itself
  whenever the user clicked a label (e.g. `<label for="chk">Remember me</label>`),
  AND the change handler emitted a click for the forwarded checkbox. Replay
  therefore toggled the box twice, leaving a recorded "check the box" as
  UNCHECKED (and a `<label for="submitBtn">` submitted the form twice). The
  click handler now skips `<label>` targets — a label is a non-interactive
  forwarder, and the forwarded control's own click/change is captured
  separately, so exactly one step is recorded.
- **date/time/datetime-local/month/week/color/range input values dropped during
  recording**: the change handler only emitted a `fill` for text-like inputs
  (`text|password|email|search|tel|url|number` + textarea); the value-bearing
  picker types fired `change` but were in neither the fill list nor the
  checkbox/radio list, so their picked value was silently dropped (a date
  replayed empty, a color replayed `#000000`). The change handler now captures
  these as `fill` steps carrying `el.value`, and the click handler skips them so
  a click does not also emit a value-less click. `file` inputs are intentionally
  left out (replay needs `setInputFiles`, not `fill`).

### Added
- **parameterized `goto` urls**: `{{param}}` references in a `goto` step's url
  are now resolved (no longer rejected) before navigating — the v0.4.0
  superRefine that blocked `{{param}}` in goto urls is gone, the goto branch
  substitutes via `injectValue`, and `referencedParamKeys` scans `step.url` so a
  url ref is declared/required like a fill/select ref. The single most visible
  hardcoded value in a flow (host/path/environment) can now be parameterized,
  completing the m2 parameterization story for multi-tenant/staging-vs-prod
  flows. zod's `.url()` already accepts brace templates; an unresolved url param
  errors loudly at replay via `resolveParams`/`injectValue`.

## [0.5.0] - 2026-08-14

### Fixed
- **submit/button-type input clicks dropped during recording**: the recorder
  overlay's click handler blanket-returned for all `input`/`textarea`/`select`
  tags, claiming they were "handled by change" — but the change handler only
  covers text-like inputs (fill) and checkbox/radio (click). `<input
  type="submit">`, `type="button"`, `type="image"`, and `type="reset">` clicks
  were silently dropped, so a recorded flow that submits a form via a submit
  input omitted the submit step and replay never submitted the form. The click
  handler now uses a type-aware guard: only text-like + checkbox/radio inputs
  and textarea/select are skipped; submit/button/image/reset fall through to
  emit a click.
- **extract step value not param-injected**: the `extract` action used
  `step.value` directly as the attribute name without calling `injectValue`,
  unlike the `fill` and `select` branches. A parameterized extract value
  (`{{attr}}`) was required by `resolveParams` but never substituted, silently
  using the literal `{{attr}}` string as the attribute name (→ null → empty
  extract). The extract case now calls `injectValue(step.value, values)` before
  using it as the attribute name, matching fill/select.
- **README license label drift (MIT → Apache-2.0)**: the LICENSE file and
  `package.json` are Apache-2.0, but the README.md footer and README.en.md
  badge + footer still said MIT. All README license references are now aligned
  to Apache-2.0 in both files.

## [0.4.0] - 2026-08-11

### Fixed
- **partial-heal persistence on later-step failure**: the `replay` action only
  wrote healed selectors back on full-replay success, so in a multi-step flow
  where an earlier step healed but a LATER step then failed, every heal
  performed before the failing step was silently discarded (and the LLM was
  re-billed on the next run). The action now snapshots `healHistory` lengths
  before replay and persists any heal that happened during this run (when
  `--write`) before re-throwing, so completed heals survive a later-step
  failure.
- **heal parse greedy regex**: `parseHealChoice` used a greedy `/\{[\s\S]*\}/`
  that spanned from the first `{` to the last `}`, so a chatty model (the
  default `gpt-4o-mini`) wrapping the answer JSON in prose containing braces
  (e.g. `(confidence {high})`) broke `JSON.parse` and heal silently failed. It
  now scans for balanced, string-aware `{...}` objects and returns the first
  that parses to a valid `HealChoice`.
- **goto url `{{param}}` not injected**: the goto branch used `step.url`
  verbatim (no `injectValue`, unlike fill/select), and Zod's `.url()` accepts
  `https://{{host}}/login`, so a `{{param}}` in a url navigated to a
  literal-brace URL and failed confusingly. The `StepSchema` superRefine now
  rejects `{{` in a goto url loudly so `validate`/`replay` fail fast.
- **edit hangs when tab closed without Save & close**: closing the browser tab
  without clicking "Save & close" fired no server-observable event, so
  `flowcast edit` hung on a leaked port forever with no SIGINT handler. The
  editor now registers SIGINT/SIGTERM handlers that call `stop()` (and remove
  themselves) so Ctrl-C frees the port and resolves `done`.
- **resolveLocator returns first on ambiguous match**: `resolveLocator`
  returned the first DOM element as soon as `count >= 1`, but the invariant is
  "exactly one element wins"; an ambiguous clue (e.g. `getByRole` matching
  several elements) silently picked the first element — possibly the wrong one.
  It now returns ONLY on `count === 1`, falls through to the next clue on
  ambiguity, and throws `SelectorMissError` (→ `--heal`) when no clue is
  unique; `bundleResolves` is tightened symmetrically.

## [0.3.0] - 2026-08-06

### Fixed
- **--no-write heal persistence**: the `replay` command now declares a positive
  `--write` flag (default true) alongside `--no-write`, so heal writeback
  persists by default and `--write` is a recognized option (previously only
  `--no-write` was declared, so `--write` was an unknown option commander
  rejected).
- **isDirectRun detection**: replaced the
  `import.meta.url === \`file://\${argv[1]}\`` string check with a `realpath`
  comparison so direct-run detection is robust on Windows backslash paths, paths
  with spaces / URL-special chars, and symlinked dirs (was silently disabling
  the CLI in those environments). Extracted as an exported `isDirectRun()`
  helper.
- **heal fetch timeout**: wrapped `defaultChat`'s LLM fetch in an
  `AbortController` with a 120s default timeout; on abort throws a readable
  "LLM request timed out after Ns" error so a stalled endpoint fails loudly
  instead of hanging `--heal` replay forever.

## [0.2.0] - 2026-08-01

### Added
- **m4 — validate command**: `flowcast validate <asset>` parses and Zod-validates a
  `.flow.json` with no browser and no LLM, reporting step/param errors with paths and
  a CI-friendly non-zero exit code. Reuses `parseFlowAsset` (zero new deps).

### Fixed
- **replay timeout budget**: `resolveLocator` now shares a single deadline across all
  selector clues instead of giving each at least 500ms, so a step's configured
  `--timeout` is honored when several clues miss (previously N clues could overrun by
  up to N×500ms — the exact stall on the `--heal` retry path).
- **recorder fill collapse**: `buildSteps` now collapses consecutive `fill` events on
  elements captured without a css/xpath selector (role+name/text only), so typing into
  such a field produces one fill step with the final value instead of one step per
  keystroke.

## [0.1.0] - 2026-06-23

### Added
- **m1 — record & replay asset**: record a multi-step human walkthrough on a real
  site and persist it as a schema-valid `.flow.json` flow-asset; replay it as-is
  with zero LLM re-inference.
- **m2 — parameterize & heal**: a local editor UI to parameterize captured step
  values (`{{param}}`); `replay --heal` re-locates a drifted selector against the
  live DOM using the SelectorBundle clues and your own LLM API key, then writes the
  repair back into the asset.
- **m3 — polished demo & example**: a runnable bundled sample asset
  (`examples/login-and-export.flow.json`), a scripted demo, and a bilingual README
  (zh primary + English sibling).

[Unreleased]: https://github.com/SuperMarioYL/flowcast/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/SuperMarioYL/flowcast/releases/tag/v0.5.0
[0.4.0]: https://github.com/SuperMarioYL/flowcast/releases/tag/v0.4.0
[0.3.0]: https://github.com/SuperMarioYL/flowcast/releases/tag/v0.3.0
[0.2.0]: https://github.com/SuperMarioYL/flowcast/releases/tag/v0.2.0
[0.1.0]: https://github.com/SuperMarioYL/flowcast/releases/tag/v0.1.0
