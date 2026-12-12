import crypto from "crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import {
  MAX_TOOL_CALLS_PER_QUERY,
  SYSTEM_PROMPT,
  getConfiguredModel,
  runToolLoop,
  type StoredChatMessage,
} from "./agent";
import {
  TOOL_DEFINITIONS,
  TOOL_METADATA,
  invokeTool,
} from "./tools";

export const MAX_SESSIONS = 100;

export interface ApiResponse {
  status: number;
  body: unknown;
}

// Note: In serverless deployments (Vercel), in-memory maps persist only within warm instances.
// Pass `chat_history` in the request body for guaranteed stateless multi-turn conversations.
const sessionStore = new Map<string, StoredChatMessage[]>();

export function getSessionHistory(sessionId: string): StoredChatMessage[] {
  return sessionStore.get(sessionId) ?? [];
}

export function saveSessionHistory(sessionId: string, history: StoredChatMessage[]): void {
  if (!sessionStore.has(sessionId) && sessionStore.size >= MAX_SESSIONS) {
    const oldestKey = sessionStore.keys().next().value;
    if (oldestKey) {
      sessionStore.delete(oldestKey);
    }
  }
  sessionStore.set(sessionId, history.slice(-40));
}

export function resetSessionHistory(sessionId: string): boolean {
  return sessionStore.delete(sessionId);
}

export function clearAllSessions(): void {
  sessionStore.clear();
}

export const storedMessageSchema: z.ZodType<StoredChatMessage> = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("user"),
    content: z.string().max(16000),
  }),
  z.object({
    role: z.literal("assistant"),
    content: z.string().max(32000).nullable(),
    tool_calls: z
      .array(
        z.object({
          id: z.string().max(200),
          type: z.literal("function"),
          function: z.object({
            name: z.string().max(100),
            arguments: z.string().max(8000),
          }),
        })
      )
      .optional(),
  }),
  z.object({
    role: z.literal("tool"),
    tool_call_id: z.string().max(200),
    name: z.string().max(100).optional(),
    content: z.string().max(32000),
  }),
]);

export const chatRequestSchema = z
  .object({
    message: z.string().trim().min(1).max(4000).optional(),
    query: z.string().trim().min(1).max(4000).optional(),
    user_message: z.string().trim().min(1).max(4000).optional(),
    prompt: z.string().trim().min(1).max(4000).optional(),
    session_id: z.string().trim().min(1).max(128).optional(),
    chat_history: z.array(storedMessageSchema).max(40).optional(),
    max_tool_calls: z.number().int().min(1).max(3).optional(),
  })
  .refine(
    (data) => Boolean(data.message || data.query || data.user_message || data.prompt),
    {
      message:
        "Provide 'message', 'query', 'user_message', or 'prompt' in the JSON request body.",
    }
  );

export const testToolSchema = z.object({
  tool: z.enum(["duckduckgo_search", "wikipedia", "arxiv", "pubmed"]),
  query: z.string().trim().min(1).max(500),
});

export const resetSessionSchema = z.object({
  session_id: z.string().trim().min(1).max(128),
});

export function sanitizeOpenAIError(err: unknown): {
  status: number;
  message: string;
  code: string;
} {
  if (err instanceof Error && err.message === "MISSING_OPENAI_API_KEY") {
    return {
      status: 503,
      code: "MISSING_OPENAI_API_KEY",
      message:
        "OPENAI_API_KEY is not configured in the server environment. Add it to your environment variables and retry.",
    };
  }

  const anyErr = err as { status?: number; code?: string; message?: string };
  const status = typeof anyErr?.status === "number" && anyErr.status >= 400 ? anyErr.status : 500;
  const code = typeof anyErr?.code === "string" ? anyErr.code : "OPENAI_REQUEST_FAILED";

  if (status === 401) {
    return {
      status: 401,
      code: "INVALID_OPENAI_API_KEY",
      message:
        "OpenAI rejected the configured OPENAI_API_KEY. Verify the key in your environment variables.",
    };
  }
  if (status === 429) {
    return {
      status: 429,
      code: "OPENAI_RATE_LIMIT",
      message: "OpenAI rate limit or quota exceeded. Please retry shortly or check your billing.",
    };
  }

  const rawMessage = typeof anyErr?.message === "string" ? anyErr.message : "Failed to process query.";
  const safeMessage = rawMessage.replace(/sk-[A-Za-z0-9_-]+/g, "[REDACTED_KEY]");

  return {
    status,
    code,
    message: safeMessage,
  };
}

export function getRootResponse(): ApiResponse {
  const model = getConfiguredModel();
  const configured = Boolean(process.env.OPENAI_API_KEY?.trim());
  return {
    status: 200,
    body: {
      service: "Research Tool Loop API",
      runtime: "vercel-serverless",
      model,
      openai_key_configured: configured,
      env_var: "OPENAI_API_KEY",
      endpoints: {
        chat: "POST /api/chat",
        query_alias: "POST /api/query",
        health: "GET /api/health",
        tools: "GET /api/tools",
        test_tool: "POST /api/tools/test",
        reset_session: "POST /api/sessions/reset",
      },
      example_request: {
        method: "POST",
        path: "/api/chat",
        body: {
          message: "Your question here",
          session_id: "optional-session-id",
        },
      },
    },
  };
}

