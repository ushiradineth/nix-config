import { spawn } from "node:child_process"

export async function run(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal | undefined,
  env = process.env,
  timeout = 300_000,
  input?: string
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
    const stop = (error: Error) => {
      failure ??= error
      try {
        process.kill(-child.pid!, "SIGTERM")
      } catch {}
      killTimer ??= setTimeout(() => {
        try {
          process.kill(-child.pid!, "SIGKILL")
        } catch {}
      }, 1500)
    }
    const abort = () => stop(new Error("Worker aborted"))
    const timer = setTimeout(() => stop(new Error("Worker timed out")), timeout)
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) abort()
    const collect = (stream: "stdout" | "stderr", data: Buffer) => {
      if (stream === "stdout") stdout += data.toString()
      else stderr += data.toString()
      if (stdout.length + stderr.length > 2_000_000) stop(new Error("Worker output too large"))
    }
    child.stdout?.on("data", (data: Buffer) => collect("stdout", data))
    child.stderr?.on("data", (data: Buffer) => collect("stderr", data))
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") stop(error)
    })
    child.stdin?.end(input)
    child.on("error", (error) => (failure = error))
    child.on("close", (code) => {
      clearTimeout(timer)
      clearTimeout(killTimer)
      signal?.removeEventListener("abort", abort)
      if (failure) reject(failure)
      else if (code !== 0)
        reject(new Error(`Worker exited ${code}: ${(stderr || stdout).slice(-4000)}`))
      else resolve(stdout)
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
    const text = event.message.content
      .filter((part: { type: string }) => part.type === "text")
      .map((part: { text: string }) => part.text)
      .join("\n")
    if (text) final = text
  }
  if (!final) throw new Error("Worker returned no final text")
  return final
}
