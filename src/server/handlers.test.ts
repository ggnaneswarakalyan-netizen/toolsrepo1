import test from "node:test";
import assert from "node:assert/strict";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getConfiguredModel } from "./agent";
import {
  MAX_SESSIONS,
  clearAllSessions,
  getChatInfoResponse,
  getHealthResponse,
  getNotFoundResponse,
  getRootResponse,
  getSessionHistory,
  getToolsResponse,
  processChatRequest,
  processResetSessionRequest,
  processToolTestRequest,
  sanitizeOpenAIError,
  saveSessionHistory,
} from "./handlers";
import rootHandler from "../../api/index";
import healthHandler from "../../api/health";
import toolsHandler from "../../api/tools/index";
import toolsTestHandler from "../../api/tools/test";
import chatHandler from "../../api/chat";
import queryHandler from "../../api/query";
import resetSessionHandler from "../../api/sessions/reset";
import notFoundHandler from "../../api/not-found";

function createMockVercelRes() {
  let statusCode = 200;
  let body: unknown = undefined;
  const headers = new Map<string, string>();

  const res = {
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as VercelResponse;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body as Record<string, unknown>,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
  };
}

test("getConfiguredModel validates OPENAI_MODEL safely", () => {
  const original = process.env.OPENAI_MODEL;
  try {
    delete process.env.OPENAI_MODEL;
    assert.equal(getConfiguredModel(), "gpt-5-mini");

    process.env.OPENAI_MODEL = "sk-should-not-be-used";
    assert.equal(getConfiguredModel(), "gpt-5-mini");

    process.env.OPENAI_MODEL = "gpt-5";
    assert.equal(getConfiguredModel(), "gpt-5");
  } finally {
    if (original === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = original;
  }
});

test("sanitizeOpenAIError redacts secrets and maps error codes", () => {
  const missing = sanitizeOpenAIError(new Error("MISSING_OPENAI_API_KEY"));
  assert.equal(missing.status, 503);
  assert.equal(missing.code, "MISSING_OPENAI_API_KEY");

  const authErr = sanitizeOpenAIError({ status: 401, message: "Unauthorized" });
  assert.equal(authErr.status, 401);
  assert.equal(authErr.code, "INVALID_OPENAI_API_KEY");

  const rateErr = sanitizeOpenAIError({ status: 429, message: "Rate limit" });
  assert.equal(rateErr.status, 429);
  assert.equal(rateErr.code, "OPENAI_RATE_LIMIT");

  const leakedErr = sanitizeOpenAIError({
    status: 500,
    message: "Failed with key sk-proj-abc123XYZ_999",
  });
  assert.equal(leakedErr.message.includes("sk-proj-abc123XYZ_999"), false);
  assert.equal(leakedErr.message.includes("[REDACTED_KEY]"), true);
});

test("sessionStore caps entries at MAX_SESSIONS and resets cleanly", () => {
  clearAllSessions();
  for (let i = 0; i < MAX_SESSIONS + 5; i++) {
    saveSessionHistory(`sess-${i}`, [{ role: "user", content: `msg-${i}` }]);
  }
  assert.equal(getSessionHistory("sess-0").length, 0);
  assert.equal(getSessionHistory(`sess-${MAX_SESSIONS + 4}`).length, 1);

  const resetRes = processResetSessionRequest({ session_id: `sess-${MAX_SESSIONS + 4}` });
  assert.equal(resetRes.status, 200);
  assert.equal(getSessionHistory(`sess-${MAX_SESSIONS + 4}`).length, 0);
});

test("processChatRequest validates input and updates session history", async () => {
  clearAllSessions();
  const invalid = await processChatRequest({});
  assert.equal(invalid.status, 400);

  const valid = await processChatRequest(
    { message: "What is CRISPR?", session_id: "bio-1" },
    {
      runToolLoopFn: async (input) => ({
        answer: "CRISPR is a gene-editing technology.",
        model: "gpt-5-mini",
        toolCallsUsed: 1,
        toolTraces: [
          {
            id: "tc_1",
            tool: "wikipedia",
            arguments: { query: "CRISPR" },
            status: "success",
            durationMs: 12,
            outputPreview: "CRISPR...",
            output: "CRISPR full summary",
          },
        ],
        internalHistory: [{ role: "assistant", content: "CRISPR is a gene-editing technology." }],
        updatedChatHistory: [
          ...input.chatHistory,
          { role: "user", content: input.userMessage },
          { role: "assistant", content: "CRISPR is a gene-editing technology." },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
      }),
    }
  );

  assert.equal(valid.status, 200);
  const body = valid.body as Record<string, unknown>;
  assert.equal(body.answer, "CRISPR is a gene-editing technology.");
  assert.equal(body.tool_calls_used, 1);
  assert.equal(getSessionHistory("bio-1").length, 2);
});

test("processToolTestRequest validates tool enum and executes tool", async () => {
  const bad = await processToolTestRequest({ tool: "invalid_tool", query: "test" });
  assert.equal(bad.status, 400);

  const ok = await processToolTestRequest(
    { tool: "arxiv", query: "attention is all you need" },
    {
      invokeToolFn: async (id, tool, args) => ({
        id,
        tool,
        arguments: typeof args === "string" ? {} : args,
        status: "success",
        durationMs: 5,
        outputPreview: "Transformer paper",
        output: "Transformer paper",
      }),
    }
  );
  assert.equal(ok.status, 200);
  assert.equal((ok.body as Record<string, unknown>).tool, "arxiv");
});

test("route metadata helpers return expected shapes", () => {
  assert.equal(getRootResponse().status, 200);
  assert.equal(getHealthResponse().status, 200);
  assert.equal(getToolsResponse().status, 200);
  assert.equal(getChatInfoResponse().status, 200);
  assert.equal(getNotFoundResponse().status, 404);
});

test("Vercel serverless handlers enforce HTTP methods and return JSON", async () => {
  {
    const mock = createMockVercelRes();
    rootHandler({ method: "POST" } as VercelRequest, mock.res);
    assert.equal(mock.getStatus(), 405);
    assert.equal(mock.getHeader("allow"), "GET");
  }
  {
    const mock = createMockVercelRes();
    rootHandler({ method: "GET" } as VercelRequest, mock.res);
    assert.equal(mock.getStatus(), 200);
    assert.equal(mock.getBody().runtime, "vercel-serverless");
  }
  {
    const mock = createMockVercelRes();
    healthHandler({ method: "GET" } as VercelRequest, mock.res);
    assert.equal(mock.getStatus(), 200);
    assert.equal(mock.getBody().status, "ok");
  }
  {
    const mock = createMockVercelRes();
    toolsHandler({ method: "GET" } as VercelRequest, mock.res);
    assert.equal(mock.getStatus(), 200);
    assert.equal(Array.isArray(mock.getBody().tools), true);
  }
  {
    const mock = createMockVercelRes();
    await toolsTestHandler({ method: "GET" } as VercelRequest, mock.res);
    assert.equal(mock.getStatus(), 405);
  }
  {
    const mock = createMockVercelRes();
    await chatHandler({ method: "GET" } as VercelRequest, mock.res);
    assert.equal(mock.getStatus(), 200);
    assert.equal(mock.getBody().endpoint, "/api/chat");
  }
  {
    const mock = createMockVercelRes();
    await chatHandler(
      { method: "POST", body: JSON.stringify({}) } as VercelRequest,
      mock.res
    );
    assert.equal(mock.getStatus(), 400);
  }
  {
    const mock = createMockVercelRes();
    await queryHandler({ method: "GET" } as VercelRequest, mock.res);
    assert.equal(mock.getStatus(), 405);
  }
  {
    const mock = createMockVercelRes();
    resetSessionHandler(
      { method: "POST", body: { session_id: "test-123" } } as VercelRequest,
      mock.res
    );
    assert.equal(mock.getStatus(), 200);
    assert.equal(mock.getBody().reset, true);
  }
  {
    const mock = createMockVercelRes();
    notFoundHandler({ method: "GET" } as VercelRequest, mock.res);
    assert.equal(mock.getStatus(), 404);
  }
});
