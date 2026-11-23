import type { ExtensionVirtualModel } from "@earendil-works/pi-coding-agent"

export type ModelPolicy = Record<"coding" | "explore" | "escalation", readonly string[]>

export function autoModel(models: ModelPolicy, getRole: () => string): ExtensionVirtualModel {
  const generalModels = [...models.coding, ...models.escalation, ...models.explore]
  return {
    provider: "jiyu",
    id: "auto",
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

      const lastUser = request.messages.findLast((message) => message.role === "user")
      const content = lastUser?.content
      const prompt =
        typeof content === "string"
          ? content
          : (content?.find((part) => part.type === "text")?.text ?? "")
      const task = prompt
        .trimStart()
        .replace(/^(?:(?:please|(?:can|could|would) you|help me)\s+)+/i, "")
      const discovery =
        role === "explore" ||
        (role === "jiyu" && /^(?:locate|find where|list files|summarize)\b/i.test(task))
      const escalation =
        role === "reviewer" ||
        (role === "jiyu" &&
          /^(?:escalate|review|plan|design|compare approaches|critique)\b/i.test(task))
      const preferred = discovery ? models.explore : escalation ? models.escalation : []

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
