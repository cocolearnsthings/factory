import { version } from "../../../../package.json";
import type { AgentSpec, McpHttpServer } from "../../../config/types.ts";
import { LaunchException } from "../../types.ts";

export interface ClientCall {
  method: string;
  params: Record<string, unknown>;
}

export interface ServerRequest {
  id: RequestId;
  method: string;
  params: unknown;
}

export type ServerRequestAnswer = { result: Record<string, unknown> } | { error: { code: number; message: string } };

export type RequestId = string | number;

export function initialize(): ClientCall {
  const deltasThatRepeatAPartOfACompletedItem = [
    "item/agentMessage/delta",
    "item/plan/delta",
    "item/reasoning/summaryTextDelta",
    "item/reasoning/summaryPartAdded",
    "item/reasoning/textDelta",
    "item/commandExecution/outputDelta",
    "item/fileChange/outputDelta",
  ];
  return {
    method: "initialize",
    params: {
      clientInfo: { name: "factory", title: "Factory", version },
      capabilities: { optOutNotificationMethods: deltasThatRepeatAPartOfACompletedItem },
    },
  };
}

export const INITIALIZED = { method: "initialized" } as const;

export function threadStart(cwd: string, agent: AgentSpec, instructions: string): ClientCall {
  return {
    method: "thread/start",
    params: {
      cwd,
      model: agent.model,
      developerInstructions: instructions,
      ...EACH_PERMISSION_APPROVED_AND_NO_SANDBOX,
      config: {
        ...toolServersInThreadConfigNotInArguments(agent.tools),
        model_auto_compact_token_limit: agent.autoCompactTokens,
        // Do NOT remove this entry. Without a trust level for the directory, `thread/start` with a sandbox that
        // can write `cwd` records the repository as trusted in `config.toml` of the Codex home of the user, and
        // nothing removes that record. `trusted` is the level that Codex then gives by itself.
        projects: { [cwd]: { trust_level: "trusted" } },
      },
    },
  };
}

export function turnStart(threadId: string, text: string): ClientCall {
  return { method: "turn/start", params: { threadId, input: [{ type: "text", text }] } };
}

export function turnInterrupt(threadId: string, turnId: string): ClientCall {
  return { method: "turn/interrupt", params: { threadId, turnId } };
}

export function answerTo(request: ServerRequest): ServerRequestAnswer {
  const [JSON_RPC_INVALID_PARAMS, JSON_RPC_METHOD_NOT_FOUND] = [-32602, -32601];
  const noAnswerToUserInput = { answers: {} };
  switch (request.method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { result: { decision: "accept" } };
    case "item/permissions/requestApproval": {
      const requested = (request.params as { permissions?: unknown } | null)?.permissions;
      if (typeof requested !== "object" || requested === null) {
        return { error: { code: JSON_RPC_INVALID_PARAMS, message: "the request has no 'permissions' object" } };
      }
      return { result: { permissions: requested } };
    }
    case "item/tool/requestUserInput":
      return { result: noAnswerToUserInput };
    case "mcpServer/elicitation/request":
      return { result: { action: "decline", content: null } };
    default:
      return { error: { code: JSON_RPC_METHOD_NOT_FOUND, message: `the factory does not serve the request '${request.method}'` } };
  }
}

const EACH_PERMISSION_APPROVED_AND_NO_SANDBOX = { approvalPolicy: "never", sandbox: "danger-full-access" } as const;

function toolServersInThreadConfigNotInArguments(tools: readonly McpHttpServer[]): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const { name, url, headers } of tools) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      throw new LaunchException(
        "failed",
        `the name '${name}' of a tool server of the agent is not valid for Codex; it must have only the characters [A-Za-z0-9_-]`,
      );
    }
    const key = `mcp_servers.${name}`;
    if (key in config) {
      throw new LaunchException(
        "failed",
        `the agent has two tool servers with the name '${name}'; each tool server of a session must have its own name`,
      );
    }
    config[key] = { url, http_headers: headers };
  }
  return config;
}
