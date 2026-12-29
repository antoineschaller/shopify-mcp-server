// Behaviour tests against a made-up Shopify. No network, no store, no real token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { ShopifyMCPServer } from '../index.js';
import { readConfig } from '../lib/config.js';
import { ShopifyClient } from '../lib/shopify.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const money = (amount) => ({ shopMoney: { amount, currencyCode: 'CHF' } });
const page = (nodes, endCursor = null) => ({ nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } });

function reply(body, { status = 200, headers = {} } = {}) {
	return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

// A fake fetch: each call takes the next answer; every request is recorded.
function fakeFetch(...answers) {
	const calls = [];
	const fetch = async (url, init) => {
		const body = init.body && init.body.startsWith('{') ? JSON.parse(init.body) : init.body;
		calls.push({ url, headers: init.headers, body });
		const next = answers.length > 1 ? answers.shift() : answers[0];
		return typeof next === 'function' ? next({ url, body }) : next.clone();
	};
	return { fetch, calls };
}

async function connect(fetch, config = { domain: 'fake.myshopify.com', accessToken: 'shpat_fake' }) {
	const sleeps = [];
	const shopify = new ShopifyClient(config, { fetch, sleep: async (ms) => sleeps.push(ms), log: () => {} });
	const server = new ShopifyMCPServer({ client: shopify });
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'test', version: '1' });
	await Promise.all([server.server.connect(a), client.connect(b)]);
	const call = async (name, args = {}) => {
		const result = await client.callTool({ name, arguments: args });
		return { text: result.content[0].text, isError: result.isError === true };
	};
	return { client, call, sleeps };
}

test('a token is never sent to a host that is not a myshopify.com store', () => {
	for (const domain of ['evil.example.com', 'a.myshopify.com.evil.com', 'a.myshopify.com/x', 'x@evil.com']) {
		assert.throws(() => readConfig({ SHOPIFY_ACCESS_TOKEN: 't', SHOPIFY_DOMAIN: domain }, []), /myshopify\.com/, domain);
	}
	const { config } = readConfig({ SHOPIFY_ACCESS_TOKEN: 't', SHOPIFY_DOMAIN: 'https://A-1.myshopify.com/' }, []);
	assert.equal(config.domain, 'a-1.myshopify.com');
});

test('a token passed on the command line still works and warns', () => {
	const { config, warnings } = readConfig({}, ['--accessToken=ab=cd', '--domain=a.myshopify.com']);
	assert.equal(config.accessToken, 'ab=cd');
	assert.match(warnings.join(' '), /process list/);
	assert.ok(!warnings.join(' ').includes('ab=cd'));
});

test('an id that is a path or another kind of record is refused before any request', async () => {
	const { fetch, calls } = fakeFetch(reply({ data: {} }));
	const { call } = await connect(fetch);
	for (const product_id of ['../../shop', '1/metafields', 'gid://shopify/Order/1', '']) {
		const r = await call('get_product', { product_id });
		assert.equal(r.isError, true, product_id);
	}
	assert.equal(calls.length, 0);
});

test('every request goes to the 2026-10 GraphQL Admin API with the token in a header only', async () => {
	const { fetch, calls } = fakeFetch(reply({ data: { products: page([]) } }));
	const { call } = await connect(fetch);
	await call('list_products', { vendor: 'A" OR status:draft', limit: 9999 });
	assert.equal(calls[0].url, 'https://fake.myshopify.com/admin/api/2026-10/graphql.json');
	assert.equal(calls[0].headers['X-Shopify-Access-Token'], 'shpat_fake');
	assert.equal(calls[0].body.variables.query, 'vendor:"A\\" OR status:draft"');
	assert.equal(calls[0].body.variables.first, 200);
});

test('a list says when there is more and passes the cursor back', async () => {
	const product = { id: 'gid://shopify/Product/7', title: 'Mug', status: 'ACTIVE', productType: '', vendor: 'V', variantsCount: { count: 1 }, priceRangeV2: { minVariantPrice: { amount: '9.50', currencyCode: 'CHF' } } };
	const { fetch, calls } = fakeFetch(reply({ data: { products: page([product], 'CUR1') } }));
	const { call } = await connect(fetch);
	const r = await call('list_products', { after: 'CUR0' });
	assert.equal(calls[0].body.variables.after, 'CUR0');
	assert.match(r.text, /Mug \(ID: 7\)/);
	assert.match(r.text, /9\.50 CHF/);
	assert.match(r.text, /after: "CUR1"/);
});

