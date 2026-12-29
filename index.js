#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { readConfig } from './lib/config.js';
import { ShopifyClient } from './lib/shopify.js';
import { runOnStores, withStoreArgument } from './lib/stores.js';
import { TOOLS } from './lib/tools.js';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export class ShopifyMCPServer {
	// Either one client, or several named stores: [{ name, client }].
	constructor({ client, stores }) {
		this.client = client;
		this.stores = stores;
		this.server = new Server({ name: 'mcp-shopify', version }, { capabilities: { tools: {} } });
		this.server.onerror = (error) => console.error('[MCP Error]', error.message);

		const names = stores && stores.map((s) => s.name);
		const offered = names ? TOOLS.map((tool) => withStoreArgument(tool, names)) : TOOLS;

		this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
			tools: offered.map(({ name, description, inputSchema }) => ({
				name,
				description,
				inputSchema,
				annotations: { readOnlyHint: true },
			})),
		}));

		this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
			const { name, arguments: args = {} } = request.params;
			try {
				const tool = TOOLS.find((t) => t.name === name);
				if (!tool) throw new Error(`Unknown tool: ${name}`);
				if (!this.stores) return { content: [{ type: 'text', text: await tool.run(this.client, args) }] };
				const { text, failed } = await runOnStores(this.stores, tool, args);
				return { content: [{ type: 'text', text }], ...(failed ? { isError: true } : {}) };
			} catch (error) {
				return { content: [{ type: 'text', text: `Error: ${error.message}` }], isError: true };
			}
		});
	}

	async run() {
		await this.server.connect(new StdioServerTransport());
		console.error('MCP Shopify server running on stdio');
	}
}

export async function main() {
	let settings;
	try {
		settings = readConfig();
	} catch (error) {
		console.error(`Error: ${error.message}`);
		process.exit(1);
	}
	for (const warning of settings.warnings) console.error(warning);
	const server = new ShopifyMCPServer(
		settings.stores
			? { stores: settings.stores.map(({ name, config }) => ({ name, client: new ShopifyClient(config) })) }
			: { client: new ShopifyClient(settings.config) }
	);
	process.on('SIGINT', async () => {
		await server.server.close();
		process.exit(0);
	});
	await server.run();
}

// Resolved as Node resolves it, so "node .", "node index", a symlink or a path with a space all start.
function runDirectly() {
	try {
		return createRequire(import.meta.url).resolve(process.argv[1]) === fileURLToPath(import.meta.url);
	} catch {
		return false;
	}
}

if (runDirectly()) main();

export default ShopifyMCPServer;
