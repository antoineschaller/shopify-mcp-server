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
		menus: page([]), pages: page([]), blogs: page([]), articles: page([]), urlRedirects: page([]),
	};
	const { fetch } = fakeFetch(reply({ data }));
	const { client, call } = await connect(fetch);
	const { tools } = await client.listTools();
	assert.equal(tools.length, 24);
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
	const limits = { linkMenus: 25, inventoryByVariant: 40, inventoryByLocation: 40, orders: 100, customerOrders: 100, discounts: 100, locations: 100, shippingZones: 2, reportOrders: 20, products: 200, customers: 200, collectionProducts: 200 };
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
	assert.equal(TOOLS.length, 24);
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

// ---------------------------------------------------------------- dead links

// A made-up store that answers by the name of the query, since several are asked at once.
function fakeStore(answers) {
	const calls = [];
	const fetch = async (url, init) => {
		const body = JSON.parse(init.body);
		const operation = /^query (\w+)/.exec(body.query)[1];
		calls.push({ url, operation, variables: body.variables });
		const answer = answers[operation];
		if (answer === undefined) return reply({ errors: [{ message: `no made-up answer for ${operation}` }] });
		return reply(typeof answer === 'function' ? answer(body.variables) : { data: answer });
	};
	return { fetch, calls };
}

const item = (title, url, type = 'HTTP', items = []) => ({ title, url, type, items });
const made = (handle, status = 'ACTIVE', publishedAt = '2026-01-01T00:00:00Z', descriptionHtml = '') => ({
	title: handle[0].toUpperCase() + handle.slice(1),
	handle,
	status,
	publishedAt,
	descriptionHtml,
});

const deadLinkStore = () => ({
	LinkShop: { shop: { myshopifyDomain: 'fake.myshopify.com', primaryDomain: { host: 'shop.example.com' } } },
	LinkMenus: {
		menus: page([
			{
				title: 'Main menu',
				items: [
					item('Shop', '#', 'HTTP', [
						item('Old mug', '/products/old-mug', 'PRODUCT'),
						item('Mug', '/products/mug', 'PRODUCT'),
						item('Sale', '/collections/sale', 'COLLECTION'),
						item('All', '/collections/all', 'CATALOG'),
					]),
					item('About', 'https://www.shop.example.com/pages/about/', 'PAGE'),
					item('Gone page', null, 'PAGE'),
					item('Instagram', 'https://instagram.com/x'),
					item('French mug', '/fr/products/draft-mug'),
				],
			},
		]),
	},
	LinkPages: {
		pages: page([
			{
				title: 'About',
				handle: 'about',
				isPublished: true,
				body:
					'<a class="x" href="/products/archived-mug">a</a> <a href=\'https://fake.myshopify.com/pages/hidden\'>b</a> ' +
					'<a href="www.example.org/x">c</a> <a href="mailto:a@b.example">d</a> <a href="/products/moved">e</a> ' +
					'<a href="/products/mug?variant=1&amp;x=2">f</a> <a href="#top">g</a>',
			},
			{ title: 'Hidden', handle: 'hidden', isPublished: false, body: '<a href="/products/nothing">x</a>' },
		]),
	},
	LinkBlogs: { blogs: page([{ handle: 'news' }]) },
	LinkArticles: {
		articles: page([
			{
				title: 'Gift guide',
				handle: 'gift-guide',
				isPublished: true,
				blog: { handle: 'news' },
				body:
					'<a href="/collections/mugs/products/future-mug">a</a> <a href="/blogs/news/gone-post">b</a> ' +
					'<a href="/blogs/news/tagged/gifts">c</a>',
			},
		]),
	},
	LinkCollections: {
		collections: page([{ title: 'Mugs', handle: 'mugs', descriptionHtml: '<a href="/products/unpublished-mug">u</a>' }]),
	},
	LinkProducts: {
		products: page([
			made('mug', 'ACTIVE', '2026-01-01T00:00:00Z', '<a href="/products/mug-xl">bigger</a>'),
			made('draft-mug', 'DRAFT', null, '<a href="/products/unseen">not shown to shoppers</a>'),
			made('archived-mug', 'ARCHIVED'),
			made('unpublished-mug', 'ACTIVE', null),
			made('future-mug', 'ACTIVE', '2999-01-01T00:00:00Z'),
		]),
	},
	LinkProductsByHandle: (variables) => ({
		data: Object.fromEntries(Object.keys(variables).map((key) => [`p${key.slice(1)}`, null])),
	}),
	LinkRedirects: { urlRedirects: page([{ path: '/products/moved' }]) },
});

