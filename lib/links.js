// Dead links to the store's own addresses: in menus, pages, blog posts and descriptions.
// Only Shopify's records are compared; no web page is fetched, so nothing outside the store is contacted.

const PAGE = 'pageInfo { hasNextPage endCursor }';
const HANDLES_PER_LOOKUP = 25;
// Menu entries that stand for a record; the others may rightly have no address.
const RECORD_ITEMS = ['PRODUCT', 'COLLECTION', 'PAGE', 'BLOG', 'ARTICLE'];
const TIME_BUDGET_MS = 45000; // MCP clients commonly give up at 60 seconds.
const SHOWN = 100;

const lookups = Array.from({ length: HANDLES_PER_LOOKUP }, (_, i) => i);

export const LINK_QUERIES = {
	linkShop: `query LinkShop { shop { myshopifyDomain primaryDomain { host } } }`,
	linkMenus: `query LinkMenus($first: Int!, $after: String) { menus(first: $first, after: $after) {
		nodes { title items { title type url items { title type url items { title type url } } } } ${PAGE} } }`,
	linkPages: `query LinkPages($first: Int!, $after: String) { pages(first: $first, after: $after) {
		nodes { title handle isPublished body } ${PAGE} } }`,
	linkBlogs: `query LinkBlogs($first: Int!, $after: String) { blogs(first: $first, after: $after) {
		nodes { handle } ${PAGE} } }`,
	linkArticles: `query LinkArticles($first: Int!, $after: String) { articles(first: $first, after: $after) {
		nodes { title handle isPublished body blog { handle } } ${PAGE} } }`,
	linkCollections: `query LinkCollections($first: Int!, $after: String) { collections(first: $first, after: $after) {
		nodes { title handle descriptionHtml } ${PAGE} } }`,
	linkProducts: `query LinkProducts($first: Int!, $after: String) { products(first: $first, after: $after) {
		nodes { title handle status publishedAt descriptionHtml } ${PAGE} } }`,
	linkProductsByHandle: `query LinkProductsByHandle(${lookups.map((i) => `$h${i}: String!`).join(', ')}) {
		${lookups.map((i) => `p${i}: productByIdentifier(identifier: { handle: $h${i} }) { title handle status publishedAt }`).join('\n')} }`,
	linkRedirects: `query LinkRedirects($first: Int!, $after: String) { urlRedirects(first: $first, after: $after) {
		nodes { path } ${PAGE} } }`,
};

// name in the answer, query, field of the answer, page size, most pages read
const SOURCES = {
	menus: ['menus', 'linkMenus', 'menus', 25, 4],
	pages: ['pages', 'linkPages', 'pages', 50, 20],
	blogs: ['blogs', 'linkBlogs', 'blogs', 100, 5],
	articles: ['blog posts', 'linkArticles', 'articles', 50, 40],
	collections: ['collections', 'linkCollections', 'collections', 100, 20],
	products: ['products', 'linkProducts', 'products', 100, 50],
	redirects: ['URL redirects', 'linkRedirects', 'urlRedirects', 250, 40],
};

async function readAll(client, [, query, field, size, most], deadline) {
	const nodes = [];
	let after = null;
	for (let read = 0; read < most; read++) {
		// sequential-loop: bound=most pages of the source; depends-on=the previous page's cursor
		const page = (await client.graphql(LINK_QUERIES[query], { first: size, after }))[field];
		nodes.push(...page.nodes);
		if (!page.pageInfo.hasNextPage) return { nodes, complete: true };
		after = page.pageInfo.endCursor;
		if (Date.now() > deadline) break;
	}
	return { nodes, complete: false };
}

// A source that cannot be read (a missing scope, say) is named in the answer, not fatal.
async function readSources(client, deadline) {
	const names = Object.keys(SOURCES);
	const settled = await Promise.allSettled(names.map((name) => readAll(client, SOURCES[name], deadline)));
	if (settled.every((s) => s.status === 'rejected')) throw settled[0].reason;
	const read = {};
	const gaps = [];
	names.forEach((name, i) => {
		const { status, value, reason } = settled[i];
		read[name] = status === 'fulfilled' ? value : { nodes: [], complete: false, failed: true };
		if (status === 'rejected') gaps.push(`${SOURCES[name][0]} could not be read (${reason.message})`);
		else if (!value.complete) gaps.push(`only the first ${value.nodes.length} ${SOURCES[name][0]} were read`);
	});
	return { read, gaps };
}

// ---------------------------------------------------------------- links

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
const unescape = (text) =>
	text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
		if (name[0] !== '#') return ENTITIES[name.toLowerCase()] || whole;
		const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
		return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});

