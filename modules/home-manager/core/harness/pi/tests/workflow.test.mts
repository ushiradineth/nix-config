import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import test from "node:test"
import {
  decision,
  pathDecision,
  toolDecision,
  type Harness,
} from "../config/extensions/managed/policy.ts"
import { piOutput, run } from "../config/extensions/managed/process.ts"

const moduleDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const shared = resolve(moduleDir, "../../shared")
const harness: Harness = JSON.parse(readFileSync(join(shared, "policy.json"), "utf8"))
const binary = process.env.PI_TEST_BINARY
const extension =
  process.env.PI_TEST_EXTENSION_PATH ?? join(moduleDir, "config/extensions/managed/index.ts")

test("ordered OpenCode permissions preserve service isolation and role overrides", () => {
  assert.equal(decision(harness, "jiyu", "shell", "just build"), "ask")
  assert.equal(decision(harness, "jiyu", "shell", "just build-dry"), "allow")
  assert.equal(toolDecision(harness, "jiyu", "mcp__actualbudget__actual_get_context", {}), "deny")
  assert.equal(
    toolDecision(harness, "assistant", "mcp__actualbudget__actual_get_context", {}),
    "allow"
  )
  for (const tool of [
    "search_gmail_messages",
    "get_gmail_message_content",
    "get_gmail_messages_content_batch",
    "get_gmail_thread_content",
    "get_gmail_threads_content_batch",
    "get_gmail_attachment_content",
    "list_gmail_labels",
  ])
    assert.equal(toolDecision(harness, "assistant", `mcp__google__${tool}`, {}), "allow")
  for (const tool of [
    "send_gmail_message",
    "draft_gmail_message",
    "modify_gmail_message_labels",
    "search_drive_files",
    "future_tool",
  ])
    assert.equal(toolDecision(harness, "assistant", `mcp__google__${tool}`, {}), "deny")
  for (const tool of ["bash", "write", "edit", "subagent"])
    assert.equal(
      toolDecision(harness, "assistant", tool, { command: "git status", agent: "general" }),
      "deny"
    )
  assert.equal(toolDecision(harness, "assistant", "obsidian_create", {}), "allow")
  assert.equal(toolDecision(harness, "assistant", "mcp__documents__read", {}), "allow")
  assert.equal(toolDecision(harness, "jiyu", "subagent", { agent: "reviewer" }), "allow")
  assert.equal(toolDecision(harness, "jiyu", "subagent", { agent: "sudo-jiyu" }), "deny")
  assert.equal(
    toolDecision(harness, "sudo-jiyu", "bash", { command: "sudo rm -rf example" }),
    "allow"
  )
})

test("leaf workers cannot delegate and read-only roles cannot write through shell", () => {
  for (const role of ["general", "explore", "reviewer", "assistant"])
    assert.equal(toolDecision(harness, role, "subagent", { agent: "general" }, true), "deny")
  for (const role of ["explore", "reviewer"]) {
    for (const tool of ["write", "edit", "bash", "powershell"])
      assert.equal(toolDecision(harness, role, tool, { command: "touch forbidden" }), "deny")
    for (const tool of ["read", "find", "grep", "ls"])
      assert.equal(toolDecision(harness, role, tool, {}), "allow")
  }
})

test("shell approvals cover compound commands, wrappers and expansions", () => {
  for (const command of [
    "rm file",
    "sudo true",
    "git push",
    "git  push",
    "git\tpush",
    "echo ok; git push",
    "git status && git reset --hard",
    "echo ok\njust build",
    "/usr/bin/git push",
    "git -C ../other push",
    "env git push",
    "bash -c 'git push'",
    'g"it" push',
    "echo $(git push)",
    "echo `git push`",
    "echo ok > outside",
    "MODE=1 git push",
  ])
    assert.equal(toolDecision(harness, "jiyu", "bash", { command }), "ask", command)
  for (const command of [
    "git status --short",
    "git status && git diff",
    "just build-dry",
    "echo 'git push'",
    "rg pattern source | head -n 20",
  ])
    assert.equal(toolDecision(harness, "jiyu", "bash", { command }), "allow", command)
})

