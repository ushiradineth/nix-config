import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { EventEmitter, once } from "node:events"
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
import { createServer as createTcpServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"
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
import { checkScript, runCheck } from "../config/extensions/managed/swarm-check.ts"
import { stageForCheck, worktrees } from "../config/extensions/managed/swarm-worktree.ts"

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
        message: {
          role: "assistant",
          stopReason: "stop",
          content: [{ type: "text", text: "done" }],
        },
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
  assert.throws(
    () =>
      piOutput(
        [
          {
            role: "assistant",
            stopReason: "toolUse",
            content: [{ type: "text", text: "partial report" }],
          },
          { role: "assistant", stopReason: "stop", content: [] },
        ]
          .map((message) => JSON.stringify({ type: "message_end", message }))
          .join("\n")
      ),
    /no final text/
  )
})

test(
  "stopping a worker also stops a descendant that ignores TERM and has closed stdio",
  { timeout: 8000 },
  async () => {
    const server = createTcpServer()
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    const controller = new AbortController()
    const worker = run(
      process.execPath,
      [
        "-e",
        `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(`
      process.on('SIGTERM', () => {});
      const socket = require('node:net').connect(${address.port}, '127.0.0.1');
      socket.on('connect', () => socket.write(String(process.pid)));
    `)}], {stdio:'ignore'});
    setInterval(() => {}, 1000);
  `,
      ],
      tmpdir(),
      controller.signal,
      process.env,
      6000
    )
    const failure = assert.rejects(worker, /Worker aborted/)
    const [socket] = await once(server, "connection")
    const [data] = await once(socket, "data")
    const pid = Number(String(data))
    const disconnected = once(socket, "close")
    try {
      controller.abort()
      await failure
      await Promise.race([
        disconnected,
        delay(3500, undefined, { ref: false }).then(() => {
          throw new Error("The descendant survived cancellation")
        }),
      ])
    } finally {
      if (!socket.destroyed) {
        process.kill(pid, "SIGKILL")
        socket.destroy()
      }
      server.close()
    }
  }
)

interface Request {
  model: string
  tools?: { function: { name: string } }[]
  messages: { role: string; content: unknown; tool_calls?: unknown[] }[]
}
type Call = { name: string; arguments: Record<string, unknown> }
type ClaudeReply =
  | { result?: string; structured_output?: unknown }
  | { stdout: string; exitCode?: number }