test('a throttled answer and a 429 are waited out, not reported', async () => {
	const throttled = reply({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }], extensions: { cost: { requestedQueryCost: 300, throttleStatus: { currentlyAvailable: 100, restoreRate: 50 } } } });
	const { fetch, calls } = fakeFetch(reply('slow down', { status: 429, headers: { 'Retry-After': '3' } }), throttled, reply({ data: { locations: page([]) } }));
	const { call, sleeps } = await connect(fetch);
	const r = await call('get_locations');
	assert.equal(r.isError, false, r.text);
	assert.equal(calls.length, 3);
	assert.deepEqual(sleeps, [3000, 4000]);
});

test('throttling that never ends stops with an error', async () => {
	const { fetch, calls } = fakeFetch(reply('no', { status: 429 }));
	const { call } = await connect(fetch);
	const r = await call('get_locations');
	assert.equal(r.isError, true);
	assert.equal(calls.length, 5);
});

test('errors are flagged as errors and never carry the token', async () => {
	const { fetch } = fakeFetch(reply('bad token shpat_fake', { status: 403 }));
	const { call } = await connect(fetch);
	const r = await call('get_shop_info');
	assert.equal(r.isError, true);
	assert.match(r.text, /403/);
	assert.ok(!r.text.includes('shpat_fake'), r.text);
});

test('client credentials get a token, reuse it, and renew it once on 401', async () => {
	let issued = 0;
	let rejected = false;
	const answer = ({ url }) => {
		if (url.endsWith('/admin/oauth/access_token')) return reply({ access_token: `tok${++issued}`, expires_in: 86399 });
		if (issued === 1 && rejected) return reply('expired', { status: 401 });
		return reply({ data: { locations: page([]) } });
	};
	const { fetch, calls } = fakeFetch(answer);
	const { call } = await connect(fetch, { domain: 'fake.myshopify.com', clientId: 'id', clientSecret: 'sec' });
	await call('get_locations');
	await call('get_locations');
	assert.equal(issued, 1);
	rejected = true;
	const r = await call('get_locations');
	assert.equal(r.isError, false, r.text);
	assert.equal(issued, 2);
	assert.equal(calls.at(-1).headers['X-Shopify-Access-Token'], 'tok2');
	assert.equal(calls[0].body, 'grant_type=client_credentials&client_id=id&client_secret=sec');
});

const order = (n, total, extra = {}) => ({
	id: `gid://shopify/Order/${n}`,
	createdAt: '2026-12-01T10:00:00Z',
	displayFinancialStatus: 'PAID',
	test: false,
	totalPriceSet: money(total),
	lineItems: page([{ title: 'Mug', variantTitle: null, sku: 'M', quantity: 2, product: { id: 'gid://shopify/Product/7' }, originalUnitPriceSet: money('0.10') }]),
	...extra,
});

test('the sales summary reads every page and adds money exactly', async () => {
	const { fetch, calls } = fakeFetch(
		reply({ data: { orders: page([order(1, '0.10'), order(2, '99.00', { test: true })], 'C1') } }),
		reply({ data: { orders: page([order(3, '0.20'), order(4, '50.00', { displayFinancialStatus: 'PENDING' })]) } }),
	);
	const { call } = await connect(fetch);
	const r = await call('get_sales_summary', { date_from: '2026-12-01' });
	assert.equal(r.isError, false, r.text);
	assert.equal(calls[1].body.variables.after, 'C1');
	assert.match(r.text, /Total Revenue: 0\.30 CHF/);
	assert.match(r.text, /Total Orders: 2/);
	assert.match(r.text, /Total Items Sold: 4/);
	assert.match(r.text, /Average Order Value: 0\.15 CHF/);
});