test('find_broken_links names every dead link of a made-up store and no live one', async () => {
	const { fetch, calls } = fakeStore(deadLinkStore());
	const { call } = await connect(fetch);
	const r = await call('find_broken_links');
	assert.equal(r.isError, false, r.text);
	const [listed, rest] = r.text.split('\n\nNot checked:');
	assert.equal(
		listed,
		[
			"Dead links found: 11 (15 links to this store's own addresses checked, 1 dead one(s) already redirected and left out).",
			'\nMenus',
			'• Main menu › Shop › Old mug\n  /products/old-mug: no product has this address',
			'• Main menu › Shop › Sale\n  /collections/sale: no collection has this address',
			'• Main menu › Gone page\n  (no address): the menu entry points to nothing',
			'• Main menu › French mug\n  /fr/products/draft-mug: the product is a draft',
			'\nPages',
			'• About\n  /products/archived-mug: the product is archived',
			'• About\n  https://fake.myshopify.com/pages/hidden: the page is hidden',
			'• About\n  www.example.org/x: the address lacks https://, so it opens a page of this store that does not exist',
			'\nBlog posts',
			'• Gift guide\n  /collections/mugs/products/future-mug: the product is only published from 2999-01-01',
			'• Gift guide\n  /blogs/news/gone-post: no blog post has this address',
			'\nCollection descriptions',
			'• Mugs\n  /products/unpublished-mug: the product is not published on the online store',
			'\nProduct descriptions',
			'• Mug\n  /products/mug-xl: no product has this address',
		].join('\n')
	);
	assert.match(rest, /links to other websites \(1\)/);
	assert.ok(!rest.includes('INCOMPLETE'), rest);
	// Nothing outside the store is contacted, and only the three products missing from the list are asked for again.
	assert.ok(calls.every((c) => c.url === 'https://fake.myshopify.com/admin/api/2026-10/graphql.json'));
	const asked = calls.filter((c) => c.operation === 'LinkProductsByHandle').flatMap((c) => Object.values(c.variables));
	assert.deepEqual([...new Set(asked)].sort(), ['moved', 'mug-xl', 'old-mug']);
});

