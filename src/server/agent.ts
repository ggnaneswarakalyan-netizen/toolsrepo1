import OpenAI from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionAssistantMessageParam,
  ChatCompletionToolMessageParam,
} from "openai/resources/chat/completions";
import { TOOL_DEFINITIONS, invokeTool, type ToolExecutionTrace } from "./tools";

export const SYSTEM_PROMPT =
  "Use tools only when needed. Once the results sufficiently answer the question, respond. Do not repeatedly search for the same information.If a tool fails, use information already retrieved when sufficient.Make at most 3 tool calls per user question. If evidence remains incomplete, explain the limitation. Don't answer any question on your own use external tools if information is asked";

export const MAX_TOOL_CALLS_PER_QUERY = 3;
export const DEFAULT_OPENAI_MODEL = "gpt-5-mini";

export type StoredChatMessage =
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    }
  | {
      role: "tool";
      tool_call_id: string;
      name?: string;
      content: string;
    };

export interface ToolLoopInput {
  userMessage: string;
  chatHistory: StoredChatMessage[];
  maxToolCalls?: number;
}

export interface ToolLoopResult {
  answer: string;
  model: string;
  toolCallsUsed: number;
  toolTraces: ToolExecutionTrace[];
  internalHistory: StoredChatMessage[];
  updatedChatHistory: StoredChatMessage[];
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

function toOpenAIMessage(msg: StoredChatMessage): ChatCompletionMessageParam {
  if (msg.role === "user") {
    return { role: "user", content: msg.content };
  }
  if (msg.role === "tool") {
    const toolMsg: ChatCompletionToolMessageParam = {
      role: "tool",
      tool_call_id: msg.tool_call_id,
      content: msg.content,
    };
    return toolMsg;
  }
  const assistantMsg: ChatCompletionAssistantMessageParam = {
    role: "assistant",
    content: msg.content ?? "",
    ...(msg.tool_calls && msg.tool_calls.length > 0 ? { tool_calls: msg.tool_calls } : {}),
  };
  return assistantMsg;
}

export function getConfiguredModel(): string {
  const raw = process.env.OPENAI_MODEL?.trim();
  if (!raw || raw.startsWith("sk-") || raw.length > 64) {
    return DEFAULT_OPENAI_MODEL;
  }
  return raw;
}

export async function runToolLoop(input: ToolLoopInput): Promise<ToolLoopResult> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("MISSING_OPENAI_API_KEY");
  }

  const model = getConfiguredModel();
  const maxToolCalls = Math.min(
    Math.max(1, input.maxToolCalls ?? MAX_TOOL_CALLS_PER_QUERY),
    MAX_TOOL_CALLS_PER_QUERY
  );

  const client = new OpenAI({ apiKey });

  const internalHistory: StoredChatMessage[] = [];
  const toolTraces: ToolExecutionTrace[] = [];
  let toolCallsUsed = 0;

  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;

  // Hard iteration safety ceiling to prevent runaway loops
  const maxLoopSteps = maxToolCalls + 2;

  for (let step = 0; step < maxLoopSteps; step++) {
    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: SYSTEM_PROMPT },
      ...input.chatHistory.map(toOpenAIMessage),
      { role: "user", content: input.userMessage },
      ...internalHistory.map(toOpenAIMessage),
    ];

    const allowTools = toolCallsUsed < maxToolCalls;

    const completion = await client.chat.completions.create({
      model,
      messages,
      tools: TOOL_DEFINITIONS,
      tool_choice: allowTools ? "auto" : "none",
    });

    if (completion.usage) {
      promptTokens += completion.usage.prompt_tokens ?? 0;
      completionTokens += completion.usage.completion_tokens ?? 0;
      totalTokens += completion.usage.total_tokens ?? 0;
    }

    const choice = completion.choices[0];
    const message = choice?.message;

    if (!message) {
      throw new Error("OpenAI returned an empty completion response.");
    }

    const functionToolCalls = (message.tool_calls ?? []).filter(
      (tc): tc is Extract<typeof tc, { type: "function" }> => tc.type === "function"
    );

    const assistantEntry: StoredChatMessage = {
      role: "assistant",
      content: message.content ?? null,
      ...(functionToolCalls.length > 0
        ? {
            tool_calls: functionToolCalls.map((tc) => ({
              id: tc.id,
              type: "function" as const,
              function: {
                name: tc.function.name,
                arguments: tc.function.arguments,
              },
            })),
          }
        : {}),
    };

    internalHistory.push(assistantEntry);

    if (functionToolCalls.length === 0) {
      const answer = (message.content ?? "").trim() || "No response content generated.";
      const updatedChatHistory: StoredChatMessage[] = [
        ...input.chatHistory,
        { role: "user", content: input.userMessage },
        ...internalHistory,
      ];

      return {
        answer,
        model: completion.model || model,
        toolCallsUsed,
        toolTraces,
        internalHistory,
        updatedChatHistory,
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: totalTokens,
        },
      };
    }

    for (const tc of functionToolCalls) {
      if (toolCallsUsed >= maxToolCalls) {
        const skippedMsg =
          "Tool call skipped: maximum of 3 tool calls per user question reached.";
        toolTraces.push({
          id: tc.id,
          tool: tc.function.name,
          arguments: {},
          status: "skipped",
          durationMs: 0,
          outputPreview: skippedMsg,
          output: skippedMsg,
        });
        internalHistory.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.function.name,
          content: skippedMsg,
        });
        continue;
      }

      toolCallsUsed += 1;
      const trace = await invokeTool(tc.id, tc.function.name, tc.function.arguments);
      toolTraces.push(trace);
      internalHistory.push({
        role: "tool",
        tool_call_id: tc.id,
        name: tc.function.name,
        content: trace.output,
      });
    }
  }

  // Fallback final synthesis if loop ceiling reached
  const finalMessages: ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...input.chatHistory.map(toOpenAIMessage),
    { role: "user", content: input.userMessage },
    ...internalHistory.map(toOpenAIMessage),
  ];

  const finalCompletion = await client.chat.completions.create({
    model,
    messages: finalMessages,
    tools: TOOL_DEFINITIONS,
    tool_choice: "none",
  });

  if (finalCompletion.usage) {
    promptTokens += finalCompletion.usage.prompt_tokens ?? 0;
    completionTokens += finalCompletion.usage.completion_tokens ?? 0;
    totalTokens += finalCompletion.usage.total_tokens ?? 0;
  }

  const finalAnswer =
    finalCompletion.choices[0]?.message?.content?.trim() ||
    "Unable to synthesize a final response within the tool call limit.";

  internalHistory.push({
    role: "assistant",
    content: finalAnswer,
  });

  return {
    answer: finalAnswer,
    model: finalCompletion.model || model,
    toolCallsUsed,
    toolTraces,
    internalHistory,
    updatedChatHistory: [
      ...input.chatHistory,
      { role: "user", content: input.userMessage },
      ...internalHistory,
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens,
    },
  };
}