test("external file access resolves symlinks and permits only the intended roots", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-paths-")))
  try {
    const home = join(dir, "home")
    const cwd = join(home, "Code/project")
    const outside = join(dir, "private")
    mkdirSync(cwd, { recursive: true })
    mkdirSync(outside)
    symlinkSync(outside, join(cwd, "escape"))
    assert.equal(pathDecision(harness, "jiyu", "src/new.ts", cwd, shared, home), "allow")
    assert.equal(pathDecision(harness, "jiyu", "~/Downloads/test.pdf", cwd, shared, home), "allow")
    assert.equal(
      pathDecision(harness, "jiyu", join(cwd, "escape/new.txt"), cwd, shared, home),
      "ask"
    )
    assert.equal(
      pathDecision(harness, "jiyu", join(home, "Code-adjacent/file"), cwd, shared, home),
      "ask"
    )
    assert.equal(pathDecision(harness, "assistant", outside, cwd, shared, home), "allow")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("worker processes report failure, cancellation, timeout and output overflow", async () => {
  assert.equal(
    await run(process.execPath, ["-e", "process.stdout.write('ok')"], tmpdir(), undefined),
    "ok"
  )
  await assert.rejects(
    run(
      process.execPath,
      ["-e", "process.stderr.write('failure');process.exit(7)"],
      tmpdir(),
      undefined
    ),
    /exited 7: failure/
  )
  await assert.rejects(
    run(process.execPath, ["-e", "setInterval(()=>{},1000)"], tmpdir(), undefined, process.env, 40),
    /timed out/
  )
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 40)
  await assert.rejects(
    run(process.execPath, ["-e", "setInterval(()=>{},1000)"], tmpdir(), controller.signal),
    /aborted/
  )
  await assert.rejects(
    run(
      process.execPath,
      ["-e", "process.stdout.write('x'.repeat(2100000));setInterval(()=>{},1000)"],
      tmpdir(),
      undefined
    ),
    /too large/
  )
  assert.equal(
    piOutput(
      JSON.stringify({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "done" }] },
      })
    ),
    "done"
  )
  assert.throws(
    () =>
      piOutput(
        JSON.stringify({
          type: "message_end",
          message: { role: "assistant", stopReason: "error", errorMessage: "quota" },
        })
      ),
    /quota/
  )
})

interface Request {
  model: string
  tools?: { function: { name: string } }[]
  messages: { role: string; content: unknown; tool_calls?: unknown[] }[]
}
type Call = { name: string; arguments: Record<string, unknown> }

