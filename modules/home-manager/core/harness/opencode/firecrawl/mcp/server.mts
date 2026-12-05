import { createFirecrawlMcpServer } from "firecrawl-mcp/server"

const apiUrl = process.env.FIRECRAWL_API_URL
if (!apiUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(apiUrl)) {
  throw new Error("Firecrawl MCP requires a local Firecrawl API address")
}

const tools = new Set([
  "firecrawl_scrape",
  "firecrawl_map",
  "firecrawl_crawl",
  "firecrawl_check_crawl_status",
])
const server = createFirecrawlMcpServer({
  apiUrl,
  safeMode: true,
  librarySkills: false,
  unstable_hooks: {
    instructions: "Read public pages with the local Firecrawl API. Keep crawls small and scoped.",
    toolFilter: (name) => tools.has(name),
  },
})
await server.start({ transportType: "stdio" })
