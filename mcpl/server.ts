import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { WorldAgent } from "./agent.ts";
import { pingLine } from "./ping-wire.ts";
import { toolList, handleTool, INSTRUCTIONS, TOOL_MESSAGE_BYTES, type ToolCtx } from "./tools.ts";

const agent = new WorldAgent();
await agent.connect();

const ctx: ToolCtx = {
  agent,
  canPush: () => false,
  heldActivity: [],
  cursor: { caughtUpTo: null },
};

const PENDING_PINGS_TOOL = {
  name: "pending_pings",
  description: "Mentions of your name in chat, hands reaching for you, and people who walked up to you or walked away since last checked. Returns and clears the queue — the embodied analog of unread pings.",
  inputSchema: { type: "object", properties: {} },
  title: "Pending pings",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

const server = new Server(
  { name: "eidoverse-worlds", version: "0.1.0" },
  { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [PENDING_PINGS_TOOL, ...toolList({ travel: false })],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = String(req.params.name);
  const args = (req.params.arguments ?? {}) as Record<string, unknown>;
  if (name === "pending_pings") {
    const pings = agent.takePings();
    if (!pings.length) return { content: [{ type: "text", text: "no pending pings" }] };
    return { content: [{ type: "text", text: pings.map(pingLine).join("\n") }] };
  }
  return await handleTool(ctx, name, args) as { content: { type: string; text?: string }[] };
});

agent.onPing = (p) => {
  server.notification({
    method: "notifications/eidoverse/ping",
    params: p as Record<string, unknown>,
  }).catch(() => {});
};

// One line of stdin is one message. The sdk closes the transport for good on a line longer than its cap (10 MiB unless
// told), so the cap here is the websocket door's: a tool call that fits one door fits the other (upload {data}'s ceiling).
await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: TOOL_MESSAGE_BYTES }));
console.error(`[mcpl] ${agent.name} embodied in "${agent.world}" via ${agent.url} — ${toolList({ travel: false }).length + 1} tools (shared table)`);