test('a part that cannot be read, or is only partly read, accuses no link', async () => {
	const { fetch } = fakeStore({
		...deadLinkStore(),
		LinkMenus: {
			menus: page([
				{ title: 'M', items: [item('Post', '/blogs/news/some-post'), item('Page', '/pages/further-down')] },
			]),
		},
		LinkArticles: () => ({ errors: [{ message: 'Access denied for articles field.' }] }),
		LinkPages: { pages: page([], 'MORE') },
		LinkCollections: { collections: page([]) },
		LinkProducts: { products: page([]) },
	});
	const { call } = await connect(fetch);
	const r = await call('find_broken_links');
	assert.equal(r.isError, false, r.text);
	assert.match(r.text, /Dead links found: 0 /);
	assert.match(r.text, /other addresses \(2\)/);
	assert.match(r.text, /INCOMPLETE: only the first 0 pages were read; blog posts could not be read \(.*Access denied/);
});

test('addresses a real store serves or repairs are not called dead', async () => {
	const links = [
		'/pages/designers/jane', // a metaobject's page
		'/fr/products/tasse', // a translated handle
		'/fr/collections/soldes',
		'/collections/mugs.atom',
		'/products/mug.oembed',
		'/products/caf%C3%A9', // redirected, the redirect stored encoded
		'/policies/refund-policy',
	];
	const html = links.map((to) => `<a href="${to}">x</a>`).join('') + '<!-- <a href="/products/commented-out">y</a> -->';
	const store = deadLinkStore();
	const { fetch } = fakeStore({
		...store,
		LinkMenus: { menus: page([{ title: 'M', items: [item('Account', null, 'CUSTOMER_ACCOUNT_PAGE')] }]) },
		LinkPages: { pages: page([{ title: 'P', handle: 'p', isPublished: true, body: html }]) },
		LinkArticles: { articles: page([]) },
		LinkCollections: { collections: page([{ title: 'Mugs', handle: 'mugs', descriptionHtml: '' }]) },
		LinkProducts: { products: page([made('mug')]) },
		LinkRedirects: { urlRedirects: page([{ path: '/products/caf%C3%A9' }]) },
	});
	const { call } = await connect(fetch);
	const r = await call('find_broken_links');
	assert.match(
		r.text,
		/^Dead links found: 0 \(3 links to this store's own addresses checked, 1 dead one\(s\) already redirected/
	);
	assert.match(r.text, /other addresses \(4\)/);
});

test('without the redirects, or when a product cannot be looked up, nothing is stated as certain', async () => {
	const { fetch } = fakeStore({
		...deadLinkStore(),
		LinkProductsByHandle: () => ({ errors: [{ message: 'Internal error' }] }),
		LinkRedirects: () => ({ errors: [{ message: 'Access denied for urlRedirects field.' }] }),
	});
	const { call } = await connect(fetch);
	const r = await call('find_broken_links');
	assert.equal(r.isError, false, r.text);
	assert.match(r.text, /^Links that may be dead: \d+ /);
	assert.match(r.text, /some of these may already be redirected/);
	assert.ok(!r.text.includes('/products/old-mug'), r.text);
	assert.match(r.text, /the product is a draft/);
	assert.match(r.text, /3 linked products were not looked up \(Shopify API error: Internal error\)/);
});

test('a list that fails halfway keeps what was already read', async () => {
	const { fetch } = fakeStore({
		...deadLinkStore(),
		LinkRedirects: ({ after }) =>
			after
				? { errors: [{ message: 'boom' }] }
				: { data: { urlRedirects: page([{ path: '/products/old-mug' }], 'NEXT') } },
	});
	const { call } = await connect(fetch);
	const r = await call('find_broken_links');
	assert.match(r.text, /1 dead one\(s\) already redirected/);
	assert.ok(!r.text.includes('/products/old-mug'), r.text);
	assert.match(r.text, /only the first 1 URL redirects were read/);
});

test('a slow store is not read past the time budget, and the answer says what was left out', async (t) => {
	let clock = Date.parse('2026-12-29T00:00:00Z');
	t.mock.method(Date, 'now', () => clock);
	const { fetch, calls } = fakeStore({
		...deadLinkStore(),
		LinkRedirects: () => {
			clock += 60000;
			return { data: { urlRedirects: page([]) } };
		},
	});
	const { call } = await connect(fetch);
	const r = await call('find_broken_links');
	assert.equal(r.isError, false, r.text);
	assert.deepEqual(
		calls.map((c) => c.operation),
		['LinkShop', 'LinkRedirects']
	);
	assert.match(r.text, /menus not read \(out of time\); pages not read/);
});

test('calls made side by side ask for one token', async () => {
	let issued = 0;
	const answer = ({ url }) => {
		if (url.endsWith('/admin/oauth/access_token')) return reply({ access_token: `tok${++issued}`, expires_in: 86399 });
		return reply({ data: { locations: page([]) } });
	};
	const { fetch } = fakeFetch(answer);
	const { call } = await connect(fetch, { domain: 'fake.myshopify.com', clientId: 'id', clientSecret: 'sec' });
	await Promise.all([call('get_locations'), call('get_locations'), call('get_locations')]);
	assert.equal(issued, 1);
});

test('find_broken_links fails when nothing at all can be read', async () => {
	const { call } = await connect(async () => reply('bad token', { status: 401 }));
	const r = await call('find_broken_links');
	assert.equal(r.isError, true);
	assert.match(r.text, /401/);
});

// ---------------------------------------------------------------- several stores

const two = {
	SHOPIFY_STORES: 'north, south',
	SHOPIFY_NORTH_DOMAIN: 'north-shop.myshopify.com',
	SHOPIFY_NORTH_ACCESS_TOKEN: 'shpat_north',
	SHOPIFY_SOUTH_DOMAIN: 'south-shop.myshopify.com',
	SHOPIFY_SOUTH_ACCESS_TOKEN: 'shpat_south',
};

async function connectStores(fetch, env = two) {
	const stores = readConfig(env, []).stores.map(({ name, config }) => ({
		name,
		client: new ShopifyClient(config, { fetch, sleep: async () => {}, log: () => {} }),
	}));
	const server = new ShopifyMCPServer({ stores });
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'test', version: '1' });
	await Promise.all([server.server.connect(a), client.connect(b)]);
	const call = async (name, args = {}) => {
		const result = await client.callTool({ name, arguments: args });
		return { text: result.content[0].text, isError: result.isError === true };
	};
	return { client, call };
}

