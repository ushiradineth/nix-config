import { normalize } from "node:path"
import { run } from "./process.ts"

export const worktreeEnv = () => ({
  ...process.env,
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_INDEX_FILE: undefined,
})

const git = (cwd: string, args: string[], signal?: AbortSignal, input?: string) =>
  run(
    "git",
    ["--literal-pathspecs", "-c", "core.fsmonitor=false", ...args],
    cwd,
    signal,
    {
      ...worktreeEnv(),
      LC_ALL: "C",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1",
    },
    60_000,
    input
  )
const statusArgs = ["status", "--porcelain=v1", "--untracked-files=all", "--no-renames"]
const diffArgs = ["diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all"]
const status = (cwd: string, signal?: AbortSignal) => git(cwd, [...statusArgs, "-z"], signal)

export async function inspectGit(
  cwd: string,
  view: "status" | "diff" | "log",
  signal?: AbortSignal
) {
  const args = {
    status: [
      "status",
      "--short",
      "--branch",
      "--untracked-files=normal",
      "--ignore-submodules=all",
    ],
    diff: [...diffArgs, "HEAD", "--", "."],
    log: ["log", "--no-show-signature", "-8", "--format=%h %s", "HEAD"],
  }[view]
  const output = (await git(cwd, args, signal)).trimEnd()
  return output.length > 24_000
    ? `${output.slice(0, 24_000)}\n[Git output truncated]`
    : output || "No Git changes."
}

async function changes(cwd: string, files: readonly string[], signal?: AbortSignal) {
  const ignored = (await git(cwd, [...statusArgs, "-z", "--ignored", "--", ...files], signal))
    .split("\0")
    .filter((entry) => entry.startsWith("!! "))
    .map((entry) => entry.slice(3))
  if (ignored.length) throw new Error(`Assigned files are ignored by Git: ${ignored.join(", ")}`)
  const entries = (await status(cwd, signal))
    .split("\0")
    .filter(Boolean)
    .map((entry) => ({ flag: entry.slice(0, 2), path: entry.slice(3) }))
  const outside = entries.filter(({ path }) => !files.includes(path)).map(({ path }) => path)
  if (outside.length) throw new Error(`Unowned changes in ${cwd}: ${outside.join(", ")}`)
  return entries
}

export async function stageForCheck(cwd: string, files: readonly string[], signal?: AbortSignal) {
  const paths = (await changes(cwd, files, signal))
    .filter(({ flag }) => flag !== "D ")
    .map(({ path }) => path)
  // Flake checks on Git sources must see new assigned files as well as tracked edits.
  if (paths.length) await git(cwd, ["add", "--", ...paths], signal)
}

export function ownedPaths(groups: readonly (readonly string[])[]) {
  const keys = new Set<string>()
  for (const path of groups.flat()) {
    if (
      path !== normalize(path) ||
      path.split("/").some((part) => !part || /^(?:\.|\.\.|\.git)$/i.test(part)) ||
      /[\\\x00-\x1f]/.test(path)
    )
      throw new Error(`Expected an exact repository-relative file path: ${path}`)
    const key = path.normalize("NFC").toLowerCase()
    if (
      [...keys].some(
        (other) => other === key || other.startsWith(`${key}/`) || key.startsWith(`${other}/`)
      )
    )
      throw new Error(`Overlapping file ownership: ${path}`)
    keys.add(key)
  }
}

export async function worktrees(cwd: string, signal: AbortSignal) {
  const root = (await git(cwd, ["rev-parse", "--show-toplevel"], signal)).trimEnd()
  const head = () => git(root, ["rev-parse", "--verify", "HEAD"], signal)
  const base = await head()
  if (await status(root, signal)) throw new Error("Write Swarm needs a clean Git working tree.")

  const apply = (directory: string, patch: string) =>
    git(directory, ["apply", "--whitespace=nowarn", "-"], signal, patch)
  return {
    async create(directory: string, patch = "") {
      await git(
        root,
        ["worktree", "add", "--detach", "--no-checkout", directory, base.trim()],
        signal
      )
      // Populate only the fresh worktree without running project checkout hooks.
      await git(directory, ["read-tree", base.trim()], signal)
      await git(directory, ["checkout-index", "--all"], signal)
      if (patch) await apply(directory, patch)
    },
    async patch(directory: string, files: readonly string[]) {
      const changed = await changes(directory, files, signal)
      if (changed.length === 0) return ""
      const additions = changed.filter(({ flag }) => flag === "??").map(({ path }) => path)
      if (additions.length)
        await git(directory, ["add", "--intent-to-add", "--", ...additions], signal)
      return git(
        directory,
        ["diff", "--no-ext-diff", "--no-textconv", "--binary", base.trim(), "--"],
        signal
      )
    },
    async publish(patch: string) {
      if ((await head()) !== base || (await status(root, signal)))
        throw new Error(
          `The original working tree changed during Swarm. ${patch ? "The verified patch was retained." : "Nothing was published."}`
        )
      if (patch) await apply(root, patch)
    },
  }
}
