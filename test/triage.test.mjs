import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createTriageServer } from "../server.mjs";

let server;
let baseUrl;

before(async () => {
  server = createTriageServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

async function requestTriage(body) {
  const response = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

  return { response, data: await response.json() };
}

test("страница отдаётся", async () => {
  const response = await fetch(baseUrl);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Входящие заявки/);
});

test("пустой и некорректный ввод отклоняется с 400", async (t) => {
  const cases = [
    ["отсутствует text", {}],
    ["пустой text", { text: "" }],
    ["text из пробелов", { text: "   \n\t " }],
    ["text не строка", { text: 42 }],
    ["битый JSON", "{"],
  ];

  for (const [name, body] of cases) {
    await t.test(name, async () => {
      const { response, data } = await requestTriage(body);
      assert.equal(response.status, 400);
      assert.deepEqual(data, { status: "invalid_input" });
    });
  }
});

test("корректный ответ модели возвращает ready", async (t) => {
  const cases = [
    ["доставка", "Когда будет доставка?", "delivery"],
    ["цены", "Какая стоимость услуги?", "pricing"],
    ["другое", "Подскажите, как поменять телефон?", "other"],
  ];

  for (const [name, text, expectedTopic] of cases) {
    await t.test(name, async () => {
      const { response, data } = await requestTriage({ text });
      assert.equal(response.status, 200);
      assert.equal(data.status, "ready");
      assert.equal(data.topic, expectedTopic);
      assert.equal(typeof data.draft, "string");
      assert.notEqual(data.draft.trim(), "");
    });
  }
});

test("сбой модели переводит заявку в manual_review", async (t) => {
  const markers = ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"];

  for (const marker of markers) {
    await t.test(marker, async () => {
      const startedAt = performance.now();
      const { response, data } = await requestTriage({
        text: `Тестовая заявка ${marker}`,
      });
      const elapsedMs = performance.now() - startedAt;

      assert.equal(response.status, 200);
      assert.deepEqual(data, {
        status: "manual_review",
        topic: null,
        draft: null,
      });

      if (marker === "[timeout]") {
        assert.ok(
          elapsedMs < 1000,
          `таймаут занял ${elapsedMs.toFixed(0)} мс вместо ограничения 300 мс`,
        );
      }
    });
  }
});