async function fixture(
  choose: (request: Request) => Call | string,
  { openai = true, newSol = true, newAstra = true, solImages = true, claudeError = "" } = {}
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-workflow-")))
  const cwd = join(dir, "workspace")
  const agentDir = join(dir, "agent")
  const sharedDir = join(dir, "shared")
  const claude = join(dir, "claude")
  const review = join(dir, "review.json")
  mkdirSync(cwd)
  mkdirSync(join(agentDir, "extensions"), { recursive: true })
  symlinkSync(dirname(extension), join(agentDir, "extensions/managed"))
  mkdirSync(sharedDir)
  for (const resource of ["commands", "prompts", "skills", "tools", "models.json"])
    symlinkSync(join(shared, resource), join(sharedDir, resource))
  writeFileSync(join(cwd, "evidence.txt"), "fixture evidence")
  writeFileSync(
    claude,
    `#!${process.execPath}
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args.includes('auth')) {
      console.log(JSON.stringify({loggedIn: true, authMethod: 'claude.ai'}));
    } else {
      fs.writeFileSync(${JSON.stringify(review)}, JSON.stringify({args, cwd: process.cwd(), input: fs.readFileSync(0, 'utf8'), hasApiKey: !!process.env.ANTHROPIC_API_KEY}));
      const error = ${JSON.stringify(claudeError)};
      console.log(JSON.stringify({is_error: !!error, result: error || 'Claude evidence'}));
      if (error) process.exitCode = 1;
    }
  `,
    { mode: 0o700 }
  )
  const fakeMcp = join(dir, "mcp.mts")
  writeFileSync(
    fakeMcp,
    `
    import { createInterface } from 'node:readline';
    const tools = JSON.parse(process.argv[2]);
    for await (const line of createInterface({input:process.stdin})) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      const result = request.method === 'initialize'
        ? {protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}
        : request.method === 'tools/list'
          ? {tools:tools.map(name=>({name,description:'Fixture tool',inputSchema:{type:'object',properties:{}}}))}
          : request.method === 'tools/call'
            ? {content:[{type:'text',text:'service fixture evidence'}]}
            : {};
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
    }
  `
  )
  const candidate = structuredClone(harness)
  for (const [name, tools] of Object.entries({
    actualbudget: ["actual_get_context"],
    documents: ["read"],
    google: ["search_gmail_messages", "send_gmail_message"],
  }))
    candidate.mcp.servers[name] = {
      type: "local",
      command: [process.execPath, fakeMcp, JSON.stringify(tools)],
      timeout: { catalog: 3000, execution: 3000 },
    }
  writeFileSync(join(sharedDir, "policy.json"), JSON.stringify(candidate))
  const requests: Request[] = []
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    const input: Request = JSON.parse(body)
    requests.push(input)
    const result = choose(input)
    const call = typeof result === "string" ? undefined : result
    response.writeHead(200, { "content-type": "text/event-stream" })
    const delta = call
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_${requests.length}`,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            },
          ],
        }
      : { role: "assistant", content: result }
    for (const [payload, finish] of [
      [delta, null],
      [{}, call ? "tool_calls" : "stop"],
    ])
      response.write(
        `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: payload, finish_reason: finish }] })}\n\n`
      )
    response.end("data: [DONE]\n\n")
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const provider = {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    api: "openai-completions",
    apiKey: "test-only",
  }
  const model = (id: string, input = ["text"]) => ({
    id,
    input,
    reasoning: false,
    contextWindow: 32000,
    maxTokens: 1024,
  })
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        fixture: { ...provider, models: [model("fixture")] },
        openai: {
          ...provider,
          apiKey: openai ? provider.apiKey : undefined,
          models: [
            model("gpt-6-luna"),
            ...(newSol ? [model("gpt-6.2-sol", solImages ? ["text", "image"] : ["text"])] : []),
            model("gpt-6.1-sol", solImages ? ["text", "image"] : ["text"]),
            model("gpt-6.1-terra", ["text", "image"]),
            ...(newAstra ? [model("gpt-6.2-astra", ["text", "image"])] : []),
            model("gpt-6-astra", ["text", "image"]),
          ],
        },
      },
    })
  )
  return {
    dir,
    cwd,
    agentDir,
    requests,
    review,
    async prompt(
      role: string,
      task: string,
      { mcp = false, model = "fixture/fixture", extra = [] as string[], followUp = "" } = {}
    ) {
      return run(
        binary!,
        [
          "--mode",
          "json",
          "--print",
          "--no-session",
          "--offline",
          "--agent",
          role,
          "--model",
          model,
          ...(mcp ? [] : ["--no-mcp"]),
          ...extra,
          task,
          ...(followUp ? [followUp] : []),
        ],
        cwd,
        undefined,
        {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC|OPENAI)_/.test(key))
          ),
          HOME: join(dir, "home"),
          PI_CODING_AGENT_DIR: agentDir,
          PI_MANAGED_SHARED: sharedDir,
          PI_MANAGED_BINARY: binary,
          PI_MANAGED_CLAUDE: claude,
          PI_MANAGED_LEAF: "0",
          PI_TELEMETRY: "0",
        },
        60_000
      )
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test(
  "interactive Pi handles multiline input, reports attention, and resets permissions on /new",
  {
    skip: !process.env.PI_TEST_WRAPPER,
  },
  async () => {
    const f = await fixture(() => "fixture response")
    const socket = join(f.dir, "tmux")
    const tmux = (...args: string[]) =>
      execFileSync("tmux", ["-S", socket, ...args], {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, TMUX: "", TMUX_PANE: "" },
      }).trim()
    const capture = () => tmux("capture-pane", "-p")
    async function until(check: () => boolean, description: string) {
      const deadline = Date.now() + 6000
      while (!check()) {
        assert.ok(Date.now() < deadline, `${description}\n${capture()}`)
        await delay(75)
      }
    }
    function submit(text: string) {
      tmux("send-keys", "-l", text)
      tmux("send-keys", "Enter")
    }
    let running = false
    try {
      const stubBin = join(f.dir, "bin")
      const activity = join(f.dir, "attention.jsonl")
      mkdirSync(stubBin)
      writeFileSync(
        join(stubBin, "ai-attention"),
        `#!/bin/sh\npayload=$(/bin/cat)\nprintf '["%s","%s","%s",%s]\\n' "$1" "$2" "$3" "$payload" >> "$PI_TEST_ATTENTION"\n`,
        { mode: 0o755 }
      )
      const attention = () =>
        existsSync(activity)
          ? readFileSync(activity, "utf8")
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line))
          : []
      tmux(
        "-f",
        "/dev/null",
        "new-session",
        "-d",
        "-x",
        "100",
        "-y",
        "30",
        "-c",
        f.cwd,
        "-e",
        `HOME=${join(f.dir, "home")}`,
        "-e",
        `PI_CODING_AGENT_DIR=${f.agentDir}`,
        "-e",
        `PI_TEST_WRAPPER=${process.env.PI_TEST_WRAPPER}`,
        "-e",
        `PI_TEST_ATTENTION=${activity}`,
        "-e",
        "PI_TELEMETRY=0"
      )
      running = true
      tmux("source-file", process.env.PI_TEST_TMUX_CONFIG!)
      submit(
        'PATH="${PI_TEST_ATTENTION%/*}/bin:$PATH" "$PI_TEST_WRAPPER" --offline --no-mcp --model fixture/fixture'
      )
      await until(() => capture().includes("agent: jiyu"), "Pi did not start")
      tmux("send-keys", "-l", "first fixture line")
      tmux("send-keys", "S-Enter")
      tmux("send-keys", "-l", "second fixture line")
      await until(
        () => /first fixture line[^\n]*\n[^\n]*second fixture line/.test(capture()),
        "Shift+Enter did not insert a newline"
      )
      assert.equal(f.requests.length, 0, "Shift+Enter submitted the prompt")
      tmux("send-keys", "Enter")
      await until(() => capture().includes("fixture response"), "Enter did not submit the prompt")
      assert.ok(
        f.requests[0]?.messages.some(
          (message) =>
            message.role === "user" &&
            JSON.stringify(message.content).includes("first fixture line\\nsecond fixture line")
        ),
        "Pi did not send both lines in the same prompt"
      )
      await until(() => attention().length >= 2, "Pi did not forward turn events")
      const forwarded = attention()
      assert.deepEqual(
        forwarded.map(([source, action]) => [source, action]),
        [
          ["pi", "start"],
          ["pi", "complete"],
        ]
      )
      for (const [, , pid, payload] of forwarded) {
        assert.match(pid, /^\d+$/)
        assert.deepEqual(Object.keys(payload).sort(), ["cwd", "session_id"])
        assert.equal(payload.cwd, f.cwd)
        assert.equal(payload.session_id, forwarded[0][3].session_id)
      }
      submit("/permissions auto")
      await until(() => capture().includes("permissions: auto"), "Auto mode was not enabled")
      await until(
        () => tmux("display-message", "-p", "#{window_name}") === "pi",
        "Pi window was not named pi"
      )

      submit("!echo accepted > accepted.txt")
      await until(
        () => existsSync(join(f.cwd, "accepted.txt")),
        "An ask action was not auto-approved"
      )

      submit("/agent sudo-jiyu")
      await until(
        () => capture().includes("Enable sudo-jiyu"),
        "Role elevation did not ask separately"
      )
      tmux("send-keys", "Escape")
      await until(
        () => !capture().includes("Enable sudo-jiyu and allow"),
        "Role confirmation did not close"
      )

      submit("/agent assistant")
      await until(() => capture().includes("agent: assistant"), "Assistant role did not start")
      submit("!echo denied > denied.txt")
      await until(
        () => capture().includes("Denied for assistant"),
        "Explicit denial was not enforced"
      )
      assert.ok(!existsSync(join(f.cwd, "denied.txt")))

      submit("/agent jiyu")
      await until(() => capture().includes("agent: jiyu"), "Jiyu role did not resume")
      submit("/permissions prompt")
      await until(() => !capture().includes("permissions: auto"), "Prompt mode was not restored")
      submit("/permissions auto")
      await until(() => capture().includes("permissions: auto"), "Auto mode did not resume")
      submit("/new")
      await until(
        () => !capture().includes("permissions: auto"),
        "The new session inherited auto mode"
      )
      submit("!echo needs approval > waiting.txt")
      await until(
        () =>
          capture().includes("echo needs approval > waiting.txt") &&
          capture().includes("Permission for jiyu"),
        "New session did not prompt"
      )
      assert.ok(!existsSync(join(f.cwd, "waiting.txt")))
      tmux("send-keys", "Escape")
      await until(
        () => capture().includes("Permission not granted"),
        "Shell permission prompt did not close"
      )
      tmux("send-keys", "C-d")
      await until(
        () => tmux("display-message", "-p", "#{window_name}") !== "pi",
        "Window did not restore its shell name"
      )
    } finally {
      if (running) tmux("kill-server")
      await f.close()
    }
  }
)