test('best sellers reads the remaining line items of a long order', async () => {
	const first = order(1, '1.00', { lineItems: page([{ title: 'Mug', quantity: 1, product: { id: 'gid://shopify/Product/7' }, originalUnitPriceSet: money('1.00') }], 'L1') });
	const { fetch } = fakeFetch(
		reply({ data: { orders: page([first]) } }),
		reply({ data: { order: { lineItems: page([{ title: 'Cap', quantity: 5, product: { id: 'gid://shopify/Product/8' }, originalUnitPriceSet: money('2.00') }]) } } }),
	);
	const { call } = await connect(fetch);
	const r = await call('get_best_sellers');
	assert.match(r.text, /1\. Cap\n\s+Quantity: 5 units/);
	assert.match(r.text, /Total items sold in period: 6/);
});

test('a report that stops at its page limit says the totals are partial', async () => {
	const { fetch } = fakeFetch(reply({ data: { orders: page([order(1, '1.00')], 'MORE') } }));
	const { call } = await connect(fetch);
	const r = await call('get_sales_summary');
	assert.match(r.text, /PARTIAL/);
});

test('every listed tool answers a made-up store without crashing', async () => {
	const node = { id: 'gid://shopify/Product/1', title: 'T' };
	const rich = {
		...node,
		variants: page([]), lineItems: page([]), orders: page([]), metafields: page([]), transactions: [], products: page([]),
		inventoryLevels: page([]), tags: [], totalPriceSet: money('1.00'),
		codeDiscount: null, discount: { __typename: 'DiscountCodeBasic', title: 'D', codes: page([]) },
	};
	const data = {
		products: page([]), product: rich, productVariants: page([]), location: rich, locations: page([]),
		orders: page([]), order: rich, customers: page([]), customer: rich, collections: page([]), collection: rich,
		discountNodes: page([]), discountNode: rich, deliveryProfiles: page([]),
		shop: { name: 'S', currencyCode: 'CHF', fulfillmentServices: [] },
	};
	const { fetch } = fakeFetch(reply({ data }));
	const { client, call } = await connect(fetch);
	const { tools } = await client.listTools();
	assert.equal(tools.length, 23);
	for (const tool of tools) {
		assert.equal(tool.annotations.readOnlyHint, true, tool.name);
		const args = Object.fromEntries((tool.inputSchema.required || []).map((k) => [k, '1']));
		const r = await call(tool.name, args);
		assert.equal(r.isError, false, `${tool.name}: ${r.text}`);
	}
});

