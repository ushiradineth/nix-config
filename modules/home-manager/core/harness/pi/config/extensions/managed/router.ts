import type { Model, UserMessage } from "@earendil-works/pi-ai"
import type { ExtensionVirtualModel } from "@earendil-works/pi-coding-agent"

export type ModelPolicy = Record<"coding" | "explore" | "escalation", readonly string[]>

type Task =
  | { lane: keyof ModelPolicy | "planning" }
  | { lane: "review"; includeWorkingTree: boolean }

export const auto = { provider: "jiyu", id: "auto" }

export function taskText(content: UserMessage["content"] | undefined) {
  return typeof content === "string"
    ? content
    : (content?.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n") ?? "")
}

export function classifyTask(prompt: string): Task {
  // Pi puts @file content and expanded skill instructions ahead of the user's request.
  const text = prompt.replace(/<(file|skill) [^>\n]*>.*?<\/\1>|```.*?(?:```|$)/gs, "\n")
  const clauses = text
    .trim()
    .split(/[.!?]\s+|\n+|,\s+(?=(?:please|(?:can|could|would) (?:you|we))\b)/i)
  for (const [index, clause] of clauses.entries()) {
    const task = clause
      .trim()
      .replace(
        /^(?:(?:please,?|(?:can|could|would) (?:you|we)|help (?:me|us)|how should (?:we|i))\s+)+/i,
        ""
      )

    if (
      /^(?:(?:review|audit|critique)(?:[.!?]?$|\s+(?:the|this|that|these|my|our|your|for)\b)|check (?:the|this) (?:diff|changes)\b|(?:do|perform|run) (?:an?|the) (?:code |security )?(?:review|audit)\b)/i.test(
        task
      ) ||
      /^(?:review|audit|critique)\s+`?[\w./-]*[./][\w-]+(?=[`\s.?!]|$)/i.test(task)
    )
      return {
        lane: "review",
        includeWorkingTree:
          // Reviewing supplied evidence does not authorize sending the working tree as well.
          text === prompt &&
          index === clauses.length - 1 &&
          /^(?:review|audit|critique|check) (?:(?:the|this) (?:working tree|(?:git )?diff)|(?:the|my|our|these) changes)(?: for regressions)?[.?!]?$/i.test(
            task
          ),
      }
    if (
      /^(?:plan|design|compare (?:approaches|options)|(?:make|propose|write) a plan)\b/i.test(task)
    )
      return { lane: "planning" }
    if (/^escalate\b/i.test(task)) return { lane: "escalation" }
    if (
      /^(?:locate|find (?:where|which)|list files|summarize|where (?:is|are|does|do|can (?:i|we))|which files?)\b/i.test(
        task
      )
    )
      return { lane: "explore" }
    if (/^(?:fix|debug|implement|add|build|write|update|refactor|remove|rename)\b/i.test(task))
      break
  }
  return { lane: "coding" }
}

export function canUseReviewer(role: string) {
  return role === "jiyu" || role === "sudo-jiyu" || role === "reviewer"
}

export function autoModel(
  models: ModelPolicy,
  getRole: () => string,
  reviewer: Pick<Model<string>, "provider" | "id">,
  coordinatingSwarm: () => boolean
): ExtensionVirtualModel {
  const generalModels = [...models.coding, ...models.escalation, ...models.explore]
  return {
    ...auto,
    name: "Auto (Jiyu)",
    input: ["text", "image"],
    thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"],
    route(request, ctx) {
      const role = getRole()
      const needsImage = request.messages.some(
        (message) =>
          Array.isArray(message.content) && message.content.some((part) => part.type === "image")
      )
      const compatible = (model: typeof request.model) =>
        generalModels.includes(`${model.provider}/${model.id}`) &&
        model.api !== "pi-virtual" &&
        (!needsImage || model.input.includes("image")) &&
        ctx.modelRegistry.hasConfiguredAuth(model)

      const previous = request.failed ?? request.previous
      if (request.reason !== "user" && previous && compatible(previous.model))
        return {
          model: previous.model,
          thinkingLevel: previous.thinkingLevel ?? request.thinkingLevel,
        }

      let lane: Task["lane"] = "coding"
      // Direct requests include Pi's own compaction and must not go to the review provider.
      if (request.reason !== "direct") {
        if (role === "explore") lane = "explore"
        else if (role === "reviewer") lane = "review"
        else if (canUseReviewer(role) && !coordinatingSwarm()) {
          const latest = request.messages.findLast((message) => message.role === "user")
          lane = classifyTask(taskText(latest?.content)).lane
        }
      }
      if (lane === "review") {
        const model = ctx.modelRegistry.find(reviewer.provider, reviewer.id)
        if (!model) throw new Error("The Claude Code Opus reviewer is not registered.")
        return { model, thinkingLevel: "off" }
      }

      const preferred = models[lane === "planning" ? "escalation" : lane]
      for (const ref of new Set([...preferred, ...generalModels])) {
        const separator = ref.indexOf("/")
        const model = ctx.modelRegistry.find(ref.slice(0, separator), ref.slice(separator + 1))
        if (model && compatible(model)) return { model, thinkingLevel: request.thinkingLevel }
      }
      throw new Error(
        "No compatible model for Auto. Check provider credentials with /login, or pick a physical model with /model."
      )
    },
  }
}