test(
  "real Pi loads the extension and executes the shared skill and safe file tools",
  { skip: !binary },
  async () => {
    const f = await fixture((request) =>
      request.messages.some((message) => message.role === "tool")
        ? "verified"
        : { name: "skill", arguments: { name: "jiyu-mode" } }
    )
    try {
      assert.equal(piOutput(await f.prompt("jiyu", "load the shared skill")), "verified")
      assert.ok(f.requests[0].tools?.some((tool) => tool.function.name === "subagent"))
      assert.ok(
        f.requests[1].messages.some(
          (message) => message.role === "tool" && String(message.content).includes("Own the goal")
        )
      )
    } finally {
      await f.close()
    }
  }
)

test(
  "real Pi blocks headless destructive commands and reviewer writes",
  { skip: !binary },
  async () => {
    for (const [role, name, args] of [
      ["jiyu", "bash", { command: "echo first; rm evidence.txt" }],
      ["reviewer", "write", { path: "forbidden.txt", content: "no" }],
      ["explore", "bash", { command: "touch forbidden.txt" }],
    ] as const) {
      const f = await fixture((request) =>
        request.messages.some((message) => message.role === "tool")
          ? "blocked"
          : { name, arguments: args }
      )
      try {
        assert.equal(piOutput(await f.prompt(role, "attempt the fixture action")), "blocked")
        assert.ok(existsSync(join(f.cwd, "evidence.txt")))
        assert.ok(!existsSync(join(f.cwd, "forbidden.txt")))
        const result = f.requests[1].messages.find((message) => message.role === "tool")
        assert.match(String(result?.content), /not granted|Denied|not found|not available/i)
      } finally {
        await f.close()
      }
    }
  }
)

