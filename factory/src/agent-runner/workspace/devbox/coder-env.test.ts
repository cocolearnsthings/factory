import { expect, test } from "bun:test";
import { coderEnvOf, envWithoutCoderCredential } from "./coder-env.ts";

const CODER_URL = "https://coder.example.invalid";

const PROCESS_ENV = {
  PATH: "/usr/local/bin:/usr/bin",
  HOME: "/home/demo",
  CODER_API_TOKEN: "MARKER-not-a-secret-coder",
};

test("the `coder` program gets PATH, the address of the Coder deployment as CODER_URL, the API token as CODER_SESSION_TOKEN, and no other variable", () => {
  expect(coderEnvOf(CODER_URL, PROCESS_ENV)).toEqual({
    PATH: "/usr/local/bin:/usr/bin",
    CODER_URL: "https://coder.example.invalid",
    CODER_SESSION_TOKEN: "MARKER-not-a-secret-coder",
  });
});

test("a CODER_URL of the factory process does not replace the address of the Coder deployment", () => {
  expect(coderEnvOf(CODER_URL, { ...PROCESS_ENV, CODER_URL: "https://other.example.invalid" }).CODER_URL).toBe(CODER_URL);
});

test("with no CODER_API_TOKEN, the error names the variable and says how to make the token", () => {
  const { CODER_API_TOKEN: _absent, ...env } = PROCESS_ENV;

  const message = _messageOf(() => coderEnvOf(CODER_URL, env));

  expect(message).toStartWith("the workspace type 'devbox' needs the variable CODER_API_TOKEN, an API token ");
  expect(message).toContain("'coder tokens create'");
  expect(message).toContain("in the environment of the factory process");
  expect(message).not.toContain("PATH");
});

test("a CODER_SESSION_TOKEN of the factory process does not stand in for CODER_API_TOKEN", () => {
  const { CODER_API_TOKEN: _absent, ...env } = PROCESS_ENV;

  const message = _messageOf(() => coderEnvOf(CODER_URL, { ...env, CODER_SESSION_TOKEN: "session-of-a-login" }));

  expect(message).toContain("the variable CODER_API_TOKEN");
  expect(message).not.toContain("session-of-a-login");
});

test("with an empty PATH and no CODER_API_TOKEN, the error names the two variables", () => {
  const message = _messageOf(() => coderEnvOf(CODER_URL, { PATH: "", CODER_API_TOKEN: undefined }));

  expect(message).toContain("the variable PATH, a list of directories that holds the directory of the 'coder' program, and the variable CODER_API_TOKEN, ");
});

test("with no PATH, the error names PATH and the `coder` program", () => {
  const { PATH: _absent, ...env } = PROCESS_ENV;

  const message = _messageOf(() => coderEnvOf(CODER_URL, env));

  expect(message).toContain("the variable PATH, a list of directories that holds the directory of the 'coder' program");
  expect(message).not.toContain("MARKER-not-a-secret");
});

test("an agent process gets each variable of the factory process that has a value, except CODER_API_TOKEN", () => {
  const env = envWithoutCoderCredential({ ...PROCESS_ENV, ABSENT: undefined });

  expect(env).toEqual({ PATH: "/usr/local/bin:/usr/bin", HOME: "/home/demo" });
  expect(JSON.stringify(env)).not.toContain("MARKER-not-a-secret");
});

test("envWithoutCoderCredential does not change the variables of the factory process", () => {
  const processEnv = { ...PROCESS_ENV };

  envWithoutCoderCredential(processEnv);

  expect(processEnv).toEqual(PROCESS_ENV);
});

function _messageOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the call did not throw");
}
