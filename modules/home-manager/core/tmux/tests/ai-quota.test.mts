import assert from "node:assert/strict"
import test from "node:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import {
  createClaudeCache,
  createQuotaCache,
  decodeQuota,
  formatQuota,
  formatCompactQuota,
  formatFullQuota,
  readQuota,
} from "../ai-quota.mts"

const weekly = { usedPercent: 19, windowDurationMins: 10080, resetsAt: 2000000000 }

test("bare quota command lists user commands without fetching or creating cache", () => {
  const root = mkdtempSync(join(tmpdir(), "cq-help-"))
  try {
    for (const args of [[], ["--help"], ["help"]]) {
      const result = spawnSync(process.execPath, [helper, ...args], {
        encoding: "utf8",
        timeout: 3000,
        env: {
          ...process.env,
          AI_QUOTA_CACHE_DIR: join(root, "cache"),
          AI_QUOTA_CODEX: "/nonexistent/codex",
          CLAUDE_CONFIG_DIR: join(root, "claude"),
        },
      })
      assert.equal(result.status, 0)
      assert.match(result.stdout, /ai-quota status/)
      assert.match(result.stdout, /ai-quota full/)
      assert.match(result.stdout, /"command": "ai-quota claude-statusline"/)
      assert.equal(existsSync(join(root, "cache")), false)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("Claude help and full distinguish an installed callback from missing setup", () => {
  const root = mkdtempSync(join(tmpdir(), "aq-claude-setup-"))
  const directory = join(root, "cache")
  const settings = join(root, "generated-settings.json")
  try {
    writeFileSync(
      settings,
      JSON.stringify({
        statusLine: { type: "command", command: "'/path to/bin/ai-quota' claude-statusline" },
      })
    )
    symlinkSync(settings, join(root, "settings.json"))
    const result = spawnSync(process.execPath, [helper, "help"], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: root, AI_QUOTA_CACHE_DIR: directory },
      encoding: "utf8",
      timeout: 3000,
    })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /No manual setup is needed/)
    assert.doesNotMatch(result.stdout, /merge this into/)
    const cache = createClaudeCache({ directory, claudeHome: root })
    assert.match(cache.full(), /callback is configured, but no current usage is cached/)
    assert.match(cache.full(), /first model response/)
    assert.equal(cache.status(), "")
    assert.equal(existsSync(directory), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("weekly quota in primary is displayed as percentage remaining", () => {
  assert.equal(
    formatQuota(decodeQuota({ rateLimits: { primary: weekly, secondary: null } })),
    "81% Codex Quota Remaining (weekly)"
  )
})

test("full quota shows each reset countdown and does not invent reset allowances", () => {
  const now = 1900000000000
  const windows = [
    { ...weekly, resetsAt: now / 1000 + 183840 },
    { ...short, resetsAt: now / 1000 + 1 },
  ]
  const output = formatFullQuota(windows, now)
  assert.match(output, /81% Codex Quota Remaining \(weekly\)/)
  assert.match(output, /Used: 19%/)
  assert.match(output, /Reset in: 2 days, 3 hours, 4 minutes/)
  assert.match(output, /Reset in: 0 days, 0 hours, 1 minute/)
  assert.match(output, /Next reset: .*UTC/)
  assert.match(output, /Manual resets remaining: unknown/)
  assert.match(formatFullQuota([{ ...weekly, resetsAt: now / 1000 - 1 }], now), /Reset in: due now/)
})

test("full timestamps use readable configured timezone across a date boundary", () => {
  const reset = Date.UTC(2026, 9, 13, 20, 45) / 1000
  const output = formatFullQuota(
    [{ ...weekly, resetsAt: reset }],
    reset * 1000 - 60000,
    "Asia/Dubai"
  )
  assert.match(output, /Next reset: Wed, 14 Oct 2026, 00:45 GMT\+4 \(Asia\/Dubai\)/)
  assert.match(output, /Reset in: 0 days, 0 hours, 1 minute/)
})

test("full view shares the status snapshot and refresh policy", async () => {
  const root = mkdtempSync(join(tmpdir(), "cq-full-"))
  const tokens: string[] = []
  const now = (weekly.resetsAt - 183840) * 1000
  const cache = createQuotaCache({
    directory: root,
    now: () => now,
    launch: (token) => tokens.push(token),
    readOptions: { command: process.execPath, prefixArgs: ["--input-type=module", "-e", server()] },
  })
  try {
    assert.match(cache.full(), /loading/i)
    await cache.refresh(tokens[0])
    assert.match(cache.full(), /Reset in: 2 days, 3 hours, 4 minutes/)
    assert.match(cache.full(), /Cached snapshot:/)
    assert.equal(cache.status(), "󰫇 81%")
    assert.equal(tokens.length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("full CLI displays cached quota details and rejects unknown commands", async () => {
  const root = mkdtempSync(join(tmpdir(), "cq-full-cli-"))
  const directory = join(root, "cache"),
    codexHome = join(root, "home")
  const cache = createQuotaCache({
    directory,
    codexHome,
    readOptions: { command: process.execPath, prefixArgs: ["--input-type=module", "-e", server()] },
  })
  try {
    await cache.refresh()
    const env = {
      ...process.env,
      AI_QUOTA_CACHE_DIR: directory,
      CODEX_HOME: codexHome,
      AI_QUOTA_CODEX: "/nonexistent/codex",
      AI_QUOTA_TIMEZONE: "Asia/Dubai",
    }
    const result = spawnSync(process.execPath, [helper, "full"], {
      env,
      encoding: "utf8",
      timeout: 3000,
    })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /81% Codex Quota Remaining \(weekly\)/)
    assert.match(result.stdout, /Next reset:/)
    assert.match(result.stdout, /Cached snapshot: .*GMT\+4 \(Asia\/Dubai\)/)
    assert.match(result.stdout, /Manual resets remaining: unknown/)
    assert.match(result.stdout, /Claude Code usage unavailable/)
    const invalid = spawnSync(process.execPath, [helper, "unknown"], {
      env,
      encoding: "utf8",
      timeout: 3000,
    })
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /Usage:/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const short = { usedPercent: 32, windowDurationMins: 300, resetsAt: 2000000100 }

test("compact quota uses each hexagon fill level from percentage remaining", () => {
  for (const [remaining, icon] of [
    [0, "󰫃"],
    [16, "󰫃"],
    [17, "󰫄"],
    [34, "󰫅"],
    [51, "󰫆"],
    [67, "󰫇"],
    [84, "󰫈"],
    [100, "󰫈"],
  ] as const) {
    assert.equal(
      formatCompactQuota([{ ...weekly, usedPercent: 100 - remaining }]),
      `${icon} ${remaining}%`
    )
  }
  assert.equal(
    formatCompactQuota([
      { ...weekly, usedPercent: 0 },
      { ...short, usedPercent: 75 },
    ]),
    "󰫄 25% | 󰫈 100%"
  )
})

test("compact status shows only an icon and percentages, shortest window first", () => {
  assert.equal(formatCompactQuota([weekly]), "󰫇 81%")
  assert.equal(formatCompactQuota([weekly, short]), "󰫇 68% | 󰫇 81%")
  assert.equal(formatCompactQuota([weekly, short], true), "68%/81%")
  assert.equal(formatCompactQuota([{ ...weekly, usedPercent: 100 }]), "󰫃 0%")
  assert.equal(formatCompactQuota([{ ...weekly, usedPercent: 0 }]), "󰫈 100%")
  assert.equal(formatCompactQuota([]), "󰘥")
  assert.match(formatFullQuota([weekly]), /81% Codex Quota Remaining \(weekly\)/)
})

test("either field can carry either window, including secondary-only weekly quota", () => {
  for (const [primary, secondary] of [
    [weekly, short],
    [short, weekly],
  ]) {
    assert.equal(
      formatQuota(decodeQuota({ rateLimits: { primary, secondary } })),
      "68% Codex Quota Remaining (5h) | 81% Codex Quota Remaining (weekly)"
    )
  }
  assert.equal(
    formatQuota(decodeQuota({ rateLimits: { primary: null, secondary: weekly } })),
    "81% Codex Quota Remaining (weekly)"
  )
  assert.equal(formatQuota(decodeQuota({ rateLimits: {} })), "CX:n/a")
})

test("only the codex bucket is selected, with legacy fallback only without a map", () => {
  const legacy = { primary: short }
  assert.equal(
    formatQuota(
      decodeQuota({ rateLimits: legacy, rateLimitsByLimitId: { codex: { primary: weekly } } })
    ),
    "81% Codex Quota Remaining (weekly)"
  )
  assert.equal(
    formatQuota(decodeQuota({ rateLimits: legacy, rateLimitsByLimitId: { other: legacy } })),
    "CX:n/a"
  )
  assert.equal(
    formatQuota(decodeQuota({ rateLimits: { limitId: "other", primary: short } })),
    "CX:n/a"
  )
  assert.equal(
    formatQuota(decodeQuota({ rateLimits: legacy, rateLimitsByLimitId: null })),
    "68% Codex Quota Remaining (5h)"
  )
})

test("valid unknown durations and percentage boundaries keep literal semantics", () => {
  assert.equal(
    formatQuota(
      decodeQuota({
        rateLimits: {
          primary: { ...short, usedPercent: 0 },
          secondary: { ...weekly, usedPercent: 100 },
        },
      })
    ),
    "100% Codex Quota Remaining (5h) | 0% Codex Quota Remaining (weekly)"
  )
  assert.equal(
    formatQuota(
      decodeQuota({
        rateLimits: { primary: { ...short, usedPercent: 19.6, windowDurationMins: 90 } },
      })
    ),
    "80% Codex Quota Remaining (90m)"
  )
  assert.equal(
    formatQuota(decodeQuota({ rateLimits: { primary: { ...weekly, usedPercent: 28 } } })),
    "72% Codex Quota Remaining (weekly)"
  )
  assert.equal(
    formatQuota(decodeQuota({ rateLimits: { primary: { ...weekly, usedPercent: 19.5 } } })),
    "81% Codex Quota Remaining (weekly)"
  )
})

test("malformed values cannot become tmux format or false quota numbers", () => {
  for (const field of ["usedPercent", "windowDurationMins", "resetsAt"]) {
    for (const value of ["#[fg=red]", NaN, Infinity, -1]) {
      assert.throws(
        () => decodeQuota({ rateLimits: { primary: { ...weekly, [field]: value } } }),
        /Invalid quota/
      )
    }
  }
  assert.throws(() => decodeQuota({ rateLimits: { primary: { ...weekly, usedPercent: 101 } } }))
  assert.throws(() => decodeQuota({ rateLimits: { primary: { ...weekly, resetsAt: 1.5 } } }))
})

function server(mode = "ok", resetCredits: unknown = null) {
  return `
    import {createInterface} from 'node:readline';
    const mode = ${JSON.stringify(mode)};
    if (mode === 'hang') setInterval(() => {}, 1000);
    const expected = ['initialize', 'initialized', 'account/rateLimits/read'];
    let index = 0;
    const send = x => process.stdout.write(JSON.stringify(x) + '\\n');
    createInterface({input: process.stdin}).on('line', line => {
      const m = JSON.parse(line);
      if (m.method !== expected[index++]) process.exit(42);
      if (m.method === 'initialize') {
        if (mode === 'hang') { process.on('SIGTERM', () => {}); return; }
        if (mode === 'oversize') { process.stdout.write('x'.repeat(70000)); return; }
        if (mode === 'invalid') { process.stdout.write('not-json\\n'); return; }
        send({id: 999, result: {}});
        send({method: 'unrelated', params: {}});
        send({id: m.id, result: {}});
      }
      if (m.method === 'account/rateLimits/read') {
        if (mode === 'auth') send({id:m.id, error:{code:401,message:'not authenticated secret-never-output'}});
        else if (mode === 'error') send({id:m.id, error:{code:-32000,message:'private-failure'}});
        else send({id:m.id,result:{rateLimits:{primary:${JSON.stringify(weekly)},secondary:null},rateLimitResetCredits:${JSON.stringify(resetCredits)},private:'never-persist'}});
      }
    });
  `
}

test("read-only quota response retains authoritative manual reset count, not detail-list length", async () => {
  for (const availableCount of [0, 1, 3]) {
    const result = await readQuota({
      command: process.execPath,
      prefixArgs: ["--input-type=module", "-e", server("ok", { availableCount, credits: [] })],
    })
    assert.deepEqual(result, { kind: "ok", windows: [weekly], resetCount: availableCount })
  }
})

test("missing or malformed manual reset count stays unknown without losing valid quota", async () => {
  for (const summary of [
    null,
    {},
    { availableCount: -1 },
    { availableCount: 1.5 },
    { availableCount: "1" },
    { availableCount: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.deepEqual(
      await readQuota({
        command: process.execPath,
        prefixArgs: ["--input-type=module", "-e", server("ok", summary)],
      }),
      { kind: "ok", windows: [weekly] }
    )
  }
})

test("manual reset counts survive cache reads and transient errors, but clear on missing data or auth loss", async () => {
  const root = mkdtempSync(join(tmpdir(), "cq-resets-"))
  const readOptions = {
    command: process.execPath,
    prefixArgs: [
      "--input-type=module",
      "-e",
      server("ok", { availableCount: 1, credits: [{ id: "credit-private" }] }),
    ],
  }
  const options = { directory: root, launch: () => {}, readOptions }
  const cache = createQuotaCache(options)
  try {
    await cache.refresh()
    assert.match(createQuotaCache(options).full(), /Manual resets remaining: 1/)
    assert.equal(cache.status(), "󰫇 81%")
    assert.doesNotMatch(readFileSync(join(cache.directory, "state.json"), "utf8"), /credit-private/)
    readOptions.prefixArgs[2] = server("error")
    await cache.refresh()
    assert.match(cache.full(), /Manual resets remaining: 1/)
    assert.match(cache.full(), /Snapshot: stale/)
    readOptions.prefixArgs[2] = server()
    await cache.refresh()
    assert.match(cache.full(), /Manual resets remaining: unknown/)
    readOptions.prefixArgs[2] = server("ok", { availableCount: 0 })
    await cache.refresh()
    assert.match(cache.full(), /Manual resets remaining: 0/)
    readOptions.prefixArgs[2] = server("auth")
    await cache.refresh()
    assert.equal(cache.full(), "Codex quota unavailable.")
    assert.doesNotMatch(readFileSync(join(cache.directory, "state.json"), "utf8"), /resetCount/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("app-server handshake reads quota without invoking a thread or model", async () => {
  const result = await readQuota({
    command: process.execPath,
    prefixArgs: ["--input-type=module", "-e", server()],
  })
  assert.deepEqual(result, { kind: "ok", windows: [weekly] })
})

test("protocol errors, oversized output and authentication failures are sanitized", async () => {
  for (const mode of ["auth", "error", "invalid", "oversize"]) {
    assert.deepEqual(
      await readQuota({
        command: process.execPath,
        prefixArgs: ["--input-type=module", "-e", server(mode)],
      }),
      { kind: mode === "auth" ? "auth" : "error" }
    )
  }
  assert.deepEqual(await readQuota({ command: "/nonexistent/ai-quota-test" }), {
    kind: "unavailable",
  })
})

test("timeout kills even a server that ignores SIGTERM", async () => {
  const start = Date.now()
  assert.deepEqual(
    await readQuota({
      command: process.execPath,
      prefixArgs: ["--input-type=module", "-e", server("hang")],
      timeoutMs: 150,
    }),
    { kind: "error" }
  )
  assert.ok(Date.now() - start < 3000)
})

test("cold status launches once and warm status reads private sanitized cache", async () => {
  const root = mkdtempSync(join(tmpdir(), "cq-"))
  const tokens: string[] = []
  const cache = createQuotaCache({
    directory: root,
    codexHome: join(root, "home"),
    launch: (token) => tokens.push(token),
    readOptions: { command: process.execPath, prefixArgs: ["--input-type=module", "-e", server()] },
  })
  try {
    assert.equal(cache.status(), "󰝲")
    assert.equal(cache.status(), "󰝲")
    assert.equal(tokens.length, 1)
    await cache.refresh(tokens[0])
    assert.equal(cache.status(), "󰫇 81%")
    assert.equal(tokens.length, 1)
    const raw = readFileSync(join(cache.directory, "state.json"), "utf8")
    assert.doesNotMatch(raw, /never-persist|private|account|token/i)
    assert.equal(statSync(cache.directory).mode & 0o777, 0o700)
    assert.equal(statSync(join(cache.directory, "state.json")).mode & 0o777, 0o600)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function cacheFixture() {
  const root = mkdtempSync(join(tmpdir(), "cq-"))
  const tokens: string[] = []
  let time = Date.now()
  const readOptions = {
    command: process.execPath,
    prefixArgs: ["--input-type=module", "-e", server()],
  }
  const cache = createQuotaCache({
    directory: root,
    codexHome: join(root, "home"),
    now: () => time,
    launch: (token) => tokens.push(token),
    readOptions,
  })
  return {
    root,
    tokens,
    cache,
    readOptions,
    advance: (ms: number) => {
      time += ms
    },
    time: () => time,
    close: () => rmSync(root, { recursive: true, force: true }),
  }
}

test("compact states use icons without hiding uncertainty while full remains readable", async () => {
  const f = cacheFixture()
  try {
    assert.equal(f.cache.status(), "󰝲")
    assert.match(f.cache.full(), /loading/i)
    await f.cache.refresh(f.tokens[0])
    assert.equal(f.cache.status(), "󰫇 81%")
    f.advance(300000)
    assert.equal(f.cache.status(), "󰫇 81% 󰅐")
    assert.equal(f.cache.status(true), "81% 󰅐")
    assert.match(f.cache.full(), /Snapshot: stale/)
    f.advance(600001)
    assert.equal(f.cache.status(), "󰘥")
    assert.equal(f.cache.full(), "Codex quota unavailable.")
  } finally {
    f.close()
  }
})

test("stale cache is qualified, failures retry at most once per minute and expire", async () => {
  const f = cacheFixture()
  try {
    f.cache.status()
    await f.cache.refresh(f.tokens[0])
    f.advance(300000)
    assert.equal(f.cache.status(), "󰫇 81% 󰅐")
    assert.equal(f.tokens.length, 2)
    f.readOptions.prefixArgs = ["--input-type=module", "-e", server("error")]
    await f.cache.refresh(f.tokens[1])
    f.advance(59000)
    assert.equal(f.cache.status(), "󰫇 81% 󰅐")
    assert.equal(f.tokens.length, 2)
    f.advance(1000)
    f.cache.status()
    assert.equal(f.tokens.length, 3)
    await f.cache.refresh(f.tokens[2])
    f.advance(600001)
    assert.equal(f.cache.status(), "󰘥")
  } finally {
    f.close()
  }
})

test("authentication loss clears percentages and missing CLI is negatively cached", async () => {
  const f = cacheFixture()
  try {
    f.cache.status()
    await f.cache.refresh(f.tokens[0])
    f.advance(300000)
    f.cache.status()
    f.readOptions.prefixArgs = ["--input-type=module", "-e", server("auth")]
    await f.cache.refresh(f.tokens[1])
    assert.equal(f.cache.status(), "󰘥")
    const state = readFileSync(join(f.cache.directory, "state.json"), "utf8")
    assert.doesNotMatch(state, /secret-never-output/)
    assert.deepEqual(JSON.parse(state).windows, [])
    f.advance(60000)
    f.cache.status()
    f.readOptions.command = "/nonexistent/ai-quota-test"
    await f.cache.refresh(f.tokens[2])
    assert.equal(f.cache.status(), "󰘥")
    assert.equal(f.tokens.length, 3)
  } finally {
    f.close()
  }
})

test("reset invalidates freshness without repeated successful polls of an expired window", async () => {
  const f = cacheFixture()
  try {
    const reset = Math.floor(f.time() / 1000) + 10
    f.readOptions.prefixArgs = [
      "--input-type=module",
      "-e",
      server().replace(JSON.stringify(weekly), JSON.stringify({ ...weekly, resetsAt: reset })),
    ]
    f.cache.status()
    await f.cache.refresh(f.tokens[0])
    f.advance(11000)
    assert.equal(f.cache.status(), "󰫇 81% 󰅐")
    await f.cache.refresh(f.tokens[1])
    assert.equal(f.cache.status(), "󰫇 81% 󰅐")
    assert.equal(f.tokens.length, 2)
  } finally {
    f.close()
  }
})

test("abandoned leases recover without allowing an old worker to publish", async () => {
  const f = cacheFixture()
  try {
    f.cache.status()
    f.advance(31000)
    f.cache.status()
    assert.equal(f.tokens.length, 2)
    await f.cache.refresh(f.tokens[0])
    assert.equal(existsSync(join(f.cache.directory, "state.json")), false)
    await f.cache.refresh(f.tokens[1])
    assert.equal(f.cache.status(), "󰫇 81%")
  } finally {
    f.close()
  }
})

test("corrupt cache and unsafe directory cannot expose arbitrary status text", () => {
  const f = cacheFixture()
  try {
    f.cache.status()
    writeFileSync(join(f.cache.directory, "state.json"), '{"windows":"#[fg=red]"}', { mode: 0o600 })
    assert.equal(f.cache.status(), "󰝲")
    const link = join(f.root, "link")
    symlinkSync(f.cache.directory, link)
    const unsafe = createQuotaCache({
      directory: link,
      launch: () => {
        throw new Error("should not launch")
      },
    })
    assert.equal(unsafe.status(), "󰘥")
  } finally {
    f.close()
  }
})

test("different Codex homes never reuse a snapshot and worker launch failure is bounded", () => {
  const f = cacheFixture()
  try {
    const other = createQuotaCache({
      directory: f.root,
      codexHome: join(f.root, "other"),
      launch: () => {
        throw new Error("private-spawn-error")
      },
    })
    assert.notEqual(other.directory, f.cache.directory)
    assert.equal(other.status(), "󰘥")
    assert.equal(other.status(), "󰘥")
    assert.equal(existsSync(join(other.directory, "lock.json")), false)
    assert.doesNotMatch(
      readFileSync(join(other.directory, "state.json"), "utf8"),
      /private-spawn-error/
    )
  } finally {
    f.close()
  }
})

const helper = fileURLToPath(new URL("../ai-quota.mts", import.meta.url))

function claudePayload(now: number) {
  return {
    workspace: { current_dir: "/private/not-for-cache" },
    rate_limits: {
      five_hour: {
        used_percentage: 23.5,
        resets_at: Math.floor(now / 1000) + 600,
        other: "private",
      },
      seven_day: { used_percentage: 41.2, resets_at: Math.floor(now / 1000) + 86400 },
      spend_limit: { used_percentage: 100, resets_at: Math.floor(now / 1000) + 600 },
    },
  }
}

test("Claude keeps only supported percentages, marks old observations and expires windows independently", () => {
  const directory = mkdtempSync(join(tmpdir(), "aq-claude-"))
  const time = 1900000000000
  let now = time
  const cache = createClaudeCache({
    directory,
    claudeHome: join(directory, "profile"),
    now: () => now,
  })
  try {
    cache.record({ context_window: { used_percentage: 5 } })
    assert.equal(cache.status(), "")
    assert.deepEqual(readdirSync(directory), [])
    cache.record(claudePayload(time))
    assert.equal(cache.status(), "59%")
    assert.match(cache.full(), /5h: 23\.5% used; resets /)
    assert.match(cache.full(), /7d: 41\.2% used; resets /)
    const [profile] = readdirSync(directory)
    const file = join(directory, profile, "usage.json")
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(join(directory, profile)).mode & 0o777, 0o700)
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      observedAt: time,
      rate_limits: {
        five_hour: { used_percentage: 23.5, resets_at: time / 1000 + 600 },
        seven_day: { used_percentage: 41.2, resets_at: time / 1000 + 86400 },
      },
    })
    assert.equal(
      createClaudeCache({
        directory,
        claudeHome: join(directory, "other"),
        now: () => now,
      }).status(),
      ""
    )
    cache.record({
      rate_limits: { five_hour: { used_percentage: 101, resets_at: time / 1000 + 1 } },
    })
    now += 300_000
    assert.equal(cache.status(), "59% 󰅐")
    assert.match(cache.full(), /Snapshot: stale/)
    now = time + 600_000
    assert.equal(cache.status(), "59% 󰅐")
    now = time + 86_400_000
    assert.equal(cache.status(), "")
    assert.match(cache.full(), /Claude Code usage unavailable/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("Claude callback is silent and leaves the cache empty for missing, malformed or oversized input", () => {
  const root = mkdtempSync(join(tmpdir(), "aq-claude-input-"))
  const env = {
    ...process.env,
    AI_QUOTA_CACHE_DIR: join(root, "cache"),
    AI_QUOTA_CODEX: "/nonexistent/codex",
    CLAUDE_CONFIG_DIR: join(root, "claude"),
  }
  try {
    for (const input of [
      "",
      "{",
      '{"rate_limits":null}',
      JSON.stringify({
        ...claudePayload(Date.now()),
        extra: "x".repeat(65536),
      }),
    ]) {
      const result = spawnSync(process.execPath, [helper, "claude-statusline"], {
        env,
        input,
        encoding: "utf8",
        timeout: 3000,
      })
      assert.equal(result.status, 0)
      assert.equal(result.stdout, "")
      assert.equal(result.stderr, "")
      assert.equal(existsSync(env.AI_QUOTA_CACHE_DIR), false)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("concurrent CLI status calls detach one bounded refresh and reuse its snapshot", async () => {
  const root = mkdtempSync(join(tmpdir(), "cq-"))
  const fake = join(root, "codex.mjs"),
    count = join(root, "reads")
  writeFileSync(
    fake,
    `#!${process.execPath}\nimport {appendFileSync} from 'node:fs';\n${server().replace("if (m.method === 'initialize') {", "if (m.method === 'initialize') { appendFileSync(process.env.CQ_COUNT, '1\\n');")}`,
    { mode: 0o700 }
  )
  const env = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, "home"),
    AI_QUOTA_CACHE_DIR: join(root, "cache"),
    AI_QUOTA_CODEX: fake,
    CQ_COUNT: count,
  }
  const status = () =>
    execFileSync(process.execPath, [helper, "status"], {
      env,
      encoding: "utf8",
      timeout: 2000,
    }).trim()
  try {
    await Promise.all(
      Array.from(
        { length: 8 },
        () =>
          new Promise<void>((resolve, reject) => {
            const child = spawn(process.execPath, [helper, "status"], {
              env,
              stdio: ["ignore", "pipe", "pipe"],
            })
            let output = "",
              error = ""
            child.stdout.on("data", (data) => {
              output += data
            })
            child.stderr.on("data", (data) => {
              error += data
            })
            child.on("error", reject)
            child.on("close", (code) => {
              try {
                assert.equal(code, 0)
                assert.equal(error, "")
                assert.match(output.trim(), /^(󰝲|󰫇 81%)$/u)
                resolve()
              } catch (error) {
                reject(error)
              }
            })
          })
      )
    )
    const deadline = Date.now() + 10000
    let output = status()
    while (output !== "󰫇 81%" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      output = status()
    }
    assert.equal(output, "󰫇 81%")
    assert.equal(readFileSync(count, "utf8"), "1\n")
    assert.equal(status(), "󰫇 81%")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("isolated tmux toggles both quotas without hiding attention and preserves choice on reload", async () => {
  const root = mkdtempSync(join(tmpdir(), "cq-")),
    socket = join(root, "tmux")
  const fake = join(root, "codex.mjs"),
    config = join(root, "tmux.conf")
  writeFileSync(fake, `#!${process.execPath}\n${server()}`, { mode: 0o700 })
  const env = {
    ...process.env,
    HOME: root,
    TMUX: "",
    TMUX_PANE: "",
    CODEX_HOME: join(root, "home"),
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    AI_QUOTA_CACHE_DIR: join(root, "cache"),
    AI_QUOTA_CODEX: fake,
  }
  const packagePath = process.env.AI_QUOTA_TEST_HELPER
  const quotaCommand = packagePath
    ? `${packagePath} status`
    : `${process.execPath} ${helper} status`
  const source =
    process.env.AI_QUOTA_TEST_CONFIG || fileURLToPath(new URL("../.tmux.conf", import.meta.url))
  const text = readFileSync(source, "utf8")
  writeFileSync(config, packagePath ? text : text.replace("ai-quota status", quotaCommand))
  const tmux = (...args: string[]) =>
    execFileSync("tmux", ["-S", socket, ...args], { env, encoding: "utf8", timeout: 3000 }).trim()
  let client: ReturnType<typeof spawn> | undefined
  try {
    tmux("-f", "/dev/null", "new-session", "-d", "-s", "quota", "sleep 60")
    const paneNumbers = tmux("list-keys", "-T", "prefix", "q")
    client = spawn("tmux", ["-S", socket, "-C", "attach-session", "-t", "quota"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    })
    let buffer = ""
    const replies: ((value: string) => void)[] = []
    client.stdout?.on("data", (data) => {
      buffer += data.toString()
      while (buffer.includes("\n")) {
        const newline = buffer.indexOf("\n"),
          line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.startsWith("CQ_RESULT:")) replies.shift()?.(line.slice("CQ_RESULT:".length))
      }
    })
    client.stderr?.resume()
    for (let tries = 0; !tmux("list-clients") && tries < 50; tries++)
      await new Promise((resolve) => setTimeout(resolve, 20))
    tmux("source-file", config)
    assert.equal(tmux("show-option", "-gqv", "@ai_quota_visible"), "1")
    assert.equal(tmux("list-keys", "-T", "prefix", "q"), paneNumbers)
    if (packagePath)
      assert.ok(tmux("show-option", "-gv", "status-right").includes(`${packagePath} status`))
    assert.ok(tmux("list-clients"))
    // Format jobs belong to the command client, not display-message's -c target.
    const output = () =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Control client did not reply")), 3000)
        replies.push((value) => {
          clearTimeout(timer)
          resolve(value)
        })
        client?.stdin?.write("display-message -p 'CQ_RESULT:#{E:status-right}'\n")
      })
    const toggle = () => {
      const binding = tmux("list-keys", "-T", "prefix", "Q")
      const command = binding.replace(/^bind-key\s+-T\s+prefix\s+Q\s+/, "")
      assert.match(command, /^if-shell /)
      client?.stdin?.write(command + "\n")
    }
    toggle()
    assert.equal(await output(), "")
    tmux("source-file", config)
    assert.equal(tmux("show-option", "-gv", "@ai_quota_visible"), "0")
    assert.equal(await output(), "")
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(existsSync(join(root, "cache")), false)
    const record = spawnSync(
      packagePath || process.execPath,
      [...(packagePath ? [] : [helper]), "claude-statusline"],
      { env, input: JSON.stringify(claudePayload(Date.now())), encoding: "utf8", timeout: 3000 }
    )
    assert.equal(record.status, 0)
    assert.equal(record.stdout, "")
    assert.equal(record.stderr, "")
    toggle()
    const deadline = Date.now() + 10000
    let value = await output()
    while (!value.includes("81%") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      value = await output()
    }
    const quotas = "81% · 59%"
    assert.equal(value, quotas)
    tmux("set-option", "-g", "@opencode_terminal_attention", "2")
    const attention = "#[fg=#FF95B5,bold]AI:2#[default]"
    assert.equal(await output(), `${quotas} ${attention}`)
    toggle()
    assert.equal(await output(), attention)
    tmux("rename-window", "kept-name")
    tmux("source-file", config)
    assert.equal(await output(), attention)
    assert.equal(tmux("show-option", "-gv", "@ai_quota_visible"), "0")
    toggle()
    assert.equal(await output(), `${quotas} ${attention}`)
    tmux("source-file", config)
    assert.equal(tmux("show-option", "-gv", "@ai_quota_visible"), "1")
    assert.equal(tmux("display-message", "-p", "#{window_name}"), "kept-name")
    assert.equal(tmux("show-option", "-gv", "pane-border-status"), "off")
  } finally {
    client?.stdin?.end("detach-client\n")
    client?.kill()
    try {
      tmux("kill-server")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})