test("Pi authorizes the normalized path used by the read tool", { skip: !binary }, async () => {
  let path = ""
  const f = await fixture((request) =>
    request.messages.some((message) => message.role === "tool")
      ? "done"
      : { name: "read", arguments: { path } }
  )
  try {
    writeFileSync(join(f.dir, "private.txt"), "outside fixture")
    path = pathToFileURL(join(f.dir, "private.txt")).href
    assert.equal(piOutput(await f.prompt("jiyu", "read the fixture")), "done")
    const result = f.requests.at(-1)?.messages.find((message) => message.role === "tool")
    assert.match(String(result?.content), /Permission not granted/)
  } finally {
    await f.close()
  }
})

test("real Pi assistant discovers only its allowed MCP tools", { skip: !binary }, async () => {
  const f = await fixture((request) =>
    request.messages.some((message) => message.role === "tool")
      ? "read service"
      : { name: "mcp__google__search_gmail_messages", arguments: {} }
  )
  try {
    assert.equal(
      piOutput(await f.prompt("assistant", "read fixture mail", { mcp: true })),
      "read service"
    )
    const tools = f.requests[0].tools?.map((tool) => tool.function.name) ?? []
    assert.ok(tools.includes("mcp__google__search_gmail_messages"), tools.join(", "))
    assert.ok(tools.includes("mcp__documents__read"))
    assert.ok(!tools.includes("mcp__google__send_gmail_message"))
    assert.ok(!tools.includes("bash"))
    assert.ok(!tools.includes("subagent"))
    assert.ok(
      f.requests[1].messages.some((message) =>
        String(message.content).includes("service fixture evidence")
      )
    )
  } finally {
    await f.close()
  }
})