// Each made-up store has its own location, and records which token reached it.
function twoShops({ down = [] } = {}) {
	const seen = [];
	const fetch = async (url, init) => {
		const shop = new URL(url).hostname.split('-')[0];
		seen.push([shop, init.headers['X-Shopify-Access-Token']]);
		if (down.includes(shop)) return reply('broken', { status: 500 });
		const location = { id: 'gid://shopify/Location/1', name: `${shop} warehouse`, isActive: true, address: {} };
		return reply({ data: { locations: page([location]) } });
	};
	return { fetch, seen };
}

test('one question asks every store, labels each answer, and keeps each token at home', async () => {
	const { fetch, seen } = twoShops();
	const { call } = await connectStores(fetch);
	const r = await call('get_locations', { store: 'all' });
	assert.equal(r.isError, false, r.text);
	const [north, south] = r.text.split('=== Store south (south-shop.myshopify.com) ===');
	assert.match(north, /^=== Store north \(north-shop\.myshopify\.com\) ===\n[\s\S]*north warehouse/);
	assert.ok(!north.includes('south warehouse'));
	assert.match(south, /south warehouse/);
	assert.deepEqual(seen.sort(), [['north', 'shpat_north'], ['south', 'shpat_south']]);
	const one = await call('get_locations', { store: 'SOUTH' });
	assert.match(one.text, /^=== Store south /);
	assert.ok(!one.text.includes('north'));
});

test('no store is guessed, and an id or a cursor cannot be asked of all stores', async () => {
	const { fetch, seen } = twoShops();
	const { call, client } = await connectStores(fetch);
	for (const args of [{}, { store: 'east' }]) {
		const r = await call('get_locations', args);
		assert.equal(r.isError, true);
		assert.match(r.text, /Say which store: north, south/);
	}
	for (const [name, args] of [['get_locations', { after: 'C' }], ['get_product', { product_id: '1' }]]) {
		const r = await call(name, { store: 'all', ...args });
		assert.equal(r.isError, true, name);
		assert.match(r.text, /belongs to one store/);
	}
	assert.equal(seen.length, 0);
	const { tools } = await client.listTools();
	const stores = (name) => tools.find((t) => t.name === name).inputSchema.properties.store.enum;
	assert.deepEqual(stores('get_product'), ['north', 'south']);
	assert.deepEqual(stores('get_sales_summary'), ['north', 'south', 'all']);
	assert.ok(tools.every((t) => t.inputSchema.required.includes('store')));
});

test('a store that fails does not hide the others', async () => {
	const some = await connectStores(twoShops({ down: ['north'] }).fetch);
	const r = await some.call('get_locations', { store: 'all' });
	assert.equal(r.isError, false);
	assert.match(r.text, /north-shop\.myshopify\.com\) ===\nError: Shopify API error: 500/);
	assert.match(r.text, /south warehouse/);
	const none = await connectStores(twoShops({ down: ['north', 'south'] }).fetch);
	assert.equal((await none.call('get_locations', { store: 'all' })).isError, true);
});

test('each store is configured apart, and a mistake names its variable without the token', () => {
	const refused = (env, pattern) =>
		assert.throws(
			() => readConfig({ ...two, ...env }, []),
			(e) => pattern.test(e.message) && !e.message.includes('shpat_')
		);
	refused({ SHOPIFY_SOUTH_DOMAIN: 'evil.example.com' }, /SHOPIFY_SOUTH_DOMAIN must look like/);
	refused({ SHOPIFY_SOUTH_ACCESS_TOKEN: '' }, /SHOPIFY_SOUTH_ACCESS_TOKEN/);
	refused({ SHOPIFY_SOUTH_DOMAIN: 'north-shop.myshopify.com' }, /Two stores/);
	refused({ SHOPIFY_STORES: 'north,North' }, /twice/);
	refused({ SHOPIFY_STORES: 'all' }, /not a usable store name/);
	// The single-store variables are never lent to a named store.
	refused(
		{ SHOPIFY_STORES: 'north,west', SHOPIFY_DOMAIN: 'w.myshopify.com', SHOPIFY_ACCESS_TOKEN: 'shpat_x' },
		/SHOPIFY_WEST_DOMAIN/
	);
});
