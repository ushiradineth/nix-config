import { ProcessExitError, run } from "./process.ts"
import { worktreeEnv } from "./swarm-worktree.ts"

const checkTimeout = 10 * 60_000
const shellEnv = () => ({ ...worktreeEnv(), BASH_ENV: undefined, ENV: undefined })

export function checkScript(input: string) {
  const trimmed = input.trim()
  const single = /^'([^']*)'$/.exec(trimmed)
  const double = /^"((?:[^"\\]|\\[\s\S])*)"$/.exec(trimmed)
  const script = (
    single?.[1] ??
    double?.[1]?.replace(/\\(["\\$`\n])/g, (_, char) => (char === "\n" ? "" : char)) ??
    trimmed
  ).trim()
  if (!script) throw new Error("A Swarm check needs a non-empty command")
  // A wrapped Nix command can be pasted with a visual line break before its executable.
  return script.replace(
    /^(nix[ \t]+(?:develop|shell)(?:[ \t]+(?!(?:-c|--command)[ \t\r\n])[\w./:=+@-]+)*[ \t]+(?:-c|--command))[ \t]*\r?\n[ \t]*(?=\S)/,
    "$1 "
  )
}

export async function validateCheck(script: string, cwd: string, signal?: AbortSignal) {
  try {
    await run("bash", ["-n", "-c", script], cwd, signal, shellEnv(), 10_000)
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(
      `Invalid Swarm check syntax: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

export async function runCheck(
  script: string,
  cwd: string,
  signal?: AbortSignal,
  phase: "integration" | "worker" = "integration"
) {
  try {
    const output = await run(
      "bash",
      ["-c", script],
      cwd,
      signal,
      shellEnv(),
      checkTimeout,
      undefined,
      { includeStderr: true, ...(phase === "worker" ? { exitGraceMs: 500 } : {}) }
    )
    return { passed: true, evidence: `${script} exited 0\n${output.slice(-4000)}` }
  } catch (error) {
    signal?.throwIfAborted()
    if (
      phase === "integration" &&
      error instanceof ProcessExitError &&
      (error.exitCode === 126 || error.exitCode === 127)
    )
      throw new Error(
        `The approved check could not launch a command (exit ${error.exitCode}). Check its executable, quoting, and environment.\n${error.message}`
      )
    return {
      passed: false,
      evidence: `${script}: ${error instanceof Error ? error.message.slice(-4000) : String(error)}`,
    }
  }
}