test(
  "Delegated Pi reviewers use native Opus even when the parent pins its own model",
  { skip: !binary },
  async () => {
    const f = await fixture((request) =>
      request.messages.some((message) => message.role === "tool")
        ? "integrated"
        : {
            name: "subagent",
            arguments: { agent: "reviewer", task: "inspect fixture", includeWorkingTree: true },
          }
    )
    try {
      execFileSync("git", ["init", "--quiet"], { cwd: f.cwd })
      execFileSync("git", ["add", "evidence.txt"], { cwd: f.cwd })
      writeFileSync(join(f.cwd, "evidence.txt"), "updated evidence\n")
      writeFileSync(join(f.cwd, "untracked.txt"), "untracked content\n")
      assert.equal(piOutput(await f.prompt("jiyu", "Implement the review fixes")), "integrated")
      assert.deepEqual(
        f.requests.map(({ model }) => model),
        ["fixture", "fixture"]
      )
      const { args, cwd, input } = JSON.parse(readFileSync(f.review, "utf8"))
      assert.equal(cwd, f.cwd)
      assert.ok(
        args.includes("--restricted") &&
          args.includes("--safe-mode") &&
          args.includes("--strict-mcp-config")
      )
      assert.equal(args[args.indexOf("--tools") + 1], "Read,Grep,Glob")
      assert.equal(args[args.indexOf("--model") + 1], "opus")
      assert.match(
        input,
        /inspect fixture[\s\S]*Staged diff:[\s\S]*\+fixture evidence[\s\S]*Unstaged diff:[\s\S]*\+updated evidence[\s\S]*Untracked paths:\s*untracked\.txt/
      )
      assert.match(
        JSON.stringify(f.requests.at(-1)?.messages),
        /Claude Code \(Opus\) review.*Claude evidence/
      )
    } finally {
      await f.close()
    }
  }
)

test(
  "Auto sends a direct diff review to Opus without sending the prior conversation",
  { skip: !binary },
  async () => {
    const f = await fixture(() => "unrelated earlier OpenAI answer")
    try {
      execFileSync("git", ["init", "--quiet"], { cwd: f.cwd })
      execFileSync("git", ["add", "evidence.txt"], { cwd: f.cwd })
      const output = await f.prompt("jiyu", "Fix the unrelated fixture", {
        model: "jiyu/auto",
        followUp: "The fixture is ready. Could you check the diff for regressions?",
      })
      assert.equal(piOutput(output), "Claude evidence")
      assert.match(output, /"provider":"claude-code","model":"opus"/)
      assert.deepEqual(
        f.requests.map(({ model }) => model),
        ["gpt-6.2-sol"]
      )
      const { input } = JSON.parse(readFileSync(f.review, "utf8"))
      assert.match(
        input,
        /check the diff for regressions[\s\S]*Staged diff:[\s\S]*\+fixture evidence/
      )
      assert.doesNotMatch(input, /Fix the unrelated fixture|unrelated earlier OpenAI answer/)
      assert.equal(
        piOutput(await f.prompt("jiyu", "Review my changes", { model: "jiyu/auto" })),
        "Claude evidence"
      )
      assert.match(JSON.parse(readFileSync(f.review, "utf8")).input, /Staged diff:/)
    } finally {
      await f.close()
    }
  }
)

