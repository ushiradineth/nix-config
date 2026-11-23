import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { run } from "./process.ts"

export function attachActivity(pi: ExtensionAPI) {
  let lastHeartbeat = 0
  let outcome: "complete" | "error" | "interrupt" = "complete"
  async function attention(ctx: ExtensionContext, event: string) {
    if (!ctx.hasUI || !process.stdin.isTTY || !process.env.TMUX_PANE) return
    const data = JSON.stringify({ session_id: ctx.sessionManager.getSessionId(), cwd: ctx.cwd })
    try {
      await run(
        "ai-attention",
        ["pi", event, String(process.pid)],
        ctx.cwd,
        undefined,
        process.env,
        2000,
        data
      )
    } catch {
      // Attention is best effort; tmux or the notification service can disappear mid-turn.
    }
  }
  function heartbeat(ctx: ExtensionContext) {
    if (!ctx.hasUI || !process.stdin.isTTY || Date.now() - lastHeartbeat < 120_000) return
    const config = join(homedir(), ".wakatime.cfg")
    if (!existsSync(config)) return
    lastHeartbeat = Date.now()
    const child = spawn(
      "wakatime-cli",
      [
        "--config",
        config,
        "--entity",
        "Pi",
        "--entity-type",
        "app",
        "--project-folder",
        ctx.cwd,
        "--category",
        "ai coding",
        "--plugin",
        "pi-jiyu/1",
      ],
      { stdio: "ignore", signal: AbortSignal.timeout(10_000) }
    )
    child.on("error", () => {})
    child.unref()
  }
  pi.on("agent_start", (_event, ctx) => {
    outcome = "complete"
    heartbeat(ctx)
    return attention(ctx, "start")
  })
  pi.on("agent_end", (event) => {
    const last = event.messages.findLast((message) => message.role === "assistant")
    outcome =
      last?.stopReason === "aborted"
        ? "interrupt"
        : last?.stopReason === "error"
          ? "error"
          : "complete"
  })
  pi.on("agent_settled", (_event, ctx) => {
    heartbeat(ctx)
    return attention(ctx, outcome)
  })
  pi.on("ui_prompt_start", (event, ctx) =>
    attention(ctx, event.title?.startsWith("Permission for ") ? "permission" : "question")
  )
  pi.on("ui_prompt_end", (_event, ctx) => attention(ctx, ctx.isIdle() ? "interrupt" : "resolved"))
  pi.on("session_shutdown", (_event, ctx) => attention(ctx, "end"))
}
