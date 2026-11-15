/** The variables of the `coder` program on the factory machine. */
export type CoderEnv = { PATH: string; CODER_URL: string; CODER_SESSION_TOKEN: string };

export const VARIABLE_OF_CODER_API_TOKEN = "CODER_API_TOKEN";

/** The variables of an agent process: each variable of the factory process except the API token of Coder. */
export function envWithoutCoderCredential(processEnv: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(processEnv)) {
    if (value !== undefined && name !== VARIABLE_OF_CODER_API_TOKEN) env[name] = value;
  }
  return env;
}

/**
 * Makes the variables of the `coder` program from the address of the Coder
 * deployment and the variables of the factory process. Throws with the name
 * and the meaning of each variable that is absent or empty.
 */
export function coderEnvOf(coderUrl: string, processEnv: Readonly<Record<string, string | undefined>>): CoderEnv {
  const meaningOf = {
    PATH: "a list of directories that holds the directory of the 'coder' program",
    [VARIABLE_OF_CODER_API_TOKEN]: "an API token of the Coder user who owns the devboxes, which 'coder tokens create' makes",
  };
  const missing = Object.entries(meaningOf).filter(([name]) => !processEnv[name]);
  if (missing.length > 0) {
    throw new Error(
      `the workspace type 'devbox' needs ${missing.map(([name, meaning]) => `the variable ${name}, ${meaning}`).join(", and ")}. ` +
        "Set each variable in the environment of the factory process, then start the factory process again.",
    );
  }
  return {
    PATH: processEnv.PATH as string,
    CODER_URL: coderUrl,
    CODER_SESSION_TOKEN: processEnv[VARIABLE_OF_CODER_API_TOKEN] as string,
  };
}