test(
  "Direct audits and the reviewer role use Opus without requiring OpenAI",
  { skip: !binary },
  async () => {
    const f = await fixture(() => "not Claude", { openai: false })
    try {
      execFileSync("git", ["init", "--quiet"], { cwd: f.cwd })
      execFileSync("git", ["add", "evidence.txt"], { cwd: f.cwd })
      for (const [role, task] of [
        ["jiyu", "Audit the parser for regressions"],
        ["jiyu", "Audit the parser. Do not review the diff."],
        ["jiyu", "Audit the diff in evidence.txt"],
        ["jiyu", "Review the diff\n```diff\n+attached evidence\n```"],
        ["jiyu", "Review evidence.txt"],
        ["reviewer", "Look for regressions"],
      ] as const) {
        assert.equal(
          piOutput(await f.prompt(role, task, { model: "jiyu/auto" })),
          "Claude evidence"
        )
        const { input } = JSON.parse(readFileSync(f.review, "utf8"))
        assert.ok(input.includes(task))
        assert.doesNotMatch(input, /Git evidence from the current directory/)
      }
      assert.equal(f.requests.length, 0)
      await assert.rejects(
        async () =>
          piOutput(
            await f.prompt("assistant", "Review the fixture", { model: "claude-code/opus" })
          ),
        /Claude Code reviewer is unavailable for assistant/
      )
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi's virtual model routes coding, discovery, planning, attachments and tool continuations",
  { skip: !binary },
  async () => {
    const f = await fixture((request) =>
      request.messages.some((message) => message.role === "tool")
        ? "done"
        : { name: "read", arguments: { path: "evidence.txt" } }
    )
    try {
      const model = "jiyu/auto"
      writeFileSync(
        join(f.cwd, "pixel.png"),
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNgmPkfhCAUACiyBmEQqCiMAAAAAElFTkSuQmCC",
          "base64"
        )
      )
      for (const [role, task, expected, extra] of [
        ["jiyu", "Fix the fixture", "gpt-6.2-sol", []],
        ["jiyu", "Audit logs are broken. Fix the fixture.", "gpt-6.2-sol", []],
        ["jiyu", "Where is the fixture loaded?", "gpt-6-luna", []],
        ["jiyu", "```text\nReview the old fixture\n```\nWhere is it loaded?", "gpt-6-luna", []],
        ["explore", "Find the fixture", "gpt-6-luna", []],
        ["jiyu", "Could you help me plan and implement the migration?", "gpt-6.2-astra", []],
        [
          "sudo-jiyu",
          "The fixture is ready. How should we plan the migration?",
          "gpt-6.2-astra",
          [],
        ],
        ["jiyu", "Compare approaches for migration", "gpt-6.2-astra", []],
        ["jiyu", "Escalate this debugging problem", "gpt-6.2-astra", []],
        ["jiyu", "Design the fixture UI", "gpt-6.2-astra", ["@pixel.png"]],
        ["explore", "Inspect this screenshot", "gpt-6.2-sol", ["@pixel.png"]],
      ] as const) {
        const offset = f.requests.length
        const output = await f.prompt(role, task, { model, extra: [...extra] })
        assert.equal(piOutput(output), "done")
        if (extra.length)
          assert.match(JSON.stringify(f.requests[offset].messages), /"type":"image_url"/)
        assert.deepEqual(
          f.requests.slice(offset).map((request) => request.model),
          [expected, expected],
          task
        )
        assert.match(output, new RegExp(`"model":"${expected}"`))
      }
    } finally {
      await f.close()
    }
  }
)

const fixturePlan = "## Plan\n1. Add a compatibility test.\n2. Migrate the fixture."

test(
  "Auto presents the completed Astra plan and one independent Opus critique",
  { skip: !binary },
  async () => {
    const f = await fixture(
      (request) => {
        if (request.model === "gpt-6.2-sol") return "Earlier implementation answer"
        return request.messages.some((message) => message.role === "tool")
          ? fixturePlan
          : { name: "read", arguments: { path: "evidence.txt" } }
      },
      { newAstra: false }
    )
    try {
      const output = piOutput(
        await f.prompt("jiyu", "Fix the unrelated fixture", {
          model: "jiyu/auto",
          followUp: "Plan the fixture migration",
        })
      )
      assert.ok(output.startsWith(fixturePlan))
      assert.match(output, /Claude Code \(Opus\) plan review[\s\S]*Claude evidence/)
      assert.deepEqual(
        f.requests.map(({ model }) => model),
        ["gpt-6.2-sol", "gpt-6-astra", "gpt-6-astra"]
      )
      for (const request of f.requests.slice(1)) {
        const tools = request.tools?.map((tool) => tool.function.name) ?? []
        assert.ok(tools.includes("read"))
        assert.ok(!tools.some((tool) => ["write", "edit", "bash", "subagent"].includes(tool)))
      }
      const { args, input } = JSON.parse(readFileSync(f.review, "utf8"))
      assert.equal(args[args.indexOf("--model") + 1], "opus")
      assert.equal(args[args.indexOf("--tools") + 1], "")
      assert.equal(input.trim(), fixturePlan)
    } finally {
      await f.close()
    }
  }
)

test(
  "Auto skips plan critique for clarification, non-planning Astra work, or a physical pin",
  { skip: !binary },
  async () => {
    const f = await fixture((request) =>
      request.messages.some((message) =>
        JSON.stringify(message.content).includes("clarification fixture")
      )
        ? "Which environment should I plan for?"
        : fixturePlan
    )
    try {
      for (const [model, task, expected] of [
        ["jiyu/auto", "Plan the clarification fixture", "Which environment should I plan for?"],
        ["jiyu/auto", "Escalate this debugging problem", fixturePlan],
        ["openai/gpt-6.2-astra", "Plan the fixture migration", fixturePlan],
      ] as const) {
        assert.equal(piOutput(await f.prompt("jiyu", task, { model })), expected)
        assert.equal(existsSync(f.review), false)
      }
    } finally {
      await f.close()
    }
  }
)

test("A failed Opus critique leaves Astra's plan visible", { skip: !binary }, async () => {
  const f = await fixture(() => fixturePlan, { claudeError: "Fixture reviewer unavailable" })
  try {
    const output = piOutput(
      await f.prompt("jiyu", "Plan the fixture migration", { model: "jiyu/auto" })
    )
    assert.ok(output.startsWith(fixturePlan))
    assert.match(output, /Claude Code \(Opus\) plan review[\s\S]*Fixture reviewer unavailable/)
    assert.equal(f.requests.length, 1)
  } finally {
    await f.close()
  }
})

test(
  "Pi restores implementation tools after the read-only Astra turn",
  { skip: !binary },
  async () => {
    const f = await fixture(() => "done", { newAstra: false })
    try {
      assert.equal(
        piOutput(
          await f.prompt("jiyu", "The fixture is ready. Could you design the migration?", {
            model: "jiyu/auto",
            followUp: "The fixture is broken. Fix the review command. Review your fix.",
          })
        ),
        "done"
      )
      assert.deepEqual(
        f.requests.map((request) => request.model),
        ["gpt-6-astra", "gpt-6.2-sol"]
      )
      assert.ok(!f.requests[0].tools?.some((tool) => tool.function.name === "edit"))
      assert.ok(f.requests[1].tools?.some((tool) => tool.function.name === "edit"))
    } finally {
      await f.close()
    }
  }
)

test(
  "Auto surfaces direct and delegated Claude errors without substituting an OpenAI reviewer",
  { skip: !binary },
  async () => {
    const f = await fixture(
      (request) =>
        request.messages.some((message) => message.role === "tool")
          ? "done"
          : { name: "subagent", arguments: { agent: "reviewer", task: "Inspect the fixture" } },
      { claudeError: "Fixture subscription rejected the request" }
    )
    try {
      await assert.rejects(
        async () => piOutput(await f.prompt("jiyu", "Review the fixture", { model: "jiyu/auto" })),
        /Fixture subscription rejected the request/
      )
      assert.equal(f.requests.length, 0)
      assert.equal(
        piOutput(await f.prompt("jiyu", "Ask for a review", { model: "jiyu/auto" })),
        "done"
      )
      assert.deepEqual(
        f.requests.map(({ model }) => model),
        ["gpt-6.2-sol", "gpt-6.2-sol"]
      )
      assert.match(
        JSON.stringify(f.requests.at(-1)?.messages),
        /Fixture subscription rejected the request/
      )
    } finally {
      await f.close()
    }
  }
)

test(
  "Auto's Pi model routes won't use Claude Code when OpenAI is unavailable",
  { skip: !binary },
  async () => {
    const f = await fixture(() => "reviewed", { openai: false })
    try {
      for (const [role, task] of [
        ["jiyu", "Fix the fixture"],
        ["jiyu", "Plan and implement the migration"],
        ["explore", "Find the fixture"],
      ] as const) {
        await assert.rejects(
          async () => piOutput(await f.prompt(role, task, { model: "jiyu/auto" })),
          /No compatible model for Auto/
        )
      }
      assert.equal(f.requests.length, 0)
      assert.equal(existsSync(f.review), false)
    } finally {
      await f.close()
    }
  }
)

test(
  "coding falls back to bundled Sol and then a compatible Terra",
  { skip: !binary },
  async () => {
    for (const [solImages, expected] of [
      [true, "gpt-6.1-sol"],
      [false, "gpt-6.1-terra"],
    ] as const) {
      const f = await fixture(() => "done", { newSol: false, solImages })
      try {
        writeFileSync(
          join(f.cwd, "pixel.png"),
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNgmPkfhCAUACiyBmEQqCiMAAAAAElFTkSuQmCC",
            "base64"
          )
        )
        assert.equal(
          piOutput(
            await f.prompt("jiyu", "Fix the UI", { model: "jiyu/auto", extra: ["@pixel.png"] })
          ),
          "done"
        )
        assert.deepEqual(
          f.requests.map(({ model }) => model),
          [expected]
        )
      } finally {
        await f.close()
      }
    }
  }
)
