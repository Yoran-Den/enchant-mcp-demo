#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createClientFromEnv } from "./enchant.js";
import { createServer } from "./tools.js";

const server = createServer(createClientFromEnv());
const transport = new StdioServerTransport();
await server.connect(transport);
