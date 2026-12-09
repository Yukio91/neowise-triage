import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));

const MODEL_TIMEOUT_MS = 300;
const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);

function json(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function manualReview() {
  return { status: "manual_review", topic: null, draft: null };
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function runModel(text) {
  const controller = new AbortController();
  let timeoutId;

  try {
    // Ограничиваем ожидание модели 300 мс. AbortSignal отменяет запрос,
    // а Promise.race страхует от провайдера, который игнорирует signal.
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error("model_timeout"));
      }, MODEL_TIMEOUT_MS);
    });

    const raw = await Promise.race([
      classify(text, { signal: controller.signal }),
      timeout,
    ]);
    const parsed = JSON.parse(raw);

    if (!ALLOWED_TOPICS.has(parsed?.topic)) return manualReview();

    if (typeof parsed?.draft !== "string" || parsed.draft.trim() === "") {
      return manualReview();
    }

    return {
      status: "ready",
      topic: parsed.topic,
      draft: parsed.draft.trim(),
    };
  } catch {
    return manualReview();
  } finally {
    clearTimeout(timeoutId);
  }
}

async function handleTriage(request, response) {
  let payload;

  try {
    payload = await readJson(request);
  } catch {
    return json(response, 400, { status: "invalid_input" });
  }

  const text = payload?.text;
  if (typeof text !== "string" || text.trim() === "") {
    return json(response, 400, { status: "invalid_input" });
  }

  const result = await runModel(text);
  return json(response, 200, result);
}

export function createTriageServer() {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(html);
      return;
    }

    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }

    try {
      await handleTriage(request, response);
    } catch {
      if (!response.headersSent) {
        json(response, 500, { status: "server_error" });
      } else {
        response.destroy();
      }
    }
  });
}

const isMain =
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const port = Number(process.env.PORT || 3000);
  createTriageServer().listen(port, "127.0.0.1");
}
