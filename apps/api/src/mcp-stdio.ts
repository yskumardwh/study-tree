import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createStudyTreeMcp, httpApi } from "./mcp-server.ts";

/**
 * R6 step 6: the MCP server over stdio, started by the Claude desktop app (see docs/mcp.md). Study tree itself must
 * be running; STUDY_TREE_API says where (default http://127.0.0.1:4310). Stdout carries the protocol, so anything
 * else goes to stderr.
 */
const base = process.env.STUDY_TREE_API ?? `http://127.0.0.1:${process.env.API_PORT ?? 4310}`;
const server = createStudyTreeMcp(httpApi(base));
await server.connect(new StdioServerTransport());
console.error(`study tree MCP server: reading ${base}`);
