import type { ExtensionVirtualModel } from "@earendil-works/pi-coding-agent"

const openai = "openai"
const anthropic = "anthropic"
const sol = "gpt-6.1-sol"
const luna = "gpt-6-luna"
const astra = ["gpt-6.2-astra", "gpt-6-astra"]
const opus = "claude-opus-5-5"

export function autoModel(getRole: () => string): ExtensionVirtualModel {
  return {
    provider: "jiyu",
    id: "auto",
    name: "Auto (Jiyu)",
    input: ["text", "image"],
    thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"],
    route(request, ctx) {
      const needsImage = request.messages.some(
        (message) =>
          Array.isArray(message.content) && message.content.some((part) => part.type === "image")
      )
      const compatible = (model: typeof request.model) =>
        (model.provider === openai || model.provider === anthropic) &&
        model.api !== "pi-virtual" &&
        (!needsImage || model.input.includes("image")) &&
        ctx.modelRegistry.hasConfiguredAuth(model)

      const previous = request.failed ?? request.previous
      if (request.reason !== "user" && previous && compatible(previous.model))
        return {
          model: previous.model,
          thinkingLevel: previous.thinkingLevel ?? request.thinkingLevel,
        }

      const role = getRole()
      const lastUser = request.messages.findLast((message) => message.role === "user")
      const content = lastUser?.content
      const prompt =
        typeof content === "string"
          ? content
          : (content?.find((part) => part.type === "text")?.text ?? "")
      const task = prompt
        .trimStart()
        .replace(/^(?:(?:please|(?:can|could|would) you|help me)\s+)+/i, "")
      const design =
        role === "reviewer" ||
        (role === "jiyu" && /^(?:review|plan|design|compare approaches|critique)\b/i.test(task))
      const discovery =
        role === "explore" ||
        (role === "jiyu" && /^(?:locate|find where|list files|summarize)\b/i.test(task))
      const preferred = design ? astra : discovery ? [luna] : []

      const claude = design ? ctx.modelRegistry.find(anthropic, opus) : undefined
      if (claude && compatible(claude))
        return { model: claude, thinkingLevel: request.thinkingLevel }

      for (const id of new Set([...preferred, sol, ...astra, luna])) {
        const model = ctx.modelRegistry.find(openai, id)
        if (model && compatible(model)) return { model, thinkingLevel: request.thinkingLevel }
      }
      throw new Error(
        "No compatible model for Auto. Check provider credentials with /login, or pick a physical model with /model."
      )
    },
  }
}
