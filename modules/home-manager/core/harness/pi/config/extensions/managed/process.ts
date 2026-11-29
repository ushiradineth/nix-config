import { spawn } from "node:child_process"

const tailLength = 3_500

function diagnostics(stdout: string, stderr: string) {
  if (!stdout || !stderr) return (stdout || stderr).slice(-tailLength)
  return `\nstdout:\n${stdout.slice(-tailLength)}\nstderr:\n${stderr.slice(-tailLength)}`
}

export class ProcessExitError extends Error {
  readonly #stdout: string
  readonly exitCode: number | null

  constructor(code: number | null, stdout: string, detail: string) {
    super(`Worker exited ${code}: ${detail}`)
    this.#stdout = stdout
    this.exitCode = code
  }

  get stdout() {
    return this.#stdout
  }
}

export async function run(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal | undefined,
  env = process.env,
  timeout = 300_000,
  input?: string,
  options: { exitGraceMs?: number; capture?: "tail" } = {}
) {
  signal?.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      detached: true,
    })
    let stdout = ""
    let stderr = ""
    let failure: Error | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let escalation: Promise<void> | undefined
    const signalGroup = (signal: NodeJS.Signals | 0) => {
      const id = child.pid
      if (!id) return false
      try {
        return process.kill(-id, signal)
      } catch {
        return false
      }
    }
    const stopGroup = () => {
      if (escalation) return
      if (signalGroup("SIGTERM"))
        escalation = new Promise<void>((resolve) => {
          killTimer = setTimeout(() => {
            signalGroup("SIGKILL")
            resolve()
          }, options.exitGraceMs ?? 1500)
        })
    }
    const stop = (error: Error) => {
      if (failure) return
      failure = error
      stopGroup()
    }
    const abort = () => stop(new Error("Worker aborted"))
    const timer = setTimeout(() => stop(new Error("Worker timed out")), timeout)
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) abort()
    const collect = (stream: "stdout" | "stderr", data: string) => {
      if (options.capture === "tail") {
        if (stream === "stdout") stdout = (stdout + data).slice(-tailLength)
        else stderr = (stderr + data).slice(-tailLength)
        return
      }
      if (failure) return
      if (stdout.length + stderr.length + data.length > 2_000_000) {
        stop(new Error("Worker output too large"))
        return
      }
      if (stream === "stdout") stdout += data
      else stderr += data
    }
    child.stdout?.setEncoding("utf8").on("data", (data: string) => collect("stdout", data))
    child.stderr?.setEncoding("utf8").on("data", (data: string) => collect("stderr", data))
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") stop(error)
    })
    child.stdin?.end(input)
    child.on("error", (error) => (failure = error))
    child.on("close", async (code) => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      if (signalGroup(0)) {
        stopGroup()
        await escalation
      }
      clearTimeout(killTimer)
      const tail = options.capture === "tail" ? diagnostics(stdout, stderr).trimStart() : undefined
      if (failure)
        reject(tail ? new Error(`${failure.message}\n${tail}`, { cause: failure }) : failure)
      else if (code !== 0)
        reject(new ProcessExitError(code, stdout, tail ?? (stderr || stdout).slice(-4000)))
      else resolve(tail ?? stdout)
    })
  })
}

export function piOutput(output: string) {
  let final = ""
  for (const line of output.split("\n").filter(Boolean)) {
    const event = JSON.parse(line)
    if (event.type !== "message_end" || event.message?.role !== "assistant") continue
    if (["error", "aborted"].includes(event.message.stopReason))
      throw new Error(event.message.errorMessage || `Worker ${event.message.stopReason}`)
    final =
      event.message.stopReason === "stop"
        ? event.message.content
            .filter((part: { type: string }) => part.type === "text")
            .map((part: { text: string }) => part.text)
            .join("\n")
        : ""
  }
  if (!final) throw new Error("Worker returned no final text")
  return final
}