function hrefs(html) {
	const found = [];
	for (const match of String(html || '').matchAll(/<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
		found.push(unescape(match[1] ?? match[2] ?? match[3]));
	}
	return found;
}

function decode(text) {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

const bare = (host) => String(host || '').toLowerCase().replace(/^www\./, '');

// What a link points at: a path of this store, somewhere else, or nothing to check.
function target(link, hosts) {
	const text = String(link || '').trim();
	if (!text || text.startsWith('#') || /^(mailto|tel|sms|javascript|data):/i.test(text)) return { kind: 'none' };
	if (/^www\./i.test(text)) return { kind: 'no-scheme' };
	if (!/^(https?:|\/)/i.test(text) || text.includes('{{')) return { kind: 'unchecked' };
	let url;
	try {
		url = new URL(text, 'https://this-store.invalid');
	} catch {
		return { kind: 'unchecked' };
	}
	if (url.hostname !== 'this-store.invalid' && !hosts.has(bare(url.hostname))) return { kind: 'external' };
	return { kind: 'path', path: decode(url.pathname).toLowerCase().replace(/(.)\/+$/, '$1') };
}

const ROUTES = new Set(['products', 'collections', 'pages', 'blogs', 'policies', 'search', 'cart', 'account']);

// The record a path of an online store needs. `path` is returned without its language prefix.
function route(path) {
	const parts = path.split('/').filter(Boolean);
	if (/^[a-z]{2}(-[a-z]{2,4})?$/.test(parts[0] || '') && (parts.length === 1 || ROUTES.has(parts[1]))) parts.shift();
	const plain = `/${parts.join('/')}`;
	const [first, second, third, fourth] = parts;
	const record = (type, handle) => ({ type, handle, path: plain });
	// A policy link is not here: a store may not have that policy.
	if (!first || ['search', 'cart', 'account'].includes(first)) return record('builtin');
	if (first === 'products' && second) return record('product', second.replace(/\.(js|json)$/, ''));
	if (first === 'collections') {
		if (third === 'products' && fourth) return record('product', fourth);
		if (!second || ['all', 'vendors', 'types'].includes(second)) return record('builtin');
		return record('collection', second);
	}
	if (first === 'pages' && second) return record('page', second);
	if (first === 'blogs' && second) {
		if (third && third !== 'tagged') return record('article', `${second}/${third.replace(/\.atom$/, '')}`);
		return record('blog', second.replace(/\.atom$/, ''));
	}
	return record('unknown');
}

// ---------------------------------------------------------------- what is dead

function productFault(product, now) {
	if (!product) return 'no product has this address';
	if (product.status === 'DRAFT') return 'the product is a draft';
	if (product.status === 'ARCHIVED') return 'the product is archived';
	if (!product.publishedAt) return 'the product is not published on the online store';
	if (Date.parse(product.publishedAt) > now) return `the product is only published from ${product.publishedAt.slice(0, 10)}`;
	return null;
}

// Every link a shopper can meet, with the place it sits in.
function links(read, now) {
	const found = [];
	const add = (group, where, link) => found.push({ group, where, link });
	const walk = (menu, items, trail) => {
		for (const item of items || []) {
			const path = [...trail, item.title];
			const where = `${menu} › ${path.join(' › ')}`;
			if (item.url) add('Menus', where, item.url);
			else if (RECORD_ITEMS.includes(item.type)) add('Menus', where, null);
			walk(menu, item.items, path);
		}
	};
	for (const menu of read.menus.nodes) walk(menu.title, menu.items, []);
	const inHtml = (group, where, html) => hrefs(html).forEach((link) => add(group, where, link));
	for (const p of read.pages.nodes) if (p.isPublished) inHtml('Pages', p.title, p.body);
	for (const a of read.articles.nodes) if (a.isPublished) inHtml('Blog posts', a.title, a.body);
	for (const c of read.collections.nodes) inHtml('Collection descriptions', c.title, c.descriptionHtml);
	for (const p of read.products.nodes) {
		if (!productFault(p, now)) inHtml('Product descriptions', p.title, p.descriptionHtml);
	}
	return found;
}

// Products linked but not in the list read are asked for one by one, so a partial list accuses nothing.
async function lookUp(client, handles) {
	const products = new Map();
	for (let start = 0; start < handles.length; start += HANDLES_PER_LOOKUP) {
		// sequential-loop: bound=linked handles / 25; depends-on=the store's rate limit
		const batch = handles.slice(start, start + HANDLES_PER_LOOKUP);
		const variables = Object.fromEntries(lookups.map((i) => [`h${i}`, batch[i] ?? batch[0]]));
		const data = await client.graphql(LINK_QUERIES.linkProductsByHandle, variables);
		batch.forEach((handle, i) => products.set(handle, data[`p${i}`]));
	}
	return products;
}

export async function brokenLinks(client) {
	const now = Date.now();
	const [shopData, { read, gaps }] = await Promise.all([
		client.graphql(LINK_QUERIES.linkShop),
		readSources(client, now + TIME_BUDGET_MS),
	]);
	const shop = shopData.shop || {};
	const hosts = new Set([shop.myshopifyDomain, shop.primaryDomain && shop.primaryDomain.host].filter(Boolean).map(bare));

	const entries = links(read, now).map((entry) => {
		const to = entry.link === null ? { kind: 'nothing' } : target(entry.link, hosts);
		return { ...entry, to, record: to.kind === 'path' ? route(to.path) : null };
	});

	const byHandle = (nodes, key = (n) => n.handle) => new Map(nodes.map((n) => [key(n), n]));
	const products = byHandle(read.products.nodes);
	const unknown = [
		...new Set(entries.filter((e) => e.record && e.record.type === 'product').map((e) => e.record.handle)),
	].filter((handle) => !products.has(handle));
	if (!read.products.failed) for (const [handle, p] of await lookUp(client, unknown)) products.set(handle, p);

	const pages = byHandle(read.pages.nodes);
	const blogs = byHandle(read.blogs.nodes);
	const collections = byHandle(read.collections.nodes);
	const articles = byHandle(read.articles.nodes, (a) => `${a.blog && a.blog.handle}/${a.handle}`);
	const redirects = new Set(read.redirects.nodes.map((r) => r.path.toLowerCase().replace(/(.)\/+$/, '$1')));

	// A reason the record is dead, null when it is alive, undefined when the list cannot tell.
	const inList = (map, source, handle, missing) => (map.has(handle) ? null : source.complete ? missing : undefined);
	const fault = ({ type, handle }) => {
		if (type === 'builtin') return null;
		if (type === 'product') return read.products.failed ? undefined : productFault(products.get(handle), now);
		if (type === 'collection') return inList(collections, read.collections, handle, 'no collection has this address');
		if (type === 'blog') return inList(blogs, read.blogs, handle, 'no blog has this address');
		if (type === 'page') {
			if (pages.has(handle) && !pages.get(handle).isPublished) return 'the page is hidden';
			return inList(pages, read.pages, handle, 'no page has this address');
		}
		if (type === 'article') {
			if (articles.has(handle) && !articles.get(handle).isPublished) return 'the blog post is hidden';
			return inList(articles, read.articles, handle, 'no blog post has this address');
		}
		return undefined;
	};

	const dead = new Map();
	let checked = 0;
	let external = 0;
	let unchecked = 0;
	let redirected = 0;
	const report = (entry, link, reason) => dead.set(`${entry.group}\n${entry.where}\n${link}`, { ...entry, link, reason });
	for (const entry of entries) {
		const { to, record } = entry;
		if (to.kind === 'external') external++;
		else if (to.kind === 'unchecked') unchecked++;
		else if (to.kind === 'nothing') report(entry, '(no address)', 'the menu entry points to nothing');
		else if (to.kind === 'no-scheme') report(entry, entry.link, 'the address lacks https://, so it opens a page of this store that does not exist');
		if (!record) continue;
		const reason = fault(record);
		if (reason === undefined) {
			unchecked++;
			continue;
		}
		checked++;
		if (reason === null) continue;
		if (redirects.has(to.path) || redirects.has(record.path)) redirected++;
		else report(entry, entry.link, reason);
	}
	return answer({ dead: [...dead.values()], checked, external, unchecked, redirected, gaps, read });
}

function answer({ dead, checked, external, unchecked, redirected, gaps, read }) {
	const lines = [
		`Dead links found: ${dead.length} (${checked} links to this store's own addresses checked` +
			`${redirected ? `, ${redirected} dead one(s) already redirected and left out` : ''}).`,
	];
	let group = '';
	for (const entry of dead.slice(0, SHOWN)) {
		if (entry.group !== group) lines.push(`\n${(group = entry.group)}`);
		lines.push(`• ${entry.where}\n  ${entry.link}: ${entry.reason}`);
	}
	if (dead.length > SHOWN) lines.push(`\n…and ${dead.length - SHOWN} more: fix these and run it again.`);
	lines.push(
		'\nNot checked: links set in the theme editor (banners, buttons), links to other websites ' +
			`(${external}), other addresses (${unchecked}), and whether a collection is hidden from the online store.`
	);
	if (dead.length && !read.redirects.complete) {
		lines.push('URL redirects were not all read, so some of these may already be redirected.');
	}
	if (gaps.length) lines.push(`INCOMPLETE: ${gaps.join('; ')}.`);
	return lines.join('\n');
}
