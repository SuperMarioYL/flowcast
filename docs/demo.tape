# FlowCast demo tape — rendered to assets/demo.gif by .github/workflows/demo.yml
#
# Story (the narrative hook from the plan): replay a recorded login+export
# asset with zero LLM calls, break the click step's selector so replay really
# misses, then watch `replay --heal` re-locate it against the live DOM and
# write the repair back. The recording cannot call a real provider, so it uses
# the tiny deterministic local stub `examples/demo_llm_stub.mjs`
# (FLOWCAST_LLM_BASE_URL=http://127.0.0.1:8787/v1). With your own
# FLOWCAST_LLM_API_KEY/base URL, the same --heal path calls your provider.
#
# Render locally with: vhs docs/demo.tape   (https://github.com/charmbracelet/vhs)

Output assets/demo.gif

Set Shell "bash"
Set FontSize 18
Set Width 1200
Set Height 640
Set Padding 24
Set Theme "Catppuccin Mocha"
Set TypingSpeed 15ms

Type "# 1. Replay the bundled asset — zero LLM calls on the happy path"
Enter
Sleep 500ms
Type "npx flowcast replay examples/login-and-export.flow.json"
Enter
Sleep 8s

Type "# 2. Break the click step's selector (simulates a redesigned Login button)"
Enter
Sleep 500ms
Type "node examples/demo_break_selector.mjs"
Enter
Sleep 1s
Type "# Replay now: s4 only has a bogus css clue, so it probes and then misses"
Enter
Sleep 500ms
Type "npx flowcast replay examples/login-and-export.flow.json"
Enter
Sleep 22s
Type "# ^ selector miss for step s4: 'Run with --heal to re-locate'"
Enter
Sleep 1s

Type "# 3. Self-heal against the live DOM — recording uses a local stub responder"
Enter
Sleep 500ms
Type "node examples/demo_llm_stub.mjs & STUB_PID=$!"
Enter
Sleep 1s
Type "export FLOWCAST_LLM_BASE_URL=http://127.0.0.1:8787/v1"
Enter
Type "export FLOWCAST_LLM_API_KEY=demo-stub"
Enter
Sleep 500ms
Type "# Same --heal path calls your provider when you set your own key/base URL"
Enter
Sleep 500ms
Type "npx flowcast replay examples/login-and-export.flow.json --heal"
Enter
Sleep 22s
Type "# ^ healed s4 via the live-DOM candidate; repair written back to the asset"
Enter
Sleep 1s

Type "# 4. Stop the local stub responder"
Enter
Sleep 500ms
Type "kill $STUB_PID"
Enter
Sleep 1s