test('the README lists exactly the tools the server has', async () => {
	const { client } = await connect(async () => reply({}));
	const { tools } = await client.listTools();
	const { readFileSync } = await import('node:fs');
	for (const [file, pattern] of [['README.md', /^- `([a-z_]+)`$/gm], ['TOOLS.md', /^### `([a-z_]+)`/gm]]) {
		const listed = [...readFileSync(join(root, file), 'utf8').matchAll(pattern)].map((m) => m[1]);
		assert.deepEqual(listed.sort(), tools.map((t) => t.name).sort(), file);
	}
});

test('the server starts from a folder whose name has a space, and through the bin symlink', () => {
	const dir = mkdtempSync(join(tmpdir(), 'mcp shopify '));
	try {
		for (const f of ['index.js', 'lib', 'bin', 'package.json']) cpSync(join(root, f), join(dir, f), { recursive: true });
		symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
		mkdirSync(join(dir, 'links'));
		symlinkSync(join(dir, 'bin', 'shopify-mcp-server.js'), join(dir, 'links', 'mcp-shopify'));
		const env = { PATH: process.env.PATH, SHOPIFY_ACCESS_TOKEN: 'x', SHOPIFY_DOMAIN: 'y.myshopify.com' };
		for (const entry of ['index.js', 'links/mcp-shopify', 'index', '.']) {
			const out = spawnSync(process.execPath, [join(dir, entry)], { env, input: '', encoding: 'utf8', timeout: 20000 });
			assert.match(out.stderr, /running on stdio/, entry);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// Shopify refuses a query whose requested cost is above 1000: an object costs 1,
// a connection 2 plus `first` times one node.
test('no query can cost more than 1000 at the largest page size', async () => {
	const { parse, Kind } = await import('graphql');
	const { QUERIES, TOOLS } = await import('../lib/tools.js');
	const limits = { inventoryByVariant: 40, inventoryByLocation: 40, orders: 100, customerOrders: 100, discounts: 100, locations: 100, shippingZones: 2, reportOrders: 20, products: 200, customers: 200, collectionProducts: 200 };
	const fixed = { product: 100 };
	const cost = (set, vars) =>
		set.selections.reduce((sum, field) => {
			if (field.kind === Kind.INLINE_FRAGMENT) return sum + cost(field.selectionSet, vars) / 4;
			if (!field.selectionSet) return sum;
			const first = (field.arguments || []).find((a) => a.name.value === 'first');
			const nodes = field.selectionSet.selections.find((s) => s.name && s.name.value === 'nodes');
			if (!first || !nodes) return sum + 1 + cost(field.selectionSet, vars);
			const size = first.value.kind === Kind.INT ? Number(first.value.value) : vars;
			return sum + 2 + size * (1 + cost(nodes.selectionSet, vars));
		}, 0);
	assert.equal(TOOLS.length, 23);
	for (const [name, query] of Object.entries(QUERIES)) {
		const worst = cost(parse(query).definitions[0].selectionSet, fixed[name] || limits[name] || 250);
		assert.ok(worst <= 1000, `${name} can cost ${worst}`);
	}
});

test('order filters become a Shopify search, and "unpaid" covers every state still owing', async () => {
	const { fetch, calls } = fakeFetch(reply({ data: { orders: page([]) } }));
	const { call } = await connect(fetch);
	await call('list_orders', { financial_status: 'unpaid', created_at_min: '2026-12-01' });
	assert.equal(
		calls[0].body.variables.query,
		'status:"open" AND (financial_status:pending OR financial_status:authorized OR financial_status:partially_paid) AND created_at:>="2026-12-01"'
	);
	const bad = await call('list_orders', { created_at_min: '2026-12-01" OR status:any' });
	assert.equal(bad.isError, true);
});

test('a token with a line break is refused, and a network error never shows the token', async () => {
	assert.throws(
		() => readConfig({ SHOPIFY_ACCESS_TOKEN: 'shpat_ab\ncd', SHOPIFY_DOMAIN: 'a.myshopify.com' }, []),
		(e) => /SHOPIFY_ACCESS_TOKEN/.test(e.message) && !e.message.includes('shpat_ab')
	);
	const { call } = await connect(async () => {
		throw new TypeError('"shpat_fake" is an invalid header value.');
	});
	const r = await call('get_shop_info');
	assert.equal(r.isError, true);
	assert.ok(!r.text.includes('shpat_fake'), r.text);
});

test('a date_to without a time includes that whole day', async () => {
	const { fetch, calls } = fakeFetch(reply({ data: { orders: page([]) } }));
	const { call } = await connect(fetch);
	await call('get_sales_summary', { date_from: '2026-12-01', date_to: '2026-12-31' });
	assert.equal(calls[0].body.variables.query, 'created_at:>="2026-12-01" AND created_at:<"2027-01-01"');
});

test('a search matches each word, keeps field and prefix searches, and cannot inject operators', async () => {
	const { fetch, calls } = fakeFetch(reply({ data: { customers: page([]) } }));
	const { call } = await connect(fetch);
	await call('search_customers', { query: 'Norman  bob* email:bob@example.com a") OR x' });
	assert.equal(calls[0].body.variables.query, '"Norman" bob* email:"bob@example.com" "a\\")" "OR" "x"');
});

test('a numeric id and a fulfillment service id with a suffix are both read', async () => {
	const service = { id: 'gid://shopify/FulfillmentService/18?id=true', serviceName: 'S', handle: 's' };
	const { fetch, calls } = fakeFetch(
		reply({ data: { product: { id: 'gid://shopify/Product/123', title: 'T', variants: page([]) } } }),
		reply({ data: { shop: { fulfillmentServices: [service] } } })
	);
	const { call } = await connect(fetch);
	const r = await call('get_product', { product_id: 123 });
	assert.equal(r.isError, false, r.text);
	assert.equal(calls[0].body.variables.id, 'gid://shopify/Product/123');
	assert.match((await call('list_fulfillment_services')).text, /\(ID: 18\)/);
});
