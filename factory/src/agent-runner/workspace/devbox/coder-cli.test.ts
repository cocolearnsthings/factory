import { describe, expect, test } from "bun:test";
import { LaunchException } from "../../types.ts";
import {
  createArgs,
  deleteArgs,
  listArgs,
  parseDevboxList,
  sshArgs,
  startArgs,
  stopArgs,
  waitReadyArgs,
} from "./coder-cli.ts";

describe("the argument lists of coder", () => {
  test("create names the template and the preset, takes the default of each parameter, and asks nothing", () => {
    expect(createArgs("factory-ab12cd-0", "devbox", "large")).toEqual([
      "create",
      "--template=devbox",
      "--preset=large",
      "--use-parameter-defaults",
      "--yes",
      "factory-ab12cd-0",
    ]);
  });

  test("a template or a preset that starts with a hyphen stays the value of its option", () => {
    expect(createArgs("factory-ab12cd-0", "--yes", "-O other")).toEqual([
      "create",
      "--template=--yes",
      "--preset=-O other",
      "--use-parameter-defaults",
      "--yes",
      "factory-ab12cd-0",
    ]);
  });

  test("start, stop, and delete name the devbox and ask nothing", () => {
    expect(startArgs("factory-ab12cd-0")).toEqual(["start", "--yes", "factory-ab12cd-0"]);
    expect(stopArgs("factory-ab12cd-0")).toEqual(["stop", "--yes", "factory-ab12cd-0"]);
    expect(deleteArgs("factory-ab12cd-0")).toEqual(["delete", "--yes", "factory-ab12cd-0"]);
  });

  test("list asks for JSON", () => {
    expect(listArgs()).toEqual(["list", "--output", "json"]);
  });

  test("the wait for a ready devbox waits for the start script and does not start a stopped devbox", () => {
    expect(waitReadyArgs("factory-ab12cd-0")).toEqual(["ssh", "--wait=yes", "--disable-autostart", "factory-ab12cd-0", "--", "true"]);
  });

  test("a script goes to the devbox as one argument, with no wait and no start of a stopped devbox", () => {
    expect(sshArgs("factory-ab12cd-0", "bash -c 'echo a b'", [])).toEqual([
      "ssh",
      "--wait=no",
      "--disable-autostart",
      "factory-ab12cd-0",
      "--",
      "bash -c 'echo a b'",
    ]);
  });

  test("each loopback port of this machine is one remote forward with the same port on the devbox", () => {
    expect(sshArgs("factory-ab12cd-0", "claude", [41001, 41002])).toEqual([
      "ssh",
      "--wait=no",
      "--disable-autostart",
      "--remote-forward=41001:127.0.0.1:41001",
      "--remote-forward=41002:127.0.0.1:41002",
      "factory-ab12cd-0",
      "--",
      "claude",
    ]);
  });
});

describe("parseDevboxList", () => {
  test("the parse gives the name and the status of the last build of each devbox", () => {
    expect(parseDevboxList(LIST_ANSWER_FROM_CODER_SOURCE)).toEqual([
      { name: "factory-ab12cd-0", status: "running" },
      { name: "factory-ab12cd-1", status: "stopped" },
      { name: "my-own-devbox", status: "failed" },
    ]);
  });

  test("the parse gives no devbox for an empty list", () => {
    expect(parseDevboxList("[]\n")).toEqual([]);
  });

  test("the parse fails for a text that is not JSON, and the error names the command", () => {
    const error = _failure(() => parseDevboxList("Encountered an error running \"coder list\"\n"));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain("'coder list --output json'");
    expect(error.message).toContain("JSON");
  });

  test("the parse fails for a devbox with no status, and the error names the field", () => {
    const error = _failure(() => parseDevboxList(JSON.stringify([{ name: "factory-ab12cd-0", latest_build: {} }])));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain("0.latest_build.status");
  });

  test("the parse fails for JSON that is not a list", () => {
    const error = _failure(() => parseDevboxList(JSON.stringify({ workspaces: [], count: 0 })));

    expect(error.reason).toBe("failed");
    expect(error.message).toContain("expected array");
  });
});

const LIST_ANSWER_FROM_CODER_SOURCE = `${JSON.stringify(
  [_workspace("factory-ab12cd-0", "start", "running"), _workspace("factory-ab12cd-1", "stop", "stopped"), _workspace("my-own-devbox", "start", "failed")],
  null,
  2,
)}\n`;

function _workspace(name: string, transition: string, status: string): object {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    created_at: "2026-11-30T09:00:00Z",
    updated_at: "2026-11-30T09:20:00Z",
    owner_id: "00000000-0000-4000-8000-000000000002",
    owner_name: "someone",
    owner_avatar_url: "",
    organization_id: "00000000-0000-4000-8000-000000000003",
    organization_name: "an-organisation",
    template_id: "00000000-0000-4000-8000-000000000004",
    template_name: "devbox",
    template_display_name: "Devbox",
    template_icon: "",
    template_allow_user_cancel_workspace_jobs: false,
    template_active_version_id: "00000000-0000-4000-8000-000000000005",
    template_require_active_version: false,
    template_use_classic_parameter_flow: false,
    latest_build: {
      id: "00000000-0000-4000-8000-000000000006",
      created_at: "2026-11-30T09:00:00Z",
      updated_at: "2026-11-30T09:20:00Z",
      workspace_id: "00000000-0000-4000-8000-000000000001",
      workspace_name: name,
      workspace_owner_id: "00000000-0000-4000-8000-000000000002",
      workspace_owner_name: "someone",
      template_version_id: "00000000-0000-4000-8000-000000000005",
      template_version_name: "v1",
      build_number: 3,
      transition,
      initiator_id: "00000000-0000-4000-8000-000000000002",
      initiator_name: "someone",
      job: { id: "00000000-0000-4000-8000-000000000007", status: "succeeded" },
      reason: "initiator",
      resources: [],
      status,
      daily_cost: 0,
      template_version_preset_id: null,
    },
    latest_app_status: null,
    outdated: false,
    name,
    ttl_ms: 43200000,
    last_used_at: "2026-11-30T09:20:00Z",
    deleting_at: null,
    dormant_at: null,
    health: { healthy: true, failing_agents: [] },
    automatic_updates: "never",
    allow_renames: false,
    favorite: false,
    next_start_at: null,
    is_prebuild: false,
  };
}

function _failure(call: () => unknown): LaunchException {
  try {
    call();
  } catch (error) {
    if (error instanceof LaunchException) return error;
    throw error;
  }
  throw new Error("the call did not fail");
}
