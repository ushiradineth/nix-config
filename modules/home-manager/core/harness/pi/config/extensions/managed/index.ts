import { readFileSync, readdirSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import type * as Obsidian from "../../../../../shared/tools/obsidian.ts"
import {
  canonicalPath,
  decision,
  pathDecision,
  toolDecision,
  type Effect,
  type Harness,
} from "./policy.ts"
import { piOutput, run } from "./process.ts"
import { opus, registerReviewer } from "./reviewer.ts"
import { auto, autoModel, classifyTask, type ModelPolicy } from "./router.ts"
import { attachActivity } from "./activity.ts"
import { registerSwarm, type WorkerScope } from "./swarm.ts"
import { runCheck, validateCheck } from "./swarm-check.ts"
import { inspectGit, stageForCheck } from "./swarm-worktree.ts"

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} })
const leafRoles = ["general", "explore", "reviewer"]
const primaryRoles = ["jiyu", "sudo-jiyu", "assistant"]
const fileTools = ["read", "edit", "write", "grep", "find", "ls"]
const readTools = ["read", "grep", "find", "ls", "skill"]
const planningTools = new Set([...readTools, "question"])

export default async function (pi: ExtensionAPI) {
  const shared = process.env.PI_MANAGED_SHARED
  const binary = process.env.PI_MANAGED_BINARY
  if (!shared || !binary) throw new Error("Start Pi with the Home Manager pi wrapper")
  const obsidian: typeof Obsidian = await import(join(shared, "tools/obsidian.ts"))
  const paths: typeof import("@earendil-works/pi-coding-agent/path-utils") = await import(
    join(
      dirname(binary),
      "../lib/node_modules/@earendil-works/pi-coding-agent/dist/core/tools/path-utils.js"
    )
  )
  const harness: Harness = JSON.parse(readFileSync(join(shared, "policy.json"), "utf8"))
  const models: ModelPolicy = JSON.parse(readFileSync(join(shared, "models.json"), "utf8"))
  const leaf = process.env.PI_MANAGED_LEAF === "1"
  const workerScope = leaf ? process.env.PI_MANAGED_SWARM_SCOPE : undefined
  const scope: WorkerScope | undefined = workerScope ? JSON.parse(workerScope) : undefined
  const owned = scope && new Set(scope.files)
  if (!leaf) attachActivity(pi)
  let role = harness.default_agent
  let planning = false
  let permissionMode: "prompt" | "auto" = "prompt"
  let serviceExposure: "direct" | "hidden" | undefined
  const { review, verify } = registerReviewer(
    pi,
    () => role,
    process.env.PI_MANAGED_CLAUDE,
    readFileSync(join(shared, "prompts/reviewer.md"), "utf8")
  )
  const swarmActive = leaf
    ? () => false
    : registerSwarm(pi, join(shared, "commands/swarm.md"), {
        async selectCoordinator(ctx) {
          if (role !== "jiyu") await switchRole("jiyu", ctx)
        },
        async authorizeCheck(command, ctx) {
          await authorize(toolDecision(harness, role, "bash", { command }), command, ctx)
          await validateCheck(command, ctx.cwd, ctx.signal)
        },
        worker(worker, sessions, task, signal) {
          return piWorker(
            binary,
            worker.scope.files.length ? "general" : "explore",
            `${auto.provider}/${auto.id}`,
            task,
            worker.cwd,
            signal,
            {
              id: worker.id,
              directory: sessions,
              scope: worker.scope,
            }
          )
        },
        verify,
      })
  pi.registerVirtualModel(autoModel(models, () => role, opus, swarmActive))

  pi.registerFlag("agent", { type: "string", description: "Managed role" })

  async function authorize(effect: Effect, description: string, ctx: ExtensionContext) {
    if (effect === "deny") throw new Error(`Denied for ${role}: ${description}`)
    if (
      effect === "ask" &&
      (!ctx.hasUI ||
        (permissionMode === "prompt" &&
          !(await ctx.ui.confirm(`Permission for ${role}`, description))))
    )
      throw new Error(`Permission not granted: ${description}`)
  }

  function configureServices() {
    const exposure = role === "sudo-jiyu" ? "direct" : role === "assistant" ? "hidden" : undefined
    if (exposure === serviceExposure) return
    serviceExposure = exposure
    for (const [name, server] of Object.entries(harness.mcp.servers)) {
      if (!exposure) {
        pi.unregisterMcpServer(name)
        continue
      }
      const toolExposure: Record<string, "direct"> = {}
      for (const rule of harness.agents.assistant.permissions ?? []) {
        if (rule.effect === "allow" && rule.action.startsWith(`${name}_`))
          toolExposure[rule.action.slice(name.length + 1)] = "direct"
      }
      pi.registerMcpServer(name, {
        ...(server.type === "local"
          ? { command: server.command![0], args: server.command!.slice(1) }
          : {
              url: server.url!,
              headers: server.headers,
              oauth: server.oauth && {
                callbackUrl: server.oauth.redirect_uri,
                scope: server.oauth.scope,
              },
            }),
        timeout: server.timeout.execution / 1000,
        exposure,
        toolExposure,
      })
    }
  }

  function allowedThisTurn(name: string) {
    if (name === "swarm_git") return Boolean(scope) || swarmActive()
    if (name === "swarm_check") return Boolean(scope?.check && owned?.size)
    if (owned)
      return readTools.includes(name) || (owned.size > 0 && ["edit", "write"].includes(name))
    if (swarmActive()) return planningTools.has(name) || name === "swarm_run"
    return name !== "swarm_run" && (!planning || planningTools.has(name))
  }

  const swarmTools = new Set(["swarm_git", "swarm_check", "swarm_run"])

  function selectTools(ctx: ExtensionContext) {
    const tools = pi
      .getAllTools()
      .filter(
        (tool) =>
          allowedThisTurn(tool.name) &&
          (swarmTools.has(tool.name) ||
            toolDecision(harness, role, tool.name, { agent: "general" }, leaf) !== "deny")
      )
    pi.setActiveTools(tools.map((tool) => tool.name))
    ctx.ui.setStatus("managed-role", `agent: ${role}${leaf ? " (worker)" : ""}`)
  }

  function restore(ctx: ExtensionContext, startup = false) {
    const saved = ctx.sessionManager
      .getBranch()
      .filter((entry) => entry.type === "custom" && entry.customType === "managed-role")
      .at(-1)
    const requested = startup ? pi.getFlag("agent") : undefined
    const name = requested ?? (saved?.type === "custom" ? saved.data : harness.default_agent)
    if (typeof name !== "string" || ![...primaryRoles, ...leafRoles].includes(name)) {
      ctx.shutdown()
      throw new Error(`Unknown managed agent: ${String(name)}`)
    }
    role = name
    if (requested && requested !== (saved?.type === "custom" ? saved.data : undefined))
      pi.appendEntry("managed-role", role)
    configureServices()
    selectTools(ctx)
  }
  function showPermissionMode(ctx: ExtensionContext) {
    ctx.ui.setStatus(
      "managed-permissions",
      permissionMode === "auto" ? "permissions: auto" : undefined
    )
  }
  pi.on("session_start", (event, ctx) => {
    permissionMode = "prompt"
    showPermissionMode(ctx)
    restore(ctx, event.reason === "startup")
  })
  pi.on("session_tree", (_event, ctx) => restore(ctx))

  async function switchRole(name: string, ctx: ExtensionContext) {
    if (leaf || leafRoles.includes(role)) throw new Error("Workers cannot switch roles")
    if (!primaryRoles.includes(name)) throw new Error(`Choose ${primaryRoles.join(", ")}`)
    if (
      name === "sudo-jiyu" &&
      (!ctx.hasUI ||
        !(await ctx.ui.confirm(
          "Permission for role change",
          "Enable sudo-jiyu and allow every tool action for this session?"
        )))
    )
      throw new Error("Permission not granted: switch to sudo-jiyu")
    role = name
    pi.appendEntry("managed-role", role)
    configureServices()
    selectTools(ctx)
  }

  pi.registerCommand("agent", {
    description: "Select jiyu, assistant or sudo-jiyu",
    async handler(args, ctx) {
      const name = args.trim() || (await ctx.ui.select("Agent", primaryRoles))
      if (name) await switchRole(name, ctx)
    },
  })
  pi.registerCommand("permissions", {
    description: "Set this session's permission mode: prompt or auto",
    async handler(args, ctx) {
      if (!ctx.hasUI || leaf)
        throw new Error("Permission mode requires an interactive primary session")
      const mode = args.trim() || (await ctx.ui.select("Permissions", ["prompt", "auto"]))
      if (!mode) return
      if (mode !== "prompt" && mode !== "auto") throw new Error("Usage: /permissions prompt|auto")
      permissionMode = mode
      showPermissionMode(ctx)
    },
  })

  // Register the shared commands so their agent frontmatter also selects the correct Pi role.
  for (const file of readdirSync(join(shared, "commands")).filter((name) => name.endsWith(".md"))) {
    if (file === "swarm.md") continue
    const source = readFileSync(join(shared, "commands", file), "utf8")
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source)
    if (!match) throw new Error(`Invalid command frontmatter: ${file}`)
    const agent = /^agent:\s*(\S+)/m.exec(match[1])?.[1] ?? "jiyu"
    pi.registerCommand(file.slice(0, -3), {
      description: `Shared OpenCode command: ${file.slice(0, -3)}`,
      async handler(args, ctx) {
        if (role !== agent) await switchRole(agent, ctx)
        pi.sendUserMessage(match[2].replaceAll("$ARGUMENTS", args))
      },
    })
  }

  pi.on("before_agent_start", (event, ctx) => {
    planning =
      !leaf &&
      !swarmActive() &&
      (role === "jiyu" || role === "sudo-jiyu") &&
      ctx.model?.provider === auto.provider &&
      ctx.model.id === auto.id &&
      classifyTask(event.prompt).lane === "planning"
    selectTools(ctx)
    const agent = harness.agents[role]
    const prompt = agent.system
      ? readFileSync(
          join(shared, agent.system.replace(/^\{file:\.\//, "").replace(/\}$/, "")),
          "utf8"
        )
      : "Explore the assigned source read-only. Return source locations and evidence. Do not delegate."
    const turnInstructions = planning
      ? "Plan only: investigate read-only and stop before implementation. Start a completed proposal with the heading `## Plan` so Pi can send it to Opus for critique. If you need clarification, ask without that heading. Keep credentials and secret material out of the plan."
      : leaf
        ? "You are a leaf worker. Never delegate or switch roles."
        : ""
    return {
      systemPrompt: `${event.systemPrompt}\n\n# Active managed agent: ${role}\n${prompt}\n${turnInstructions}`,
    }
  })

  pi.on("message_end", async ({ message }, ctx) => {
    if (
      !planning ||
      message.role !== "assistant" ||
      message.stopReason !== "stop" ||
      !models.escalation.includes(`${message.provider}/${message.model}`)
    )
      return
    const plan = message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n")
      .trim()
    if (!/^## Plan[ \t]*\r?\n\s*\S/.test(plan)) return

    ctx.ui.setStatus("plan-review", "Opus is reviewing the plan")
    let critique: string
    try {
      critique = await review({ kind: "plan", task: plan, cwd: ctx.cwd, signal: ctx.signal })
    } catch (error) {
      critique = `Review unavailable: ${error instanceof Error ? error.message : String(error)}`
    } finally {
      ctx.ui.setStatus("plan-review", undefined)
    }
    return {
      message: {
        ...message,
        content: [
          ...message.content,
          { type: "text", text: `\n\n## Claude Code (Opus) plan review\n\n${critique}` },
        ],
      },
    }
  })
  pi.on("agent_settled", (_event, ctx) => {
    planning = false
    selectTools(ctx)
  })
  pi.on("tool_call", async (event, ctx) => {
    try {
      if (!allowedThisTurn(event.toolName))
        return {
          block: true,
          reason: planning
            ? "Planning is read-only. Start a separate turn to implement."
            : "Tool is not permitted in this turn",
        }
      if (swarmTools.has(event.toolName)) return
      const input = event.input as Record<string, unknown>
      await authorize(
        toolDecision(harness, role, event.toolName, input, leaf),
        `${event.toolName}: ${JSON.stringify(input)}`,
        ctx
      )
      if (fileTools.includes(event.toolName)) {
        const raw = typeof input.path === "string" ? input.path : ctx.cwd
        const path =
          event.toolName === "read"
            ? await paths.resolveReadPathAsync(raw, ctx.cwd)
            : paths.resolveToCwd(raw, ctx.cwd)
        if (
          owned &&
          ["edit", "write"].includes(event.toolName) &&
          !owned.has(relative(canonicalPath(ctx.cwd, ctx.cwd), canonicalPath(path, ctx.cwd)))
        )
          return { block: true, reason: "This file is outside your Swarm assignment" }
        await authorize(pathDecision(harness, role, path, ctx.cwd, shared), `Access ${path}`, ctx)
      }
    } catch (error) {
      return { block: true, reason: (error as Error).message }
    }
  })

  pi.on("user_bash", async (event, ctx) => {
    try {
      if (swarmActive() || owned) throw new Error("Shell input is disabled while Swarm is active")
      await authorize(
        toolDecision(harness, role, "bash", { command: event.command }, leaf),
        event.command,
        ctx
      )
    } catch (error) {
      return {
        result: {
          output: (error as Error).message,
          exitCode: 1,
          cancelled: false,
          truncated: false,
        },
      }
    }
  })

  pi.registerTool({
    name: "skill",
    label: "Skill",
    description:
      "Load a shared skill by name. Follow references with read; /skill:name also works.",
    parameters: Type.Object({ name: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$" }) }),
    async execute(_id, { name }) {
      return text(readFileSync(join(shared, "skills", name, "SKILL.md"), "utf8"))
    },
  })

  pi.registerTool({
    name: "swarm_git",
    label: "Swarm Git",
    description:
      "Inspect Git status, the diff from HEAD, or recent commits in your Swarm workspace. Read-only.",
    defaultActive: false,
    parameters: Type.Object({
      view: Type.Union([Type.Literal("status"), Type.Literal("diff"), Type.Literal("log")]),
    }),
    async execute(_id, { view }, signal, _update, ctx) {
      return text(await inspectGit(ctx.cwd, view, signal))
    },
  })

  let activeCheck: { cancel: AbortController; done: Promise<unknown> } | undefined
  let checks = 0
  pi.on("session_shutdown", async () => {
    const check = activeCheck
    if (!check) return
    check.cancel.abort()
    await Promise.allSettled([check.done])
  })
  pi.registerTool({
    name: "swarm_check",
    label: "Swarm Check",
    description:
      "Run only the user's approved check in this worker's worktree. Call after edits; no command arguments are accepted.",
    defaultActive: false,
    parameters: Type.Object({}, { additionalProperties: false }),
    async execute(_id, _input, signal, _update, ctx) {
      const script = scope?.check
      if (!scope || !script || !scope.files.length)
        throw new Error("No approved check for this Swarm worker")
      if (activeCheck || checks >= 3)
        throw new Error("Swarm permits up to three sequential checks per worker turn")
      checks++
      const cancel = new AbortController()
      const stop = signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal
      const done = stageForCheck(ctx.cwd, scope.files, stop).then(() =>
        runCheck(script, ctx.cwd, stop, "worker")
      )
      activeCheck = { cancel, done }
      try {
        const check = await done
        return text(`${check.passed ? "PASS" : "FAIL"}: ${check.evidence}`)
      } finally {
        activeCheck = undefined
      }
    },
  })

  async function piWorker(
    binary: string,
    agent: string,
    model: string,
    task: string,
    cwd: string,
    signal?: AbortSignal,
    session?: { id: string; directory: string; scope: WorkerScope }
  ) {
    const args = [
      "--mode",
      session ? "text" : "json",
      "--print",
      "--agent",
      agent,
      "--model",
      model,
      "--thinking",
      pi.getThinkingLevel(),
    ]
    if (session)
      args.push(
        "--session-id",
        session.id,
        "--session-dir",
        session.directory,
        "--no-approve",
        "--no-extensions",
        "--extension",
        fileURLToPath(import.meta.url)
      )
    else args.push("--no-session")
    if (agent !== "assistant") args.push("--no-mcp")
    args.push("--", task)
    const output = await run(
      binary,
      args,
      cwd,
      signal,
      {
        ...process.env,
        PI_MANAGED_LEAF: "1",
        PI_MANAGED_SWARM_SCOPE: session ? JSON.stringify(session.scope) : undefined,
      },
      session ? 12 * 60_000 : undefined
    )
    return session ? output.trim() : piOutput(output).slice(0, 60_000)
  }

  pi.registerTool({
    name: "question",
    label: "Question",
    description: "Ask for a missing preference, authority or prerequisite in the interactive UI.",
    parameters: Type.Object({ question: Type.String() }),
    async execute(_id, { question }, _signal, _update, ctx) {
      if (!ctx.hasUI)
        throw new Error("Questions need an interactive Pi session; report the prerequisite")
      const answer = await ctx.ui.input(question)
      if (answer === undefined) throw new Error("Question dismissed")
      return text(answer)
    },
  })

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Dispatch one bounded assignment to general, explore, reviewer or assistant. Reviewer assignments run read-only in Claude Code (Opus). Other workers run in Pi. Workers cannot delegate.",
    parameters: Type.Object({
      agent: Type.Union([
        Type.Literal("general"),
        Type.Literal("explore"),
        Type.Literal("reviewer"),
        Type.Literal("assistant"),
      ]),
      task: Type.String(),
      includeWorkingTree: Type.Optional(
        Type.Boolean({
          description:
            "For reviewer only: send current Git diffs and untracked paths when the user asks to review the working tree. Do not include changes containing secrets.",
        })
      ),
    }),
    async execute(_id, { agent, task, includeWorkingTree }, signal, _update, ctx) {
      if (agent === "reviewer") {
        const result = await review({
          kind: "workspace",
          task,
          cwd: ctx.cwd,
          signal,
          includeWorkingTree,
        })
        return text(`Claude Code (Opus) review:\n\n${result}`)
      }
      if (!ctx.model) throw new Error("Select a model first")
      return text(
        await piWorker(
          binary,
          agent,
          `${ctx.model.provider}/${ctx.model.id}`,
          `Bounded assignment from the primary agent:\n${task}`,
          ctx.cwd,
          signal
        )
      )
    },
  })

  function noteTool<P extends Record<string, unknown>>(
    name: string,
    tool: { description: string; execute: (args: P, context: Obsidian.Context) => Promise<string> },
    parameters: ReturnType<typeof Type.Object>
  ) {
    pi.registerTool({
      name,
      label: name,
      description: tool.description,
      parameters,
      async execute(_id, args, _signal, _update, ctx) {
        return text(
          await tool.execute(args as P, {
            async ask({ permission, patterns }) {
              await authorize(
                decision(harness, role, permission, patterns[0]),
                `${permission}: ${patterns[0]}`,
                ctx
              )
            },
          })
        )
      },
    })
  }
  noteTool(
    "obsidian_read",
    obsidian.read,
    Type.Object({
      path: Type.String(),
      offset: Type.Integer({ minimum: 0 }),
      limit: Type.Integer({ minimum: 1, maximum: 12000 }),
    })
  )
  noteTool(
    "obsidian_create",
    obsidian.create,
    Type.Object({ path: Type.String(), markdown: Type.String() })
  )
  noteTool(
    "obsidian_edit",
    obsidian.edit,
    Type.Object({
      path: Type.String(),
      expectedRevision: Type.String(),
      oldText: Type.String(),
      newText: Type.String(),
    })
  )
}
