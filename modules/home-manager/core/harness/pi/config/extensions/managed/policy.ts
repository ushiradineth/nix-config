import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, relative, resolve } from "node:path"

export type Effect = "allow" | "ask" | "deny"
export interface Rule {
  action: string
  resource: string
  effect: Effect
}
export interface Agent {
  mode?: string
  description?: string
  system?: string
  disabled?: boolean
  permissions?: Rule[]
}
export interface Harness {
  default_agent: string
  agents: Record<string, Agent>
  permissions: Rule[]
  mcp: {
    servers: Record<
      string,
      {
        type: string
        command?: string[]
        url?: string
        headers?: Record<string, string>
        oauth?: { redirect_uri: string; scope: string }
        timeout: { catalog: number; execution: number }
      }
    >
  }
}

function matches(pattern: string, value: string) {
  const regex = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
  return new RegExp(`^${regex}$`, "s").test(value)
}

export function decision(harness: Harness, role: string, action: string, resource = "*"): Effect {
  let effect: Effect = "ask"
  for (const rule of [...harness.permissions, ...(harness.agents[role]?.permissions ?? [])]) {
    if (matches(rule.action, action) && matches(rule.resource, resource)) effect = rule.effect
  }
  return effect
}

export function toolAction(name: string) {
  if (name.startsWith("mcp__")) return name.slice(5).replace("__", "_")
  return (
    {
      bash: "shell",
      powershell: "shell",
      write: "edit",
      find: "glob",
      ls: "list",
    }[name] ?? name
  )
}

// Split literal shell commands; expansions and interpreter wrappers need explicit approval.
export function shellRequests(command: string): { action: string; resource: string }[] {
  const commands: string[] = []
  let part = ""
  let quote = ""
  let escaped = false
  let complex = false
  for (const char of command) {
    if (escaped) {
      part += char
      escaped = false
      complex = true
    } else if (char === "\\" && quote !== "'") {
      escaped = true
    } else if ((char === "'" || char === '"') && (!quote || quote === char)) {
      quote = quote ? "" : char
      part += char
    } else if (!quote && /[;|&\n\r]/.test(char)) {
      commands.push(part)
      part = ""
    } else {
      if ((quote !== "'" && /[$`]/.test(char)) || (!quote && /[()<>{}]/.test(char))) complex = true
      part += char
    }
  }
  commands.push(part)
  const requests = commands
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => {
      const normalized = segment.replace(/[ \t]+/g, " ")
      const match = /^(\S+)([\s\S]*)$/.exec(normalized)!
      const executable = basename(match[1])
      if (
        /['"=]/.test(match[1]) ||
        /^(env|command|exec|eval|xargs|sh|bash|zsh|fish|python\d*|node|perl|ruby)$/.test(
          executable
        ) ||
        /^(git|gh|just) -/.test(normalized)
      )
        complex = true
      return { action: "shell", resource: `${executable}${match[2]}` }
    })
  if (complex || quote || escaped) requests.push({ action: "shell_syntax", resource: command })
  return requests
}

export function canonicalPath(path: string, cwd: string, home = homedir()): string {
  const expanded = path === "~" ? home : path.startsWith("~/") ? home + path.slice(1) : path
  const absolute = resolve(cwd, expanded)
  try {
    return realpathSync(absolute)
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
    const parent = dirname(absolute)
    if (parent === absolute) return absolute
    return resolve(canonicalPath(parent, cwd, home), basename(absolute))
  }
}

export function within(path: string, root: string) {
  const rel = relative(root, path)
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel))
}

export function pathDecision(
  harness: Harness,
  role: string,
  path: string,
  cwd: string,
  shared: string,
  home = homedir()
): Effect {
  const target = canonicalPath(path, cwd, home)
  if (within(target, canonicalPath(cwd, cwd, home))) return "allow"
  if (within(target, canonicalPath(shared, cwd, home))) return "allow"
  const expanded: Harness = {
    ...harness,
    permissions: harness.permissions.map((rule) => ({
      ...rule,
      resource: rule.resource.startsWith("~/") ? home + rule.resource.slice(1) : rule.resource,
    })),
  }
  return decision(expanded, role, "external_directory", `${target}/`)
}

export function toolRequests(name: string, input: Record<string, unknown>) {
  const action = toolAction(name)
  if (name === "bash") {
    const requests = shellRequests(String(input.command ?? ""))
    return requests.length ? requests : [{ action, resource: "*" }]
  }
  // OpenCode's shell patterns are POSIX commands, not PowerShell policy.
  if (name === "powershell") return [{ action: "powershell", resource: "*" }]
  const resource = name === "subagent" ? String(input.agent) : "*"
  return [{ action, resource }]
}

export function isReadOnly(role: string) {
  return role === "explore" || role === "reviewer"
}

export function toolDecision(
  harness: Harness,
  role: string,
  name: string,
  input: Record<string, unknown>,
  leaf = false
): Effect {
  if (
    (leaf || ["general", "explore", "reviewer"].includes(role)) &&
    toolAction(name) === "subagent"
  )
    return "deny"
  if (isReadOnly(role) && ["shell", "edit", "powershell"].includes(toolAction(name))) return "deny"
  const effects = toolRequests(name, input).map(({ action, resource }) =>
    decision(harness, role, action, resource)
  )
  return effects.includes("deny") ? "deny" : effects.includes("ask") ? "ask" : "allow"
}