async function fixture(
  choose: (request: Request) => Call | string | Promise<Call | string>,
  {
    openai = true,
    newSol = true,
    newAstra = true,
    solImages = true,
    claudeError = "",
    claudeReplies = [] as ClaudeReply[],
  } = {}
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-workflow-")))
  const cwd = join(dir, "workspace")
  const agentDir = join(dir, "agent")
  const fixtureBin = join(dir, "check-bin")
  const sharedDir = join(dir, "shared")
  const claude = join(dir, "claude")
  const review = join(dir, "review.json")
  const reviews = join(dir, "reviews.jsonl")
  mkdirSync(cwd)
  mkdirSync(fixtureBin)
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
      const record = JSON.stringify({args, cwd: process.cwd(), input: fs.readFileSync(0, 'utf8'), hasApiKey: !!process.env.ANTHROPIC_API_KEY});
      fs.writeFileSync(${JSON.stringify(review)}, record);
      const history = ${JSON.stringify(reviews)};
      fs.appendFileSync(history, record + '\\n');
      const round = fs.readFileSync(history, 'utf8').trim().split('\\n').length - 1;
      const error = ${JSON.stringify(claudeError)};
      const reply = ${JSON.stringify(claudeReplies)}[round] ?? {};
      if ('stdout' in reply) {
        process.stdout.write(reply.stdout);
        process.exitCode = reply.exitCode ?? 0;
      } else {
        console.log(JSON.stringify({
          type: 'result', subtype: error ? 'error_during_execution' : 'success', is_error: !!error,
          result: error || reply.result || 'Claude evidence',
          structured_output: args.includes('--json-schema') ? reply.structured_output : undefined,
        }));
        if (error) process.exitCode = 1;
      }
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
    const result = await choose(input)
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
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC|OPENAI)_/.test(key))
    ),
    HOME: join(dir, "home"),
    PATH: `${fixtureBin}:${process.env.PATH}`,
    TMPDIR: dir,
    PI_CODING_AGENT_DIR: agentDir,
    PI_MANAGED_SHARED: sharedDir,
    PI_MANAGED_BINARY: binary,
    PI_MANAGED_CLAUDE: claude,
    PI_MANAGED_LEAF: "0",
    PI_TELEMETRY: "0",
  }
  return {
    dir,
    cwd,
    agentDir,
    requests,
    review,
    reviews,
    rpc() {
      return spawn(
        binary!,
        ["--mode", "rpc", "--no-session", "--offline", "--no-mcp", "--model", "fixture/fixture"],
        { cwd, env }
      )
    },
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
        env,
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
  "Pi Swarm dispatches in parallel, resumes only the named worker, and retries a malformed second-round verdict",
  { skip: !binary },
  async () => {
    const byName = new Set<string>()
    const dispatch = new EventEmitter()
    const both = once(dispatch, "both")
    const f = await fixture(
      async ({ messages, tools }) => {
        const latest = JSON.stringify(messages.findLast((message) => message.role === "user"))
        const worker = /Swarm assignment for @(alpha|beta)\b/.exec(latest ?? "")?.[1]
        if (worker) {
          byName.add(worker)
          if (byName.size === 2) dispatch.emit("both")
          await Promise.race([both, delay(6000, undefined, { ref: false })])
          return byName.size === 2
            ? JSON.stringify({ status: "done", evidence: `${worker} first evidence` })
            : JSON.stringify({
                status: "blocked",
                evidence: "Other worker did not run concurrently",
              })
        }
        if (latest?.includes("Swarm feedback for @alpha"))
          return JSON.stringify({ status: "done", evidence: "alpha corrected evidence" })
        if (
          !messages.some((message) => message.role === "tool") &&
          tools?.some((tool) => tool.function.name === "swarm_run")
        )
          return {
            name: "swarm_run",
            arguments: {
              workers: [
                { name: "alpha", task: "Check the first claim" },
                { name: "beta", task: "Check the second claim" },
              ],
              done: "Both claims have evidence",
            },
          }
        return "Coordinator summary"
      },
      {
        claudeReplies: [
          structuredVerdict({
            verdict: "repair",
            evidence: "One gap",
            repairs: [{ worker: "alpha", task: "Cite the line" }],
          }),
          { result: '{"verdict":"pass","evidence":"Malformed verdict",}' },
          structuredVerdict({
            verdict: "pass",
            evidence: 'Verified the "quoted" evidence.\nSecond line.',
            repairs: [],
          }),
        ],
      }
    )
    try {
      const output = await f.prompt("jiyu", "/swarm Investigate two claims", { model: "jiyu/auto" })
      assert.match(output, /Swarm: complete/)
      assert.match(piOutput(output), /Coordinator summary/)
      assert.match(output, /retrying only the verifier/)
      assert.match(output, /Verified the .*quoted.* evidence/)
      const workerTurns = f.requests.filter(({ model }) => model === "gpt-6-luna")
      assert.equal(workerTurns.length, 3)
      const repair = workerTurns.find(({ messages }) =>
        JSON.stringify(messages.findLast((message) => message.role === "user")).includes(
          "Swarm feedback for @alpha"
        )
      )
      assert.ok(repair)
      assert.match(JSON.stringify(repair.messages), /alpha first evidence/)
      assert.doesNotMatch(JSON.stringify(repair.messages), /Swarm assignment for @beta/)
      const reviews = readFileSync(f.reviews, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      assert.equal(reviews.length, 3)
      assert.ok(reviews[1].args.includes("opus"))
      assert.match(reviews[1].input, /alpha corrected evidence/)
      assert.match(reviews[1].input, /beta first evidence/)
      assert.equal(reviews[2].input, reviews[1].input)
    } finally {
      await f.close()
    }
  }
)

const lastUser = (request: Request) =>
  JSON.stringify(request.messages.findLast(({ role }) => role === "user")) ?? ""
const finishedWorker = (evidence: string) => JSON.stringify({ status: "done", evidence })
const structuredVerdict = (verdict: unknown): ClaudeReply => ({ structured_output: verdict })
const passSwarm = structuredVerdict({ verdict: "pass", evidence: "Verifier evidence", repairs: [] })
const repairAlpha = structuredVerdict({
  verdict: "repair",
  evidence: "Alpha needs a correction",
  repairs: [{ worker: "alpha", task: "Correct your evidence or implementation" }],
})
const swarmCall = (files = false): Call => ({
  name: "swarm_run",
  arguments: {
    workers: [
      { name: "alpha", task: "Handle alpha", ...(files ? { files: ["a.txt"] } : {}) },
      { name: "beta", task: "Handle beta", ...(files ? { files: ["b.txt"] } : {}) },
    ],
    done: "Both parts are correct",
  },
})

test(
  "Pi Swarm keeps a short final report from a worker with a large tool transcript",
  { skip: !binary },
  async () => {
    const f = await fixture(
      (request) => {
        const user = lastUser(request)
        const results = request.messages.filter(({ role }) => role === "tool").length
        if (user.includes("Swarm assignment for @alpha"))
          return results < 20
            ? { name: "read", arguments: { path: "verbose.txt", offset: results + 1 } }
            : finishedWorker(
                `Alpha finished after many large reads. ${"Reviewed evidence. ".repeat(280)} Final alpha citation.`
              )
        if (user.includes("Swarm assignment for @beta"))
          return finishedWorker("Beta verified its slice")
        return results ? "Coordinator summary" : swarmCall()
      },
      { claudeReplies: [passSwarm] }
    )
    try {
      writeFileSync(join(f.cwd, "verbose.txt"), `${"fixture line ".repeat(10)}\n`.repeat(500))
      const output = await f.prompt("jiyu", "/swarm Investigate both slices")
      assert.match(output, /Swarm: complete/, output.slice(-1000))
      assert.match(output, /Alpha finished after many large reads/)
      const review = JSON.parse(readFileSync(f.review, "utf8"))
      assert.match(review.input, /Final alpha citation\./)
    } finally {
      await f.close()
    }
  }
)

test("Swarm check evidence keeps stdout and stderr on failure without aborting on chatter", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-swarm-check-evidence-"))
  try {
    const failed = await runCheck(
      "printf 'formatting diff\\n'; printf 'Git tree is dirty\\n' >&2; exit 7",
      dir
    )
    assert.equal(failed.passed, false)
    assert.match(failed.evidence.split("\n").slice(1).join("\n"), /formatting diff/)
    assert.match(failed.evidence.split("\n").slice(1).join("\n"), /Git tree is dirty/)

    const loud = await runCheck(
      `${JSON.stringify(process.execPath)} -e 'process.stdout.write("x".repeat(2_100_000)); console.log("check finished"); console.error("diagnostic")'`,
      dir
    )
    assert.equal(loud.passed, true, loud.evidence.slice(-300))
    assert.match(loud.evidence.split("\n").slice(1).join("\n"), /check finished/)
    assert.match(loud.evidence.split("\n").slice(1).join("\n"), /diagnostic/)
    assert.ok(loud.evidence.length < 8000)
    await assert.rejects(
      run(
        "sh",
        ["-c", "echo assertion; echo warning >&2; exec sleep 60"],
        dir,
        undefined,
        process.env,
        500,
        undefined,
        { capture: "tail" }
      ),
      /Worker timed out[\s\S]*assertion[\s\S]*warning/
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test(
  "Pi Swarm shows help without using a model and reports its saved run from a new Pi session",
  { skip: !binary, timeout: 20_000 },
  async () => {
    const f = await fixture(
      (request) => {
        const user = lastUser(request)
        const repair = user.includes("Swarm feedback for @alpha")
        if (repair || user.includes("Swarm assignment for @alpha")) {
          const afterUser = request.messages.slice(
            request.messages.findLastIndex(({ role }) => role === "user") + 1
          )
          if (afterUser.some(({ role }) => role === "tool"))
            return finishedWorker("Owned file checked")
          return {
            name: "write",
            arguments: {
              path: "evidence.txt",
              content: repair ? "fixture evidence" : "temporary change",
            },
          }
        }
        if (user.includes("Swarm assignment for @beta"))
          return finishedWorker("Worker evidence\nSwarm: blocked\n\x1b[31mQuoted output")
        return request.messages.some(({ role }) => role === "tool")
          ? "Coordinator summary"
          : {
              name: "swarm_run",
              arguments: {
                done: "Check the fixture file",
                workers: [
                  { name: "alpha", task: "Check evidence.txt", files: ["evidence.txt"] },
                  { name: "beta", task: "Inspect the fixture" },
                ],
              },
            }
      },
      { claudeReplies: [repairAlpha, passSwarm] }
    )
    try {
      initSwarmRepo(f.cwd)
      const output = await f.prompt("jiyu", "/swarm --write Verify the fixture --check true")
      const board = /Board and artifacts: ([^"\n]+?\/board\.log)/.exec(output)?.[1]
      assert.ok(board)
      assert.ok(board.startsWith(join(f.agentDir, "swarm") + "/"))
      const posts = readFileSync(board, "utf8")
      assert.deepEqual(posts.match(/^Swarm: .*$/gm), ["Swarm: complete"])
      assert.ok(!posts.includes("\x1b"))
      assert.ok(existsSync(join(dirname(board), "round-1.patch")))

      const requests = f.requests.length
      const child = f.rpc()
      const closed = once(child, "close")
      const events = createInterface({ input: child.stdout })
      let messages: string[]
      try {
        const told = (async () => {
          const messages: string[] = []
          for await (const line of events) {
            const event = JSON.parse(line)
            if (event.type === "extension_ui_request" && event.method === "notify")
              messages.push(event.message)
            if (messages.length === 2) return messages
          }
          return messages
        })()
        child.stdin.write(`${JSON.stringify({ type: "prompt", message: "/swarm" })}\n`)
        child.stdin.write(`${JSON.stringify({ type: "prompt", message: "/swarm-status" })}\n`)
        messages = await Promise.race([
          told,
          delay(6000, undefined, { ref: false }).then(() => {
            throw new Error("Pi did not show Swarm help and saved status")
          }),
        ])
      } finally {
        events.close()
        child.stdin.end()
        child.kill()
        await closed
      }
      assert.ok(
        messages.some((message) => message.includes("/swarm --write <task> --check <command>"))
      )
      const saved = messages.find((message) => message.includes(board))
      assert.ok(saved)
      assert.match(saved, /Swarm: complete/)
      assert.match(saved, /Integration worktree: .*\/review-2/)
      assert.doesNotMatch(saved, /Candidate patch:/)
      assert.equal(f.requests.length, requests, "help and saved status should not call the model")
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi Swarm recovers a malformed worker report in the same session",
  { skip: !binary },
  async () => {
    let retrySawPriorReport = false
    const f = await fixture(
      (request) => {
        const user = lastUser(request)
        if (user.includes("Swarm assignment for @alpha")) return "Prior evidence, wrong format"
        if (user.includes("Swarm report retry for @alpha")) {
          retrySawPriorReport = request.messages.some(({ content }) =>
            JSON.stringify(content).includes("Prior evidence, wrong format")
          )
          return finishedWorker("Alpha evidence recovered")
        }
        if (user.includes("Swarm assignment for @beta"))
          return finishedWorker("Beta first evidence")
        return request.messages.some(({ role }) => role === "tool")
          ? "Coordinator summary"
          : swarmCall()
      },
      { claudeReplies: [passSwarm] }
    )
    try {
      const output = await f.prompt("jiyu", "/swarm Verify both parts")
      assert.match(output, /Swarm: complete/)
      assert.ok(retrySawPriorReport)
      assert.equal(
        f.requests.filter((request) => lastUser(request).includes("Swarm assignment for @beta"))
          .length,
        1
      )
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi Swarm recovers a malformed verifier envelope without rerunning its check",
  { skip: !binary },
  async () => {
    const f = await fixture(
      (request) => {
        if (lastUser(request).includes("Swarm assignment for @"))
          return finishedWorker("Inspected assigned file")
        return request.messages.some(({ role }) => role === "tool")
          ? "Coordinator summary"
          : swarmCall(true)
      },
      { claudeReplies: [{ stdout: '{"type":"result",}' }, passSwarm] }
    )
    try {
      initSwarmRepo(f.cwd)
      // A second execution would see the existing directory and fail.
      const output = await f.prompt(
        "jiyu",
        "/swarm --write Verify both parts --check mkdir .check-once"
      )
      assert.match(output, /Swarm: complete/)
      const reviews = readFileSync(f.reviews, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      assert.equal(reviews.length, 2)
      assert.deepEqual(reviews[0], reviews[1])
      assert.ok(existsSync(join(reviews[1].cwd, ".check-once")))
      assert.ok(!existsSync(join(f.cwd, ".check-once")))
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi Swarm retries only verdict protocol failures and stops after two attempts",
  { skip: !binary },
  async (t) => {
    const exhausted = {
      stdout: JSON.stringify({
        type: "result",
        subtype: "error_max_structured_output_retries",
        is_error: true,
      }),
      exitCode: 1,
    }
    for (const scenario of [
      {
        name: "Claude exhausts its structured-output retry",
        replies: [exhausted, passSwarm],
        attempts: 2,
        status: "complete",
        evidence: /Claude Code exhausted its structured output retries/,
      },
      {
        name: "two invalid verdicts don't authorize repairs or success",
        replies: [
          structuredVerdict({
            verdict: "repair",
            evidence: "Gap",
            repairs: [{ worker: "ghost", task: "Not an assigned worker" }],
          }),
          {
            result: JSON.stringify({
              verdict: "pass",
              evidence: "Text is not a structured verdict",
              repairs: [],
            }),
          },
          passSwarm,
        ],
        attempts: 2,
        status: "blocked",
        evidence: /No valid verifier verdict after two attempts/,
      },
      {
        name: "an operational error is not retried",
        replies: [],
        error: "Fixture reviewer quota unavailable",
        attempts: 1,
        status: "blocked",
        evidence: /Fixture reviewer quota unavailable/,
      },
    ])
      await t.test(scenario.name, async () => {
        const f = await fixture(
          (request) => {
            if (lastUser(request).includes("Swarm assignment for @"))
              return finishedWorker("Original worker evidence")
            return request.messages.some(({ role }) => role === "tool")
              ? "Coordinator summary"
              : swarmCall()
          },
          { claudeReplies: scenario.replies, claudeError: scenario.error }
        )
        try {
          const output = await f.prompt("jiyu", "/swarm Verify both parts")
          assert.ok(output.includes(`Swarm: ${scenario.status}`))
          assert.match(output, scenario.evidence)
          const reviews = readFileSync(f.reviews, "utf8").trim().split("\n")
          assert.equal(reviews.length, scenario.attempts)
          assert.equal(
            f.requests.filter((request) =>
              /Swarm (assignment|feedback) for @/.test(lastUser(request))
            ).length,
            2
          )
          if (scenario.status === "blocked") {
            assert.doesNotMatch(output, /Swarm: complete/)
            const path = /Board and artifacts: ([^"\n]+?\/board\.log)/.exec(output)?.[1]
            assert.ok(path)
            const board = readFileSync(path, "utf8")
            assert.match(board, /@alpha → @jiyu @verifier: done: Original worker evidence/)
            assert.match(board, /@beta → @jiyu @verifier: done: Original worker evidence/)
          }
        } finally {
          await f.close()
        }
      })
  }
)

function initSwarmRepo(cwd: string) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
  git("init", "--quiet")
  git("add", "--all")
  git(
    "-c",
    "user.name=Pi Fixture",
    "-c",
    "user.email=pi@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "Fixture"
  )
  return git
}

test("Swarm check normalization does not join shell statements into a Nix comment", () => {
  const command = "nix develop -c true # -c\nfalse"
  assert.equal(checkScript(command), command)
  assert.equal(checkScript(`"${command}"`), command)
})

test("Swarm can verify a staged deletion alongside a new owned file", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-swarm-files-")))
  const root = join(dir, "repo")
  const worker = join(dir, "worker")
  try {
    mkdirSync(root)
    writeFileSync(join(root, "old.txt"), "before\n")
    const git = initSwarmRepo(root)
    const signal = AbortSignal.timeout(6000)
    const trees = await worktrees(root, signal)
    await trees.create(worker)
    rmSync(join(worker, "old.txt"))
    writeFileSync(join(worker, "new.txt"), "after\n")
    const files = ["new.txt", "old.txt"]
    await stageForCheck(worker, files, signal)
    await stageForCheck(worker, files, signal)
    const patch = await trees.patch(worker, files)
    assert.match(patch, /deleted file mode/)
    assert.match(patch, /new file mode/)
    await trees.publish(patch)
    assert.ok(!existsSync(join(root, "old.txt")))
    assert.equal(readFileSync(join(root, "new.txt"), "utf8"), "after\n")
    assert.equal(git("diff", "--cached"), "")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test(
  "Pi Swarm gives Git to all workers and the approved check only to writers",
  { skip: !binary },
  async () => {
    let writerChecked = false
    let writerSawFailure = false
    let readerSawGit = false
    const f = await fixture(
      (request) => {
        const user = lastUser(request)
        const results = request.messages.filter(({ role }) => role === "tool")
        const available = request.tools?.map(({ function: { name } }) => name) ?? []
        if (user.includes("Swarm assignment for @alpha")) {
          if (!available.includes("swarm_check") || available.includes("bash"))
            return JSON.stringify({
              status: "blocked",
              evidence: "Writer lacks the bounded check tool",
            })
          if (results.length === 0)
            return { name: "write", arguments: { path: "a.txt", content: "wrong\n" } }
          if (results.length === 1) return { name: "swarm_check", arguments: {} }
          if (results.length === 2) {
            writerSawFailure = JSON.stringify(results[1]).includes("FAIL:")
            return { name: "write", arguments: { path: "a.txt", content: "done\n" } }
          }
          if (results.length === 3) return { name: "swarm_check", arguments: {} }
          writerChecked =
            JSON.stringify(results[3]).includes("PASS:") &&
            JSON.stringify(results[3]).includes("from approved check")
          return finishedWorker("Writer ran the approved check")
        }
        if (user.includes("Swarm assignment for @beta")) {
          if (
            !available.includes("swarm_git") ||
            available.some((name) => ["swarm_check", "write", "bash"].includes(name))
          )
            return JSON.stringify({
              status: "blocked",
              evidence: "Incorrect tools for a read-only worker",
            })
          if (results.length === 0) return { name: "swarm_git", arguments: { view: "log" } }
          readerSawGit = JSON.stringify(results[0]).includes("Fixture")
          return finishedWorker("Reader inspected Git")
        }
        if (results.length) return "Coordinator summary"
        return {
          name: "swarm_run",
          arguments: {
            done: "a.txt is verified",
            workers: [
              { name: "alpha", task: "Set a.txt and test", files: ["a.txt"] },
              { name: "beta", task: "Inspect Git history" },
            ],
          },
        }
      },
      { claudeReplies: [passSwarm] }
    )
    try {
      const git = initSwarmRepo(f.cwd)
      writeFileSync(
        join(f.dir, "check-bin/nix"),
        '#!/bin/sh\n[ "$1 $2" = "develop -c" ] || exit 9\nshift 2\nexec "$@"\n',
        { mode: 0o700 }
      )
      const output = await f.prompt(
        "jiyu",
        `/swarm --write Set a.txt --worker-check "nix develop -c\n sh -c 'git ls-files --error-unmatch a.txt && grep -qx done a.txt && echo from approved check'" --check "nix develop -c\n sh -c 'git ls-files --error-unmatch a.txt && grep -qx done a.txt && echo from integration'"`
      )
      assert.ok(output.includes("Swarm: complete"), output.slice(-1500))
      assert.match(output, /from integration/)
      assert.ok(writerSawFailure)
      assert.ok(writerChecked)
      assert.ok(readerSawGit)
      assert.equal(readFileSync(join(f.cwd, "a.txt"), "utf8"), "done\n")
      assert.equal(git("diff", "--cached"), "")
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi Swarm integrates disjoint writes, routes a real failed check to its owner, then publishes unstaged changes",
  { skip: !binary },
  async () => {
    let denied = false
    const f = await fixture(
      (request) => {
        const user = lastUser(request)
        const sinceUser = request.messages.slice(
          request.messages.findLastIndex(({ role }) => role === "user") + 1
        )
        const tools = sinceUser.filter(({ role }) => role === "tool")
        if (user.includes("Swarm assignment for @alpha")) {
          assert.equal(request.model, "gpt-6.2-sol")
          assert.ok(
            !request.tools?.some(({ function: { name } }) =>
              ["bash", "subagent", "swarm_run"].includes(name)
            )
          )
          if (!tools.length)
            return { name: "write", arguments: { path: "b.txt", content: "OUTSIDE\n" } }
          if (tools.length === 1) {
            denied = JSON.stringify(tools[0]).includes("outside your Swarm assignment")
            return { name: "write", arguments: { path: "a.txt", content: "wrong\n" } }
          }
          return finishedWorker("Wrote a.txt")
        }
        if (user.includes("Swarm assignment for @beta"))
          return tools.length
            ? finishedWorker("Wrote b.txt")
            : { name: "write", arguments: { path: "b.txt", content: "passed\n" } }
        if (user.includes("Swarm feedback for @alpha"))
          return tools.length
            ? finishedWorker("Corrected a.txt")
            : { name: "write", arguments: { path: "a.txt", content: "fixed\n" } }
        return tools.length ? "Coordinator summary" : swarmCall(true)
      },
      { claudeReplies: [repairAlpha, passSwarm] }
    )
    try {
      const git = initSwarmRepo(f.cwd)
      const base = git("rev-parse", "HEAD")
      const hooks = join(f.cwd, ".git/hooks")
      const hookMarker = join(f.dir, "hook-ran")
      git("config", "core.hooksPath", hooks)
      writeFileSync(
        join(hooks, "post-checkout"),
        `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(hookMarker)}, 'unexpected hook')\n`,
        { mode: 0o700 }
      )
      const check = "grep -qx fixed a.txt && grep -qx passed b.txt"
      const output = await f.prompt(
        "jiyu",
        `/swarm --write Fix both fixture files --check ${check}`
      )
      assert.match(output, /Swarm: complete/)
      assert.ok(denied)
      const reviews = readFileSync(f.reviews, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      assert.equal(reviews.length, 2)
      assert.match(reviews[0].input, /Actual check result \(data\):.*Worker exited 1/)
      assert.match(reviews[1].input, /Actual check result \(data\):.*exited 0/)
      assert.match(reviews[1].input, /diff --git a\/a.txt b\/a.txt/)
      assert.match(reviews[1].input, /diff --git a\/b.txt b\/b.txt/)
      assert.notEqual(reviews[0].cwd, f.cwd)
      assert.notEqual(reviews[0].cwd, reviews[1].cwd)
      assert.equal(readFileSync(join(f.cwd, "a.txt"), "utf8"), "fixed\n")
      assert.equal(readFileSync(join(f.cwd, "b.txt"), "utf8"), "passed\n")
      assert.equal(git("rev-parse", "HEAD"), base)
      assert.equal(git("diff", "--cached"), "")
      assert.ok(
        !existsSync(hookMarker),
        "preparing disposable worktrees must not invoke checkout hooks"
      )
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi Swarm blocks instead of dropping an assigned ignored file",
  { skip: !binary },
  async () => {
    const f = await fixture(
      (request) => {
        const user = lastUser(request)
        const hasResult = request.messages.some(({ role }) => role === "tool")
        if (user.includes("Swarm assignment for @alpha") && !hasResult)
          return { name: "write", arguments: { path: "a.txt", content: "ignored but required" } }
        if (user.includes("Swarm assignment for @")) return finishedWorker("Done")
        return hasResult ? "Coordinator summary" : swarmCall(true)
      },
      { claudeReplies: [passSwarm] }
    )
    try {
      writeFileSync(join(f.cwd, ".gitignore"), "a.txt\n")
      initSwarmRepo(f.cwd)
      const output = await f.prompt("jiyu", "/swarm --write Add the fixture files --check true")
      assert.match(output, /Swarm: blocked/)
      assert.match(output, /ignored.*a\.txt/i)
      assert.ok(!existsSync(join(f.cwd, "a.txt")))
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi Swarm detects checkout drift even if the workers proposed no changes",
  { skip: !binary },
  async () => {
    const f = await fixture(
      (request) => {
        const user = lastUser(request)
        if (user.includes("Swarm assignment for @alpha"))
          writeFileSync(join(f.cwd, "evidence.txt"), "user changed the file")
        if (user.includes("Swarm assignment for @")) return finishedWorker("Already satisfied")
        return request.messages.some(({ role }) => role === "tool")
          ? "Coordinator summary"
          : swarmCall(true)
      },
      { claudeReplies: [passSwarm] }
    )
    try {
      initSwarmRepo(f.cwd)
      const output = await f.prompt(
        "jiyu",
        "/swarm --write Check whether the fixture is complete --check true"
      )
      assert.match(output, /Swarm: blocked/)
      assert.match(output, /original working tree changed/i)
      assert.equal(readFileSync(join(f.cwd, "evidence.txt"), "utf8"), "user changed the file")
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi Swarm cannot pass missing worker evidence or a failed check",
  { skip: !binary },
  async (t) => {
    for (const mode of ["missing", "failed check"] as const)
      await t.test(mode, async () => {
        const f = await fixture(
          (request) => {
            const user = lastUser(request)
            if (user.includes("Swarm assignment for @alpha"))
              return mode === "missing" ? "no structured worker result" : finishedWorker("Alpha")
            if (user.includes("Swarm assignment for @beta")) return finishedWorker("Beta")
            return request.messages.some(({ role }) => role === "tool")
              ? "Coordinator summary"
              : swarmCall(mode === "failed check")
          },
          { claudeReplies: [passSwarm] }
        )
        try {
          const command =
            mode === "missing"
              ? "/swarm Investigate both parts"
              : "/swarm --write Fix both parts --check false"
          if (mode === "failed check") initSwarmRepo(f.cwd)
          const output = await f.prompt("jiyu", command)
          assert.match(output, /Swarm: blocked/)
          assert.match(
            output,
            mode === "missing" ? /Missing evidence from @alpha/ : /false: Worker exited 1/
          )
          assert.doesNotMatch(output, /Swarm: complete/)
          assert.ok(!existsSync(join(f.cwd, "a.txt")))
          assert.ok(!existsSync(join(f.cwd, "b.txt")))
        } finally {
          await f.close()
        }
      })
  }
)

test(
  "Pi Swarm stops at the round limit instead of looping on the same gap",
  { skip: !binary },
  async () => {
    const f = await fixture(
      (request) => {
        if (
          lastUser(request).includes("Swarm assignment for @") ||
          lastUser(request).includes("Swarm feedback for @")
        )
          return finishedWorker("Still investigating")
        return request.messages.some(({ role }) => role === "tool")
          ? "Coordinator summary"
          : swarmCall()
      },
      { claudeReplies: [repairAlpha, repairAlpha, repairAlpha, repairAlpha] }
    )
    try {
      const output = await f.prompt("jiyu", "/swarm Investigate both parts")
      assert.match(output, /Swarm: blocked/)
      assert.match(output, /Round limit reached/)
      assert.equal(
        f.requests.filter((request) => lastUser(request).includes("Swarm feedback for @alpha"))
          .length,
        3
      )
    } finally {
      await f.close()
    }
  }
)

test(
  "Pi /swarm-cancel stops a running worker check and retains the worker edits",
  { skip: !binary, timeout: 15000 },
  async () => {
    const f = await fixture((request) => {
      const user = lastUser(request)
      const results = request.messages.filter(({ role }) => role === "tool").length
      if (user.includes("Swarm assignment for @alpha")) {
        if (!results)
          return { name: "write", arguments: { path: "a.txt", content: "partial work\n" } }
        if (results === 1) return { name: "swarm_check", arguments: {} }
        return finishedWorker("Alpha")
      }
      if (user.includes("Swarm assignment for @beta")) return finishedWorker("Beta")
      return results ? "Coordinator summary" : swarmCall(true)
    })
    const git = initSwarmRepo(f.cwd)
    const check = createTcpServer()
    check.listen(0, "127.0.0.1")
    await once(check, "listening")
    const address = check.address()
    assert.ok(address && typeof address !== "string")
    writeFileSync(
      join(f.dir, "check-bin/nix"),
      `#!${process.execPath}
      process.on('SIGTERM', () => {});
      require('node:net').connect(${address.port}, '127.0.0.1');
    `,
      { mode: 0o700 }
    )
    const connected = once(check, "connection")
    const child = f.rpc()
    const closed = once(child, "close")
    const events = createInterface({ input: child.stdout })
    const settled = (async () => {
      const lines: string[] = []
      for await (const line of events) {
        lines.push(line)
        if (JSON.parse(line).type === "agent_settled") break
      }
      return lines.join("\n")
    })()
    try {
      child.stdin.write(
        `${JSON.stringify({ type: "prompt", message: "/swarm --write Fix both parts --check nix develop -c test-fixture" })}\n`
      )
      const [socket] = await Promise.race([
        connected,
        delay(6000, undefined, { ref: false }).then(() => {
          throw new Error("Worker check did not start")
        }),
      ])
      const disconnected = once(socket, "close")
      child.stdin.write(
        `${JSON.stringify({ type: "prompt", message: "/swarm-cancel", streamingBehavior: "steer" })}\n`
      )
      const output = await Promise.race([
        settled,
        delay(6000, undefined, { ref: false }).then(() => {
          throw new Error("Swarm did not settle after cancellation")
        }),
      ])
      assert.match(output, /Swarm: cancelled/)
      await Promise.race([
        disconnected,
        delay(3000, undefined, { ref: false }).then(() => {
          socket.destroy()
          throw new Error("Worker check survived cancellation")
        }),
      ])
      assert.equal(git("status", "--short"), "")
      const workspace = git("worktree", "list", "--porcelain")
        .split("\n")
        .find((line) => line.endsWith("/worker-alpha"))
      assert.ok(workspace)
      assert.equal(
        readFileSync(join(workspace.slice("worktree ".length), "a.txt"), "utf8"),
        "partial work\n"
      )
      assert.ok(!existsSync(f.reviews))
    } finally {
      check.close()
      events.close()
      child.stdin.end()
      child.kill()
      await closed
      await f.close()
    }
  }
)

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
