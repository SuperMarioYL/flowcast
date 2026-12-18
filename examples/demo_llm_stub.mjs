#!/usr/bin/env node
/**
 * Deterministic LOCAL stub for the demo recording (no real LLM provider).
 *
 * Listens on 127.0.0.1:8787 and answers OpenAI-compatible
 * POST /v1/chat/completions requests from `flowcast replay --heal`. It parses
 * the heal prompt, picks the live-DOM candidate whose role is "button" and
 * whose name/text contains "Login", and replies with the expected
 * `{"index": <i>, "reason": "..."}` choice.
 *
 * Used only by docs/demo.tape; point FLOWCAST_LLM_BASE_URL at
 * http://127.0.0.1:8787/v1 while recording.
 */
import { createServer } from "node:http";

const HOST = "127.0.0.1";
const PORT = 8787;

function pickLoginButton(prompt) {
  const marker = "LIVE DOM CANDIDATES:";
  const start = prompt.indexOf(marker);
  if (start === -1) throw new Error("prompt has no LIVE DOM CANDIDATES section");
  const after = prompt.slice(start + marker.length);
  const end = after.search(/\n\s*\n\s*Respond with ONLY/);
  const jsonText = (end === -1 ? after : after.slice(0, end)).trim();
  const candidates = JSON.parse(jsonText);
  if (!Array.isArray(candidates)) {
    throw new Error("LIVE DOM CANDIDATES is not an array");
  }
  const match = candidates.find((c) => {
    if (c.role !== "button") return false;
    const label = `${c.name ?? ""} ${c.text ?? ""}`;
    return label.includes("Login");
  });
  if (!match) {
    throw new Error("no candidate button with Login name/text");
  }
  return match;
}

const server = createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    try {
      const request = JSON.parse(body);
      const prompt = request?.messages?.[1]?.content;
      if (typeof prompt !== "string") {
        throw new Error("messages[1].content is not a string");
      }
      const picked = pickLoginButton(prompt);
      console.log(
        `demo-llm-stub: picked index ${picked.index} (role=${picked.role}, text=${JSON.stringify(picked.text ?? picked.name)})`,
      );
      const content = JSON.stringify({
        index: picked.index,
        reason: "button candidate labeled Login matches the original target",
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "demo-stub-1",
          object: "chat.completion",
          choices: [
            { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
          ],
        }),
      );
    } catch (err) {
      console.error(`demo-llm-stub: request failed: ${err.message}`);
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
});

server.on("error", (err) => {
  console.error(`demo-llm-stub: ${err.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`demo-llm-stub: listening on http://${HOST}:${PORT}/v1`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