export function getHealthResponse(): ApiResponse {
  const model = getConfiguredModel();
  const configured = Boolean(process.env.OPENAI_API_KEY?.trim());
  return {
    status: 200,
    body: {
      status: "ok",
      model,
      openai_key_configured: configured,
      env_var: "OPENAI_API_KEY",
      max_tool_calls: MAX_TOOL_CALLS_PER_QUERY,
      tools: TOOL_METADATA.map((t) => t.name),
    },
  };
}

export function getToolsResponse(): ApiResponse {
  return {
    status: 200,
    body: {
      system_prompt: SYSTEM_PROMPT,
      max_tool_calls: MAX_TOOL_CALLS_PER_QUERY,
      tools: TOOL_METADATA,
      openai_tool_schemas: TOOL_DEFINITIONS,
    },
  };
}

export function getChatInfoResponse(): ApiResponse {
  const model = getConfiguredModel();
  return {
    status: 200,
    body: {
      endpoint: "/api/chat",
      method: "POST",
      model,
      openai_key_configured: Boolean(process.env.OPENAI_API_KEY?.trim()),
      body_schema: {
        message: "string (or 'query' / 'user_message' / 'prompt')",
        session_id: "string (optional, persists multi-turn chat_history in warm instances)",
        chat_history: "array (optional, pass stateless history)",
        max_tool_calls: "integer 1..3 (optional, default 3)",
      },
    },
  };
}

export function getNotFoundResponse(): ApiResponse {
  return {
    status: 404,
    body: {
      error: "Route not found.",
      chat_endpoint: "POST /api/chat",
    },
  };
}

export async function processChatRequest(
  rawBody: unknown,
  deps: { runToolLoopFn?: typeof runToolLoop } = {}
): Promise<ApiResponse> {
  const parsed = chatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: "Invalid request payload.",
        details: parsed.error.flatten(),
      },
    };
  }

  const userMessage = (
    parsed.data.message ??
    parsed.data.query ??
    parsed.data.user_message ??
    parsed.data.prompt
  ) as string;

  const sessionId = parsed.data.session_id;
  const initialHistory = parsed.data.chat_history
    ? parsed.data.chat_history
    : sessionId
    ? getSessionHistory(sessionId)
    : [];

  try {
    const executeLoop = deps.runToolLoopFn ?? runToolLoop;
    const result = await executeLoop({
      userMessage,
      chatHistory: initialHistory,
      maxToolCalls: parsed.data.max_tool_calls,
    });

    if (sessionId) {
      saveSessionHistory(sessionId, result.updatedChatHistory);
    }

    return {
      status: 200,
      body: {
        response: result.answer,
        answer: result.answer,
        model: result.model,
        session_id: sessionId ?? null,
        tool_calls_used: result.toolCallsUsed,
        max_tool_calls: MAX_TOOL_CALLS_PER_QUERY,
        tool_traces: result.toolTraces,
        internal_history: result.internalHistory,
        chat_history: result.updatedChatHistory,
        usage: result.usage,
      },
    };
  } catch (err) {
    const safeErr = sanitizeOpenAIError(err);
    return {
      status: safeErr.status,
      body: {
        error: safeErr.message,
        code: safeErr.code,
        env_var: "OPENAI_API_KEY",
      },
    };
  }
}

export async function processToolTestRequest(
  rawBody: unknown,
  deps: { invokeToolFn?: typeof invokeTool } = {}
): Promise<ApiResponse> {
  const parsed = testToolSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: "Invalid request payload.",
        details: parsed.error.flatten(),
      },
    };
  }

  const executeTool = deps.invokeToolFn ?? invokeTool;
  const trace = await executeTool(
    `manual_${crypto.randomUUID().slice(0, 8)}`,
    parsed.data.tool,
    { query: parsed.data.query }
  );
  return { status: 200, body: trace };
}

export function processResetSessionRequest(rawBody: unknown): ApiResponse {
  const parsed = resetSessionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: "Invalid session_id." },
    };
  }
  resetSessionHistory(parsed.data.session_id);
  return {
    status: 200,
    body: { reset: true, session_id: parsed.data.session_id },
  };
}

export function parseVercelBody(req: VercelRequest): unknown {
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return req.body ?? {};
}

export function sendVercelJson(res: VercelResponse, result: ApiResponse): void {
  res.status(result.status).json(result.body);
}

export function sendMethodNotAllowed(res: VercelResponse, allowed: string[]): void {
  res.setHeader("Allow", allowed.join(", "));
  res.status(405).json({
    error: `Method not allowed. Use ${allowed.join(" or ")}.`,
  });
}
