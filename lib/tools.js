// The tools. All of them only read. Queries target the GraphQL Admin API (see shopify.js).

import { brokenLinks, LINK_QUERIES } from './links.js';

// ---------------------------------------------------------------- arguments

const string = (description, extra = {}) => ({ type: 'string', description, ...extra });
const number = (description) => ({ type: 'number', description });

function schema(properties, required = []) {
	return { type: 'object', properties, ...(required.length ? { required } : {}) };
}

function paging(max, fallback = 10) {
	return {
		limit: number(`Number of results per page (default: ${fallback}, max: ${max})`),
		after: string('Cursor from the previous page, to read the next one'),
	};
}

function pageArgs(args, max, fallback = 10) {
	const wanted = Math.floor(Number(args.limit));
	return { first: wanted > 0 ? Math.min(wanted, max) : fallback, after: args.after || null };
}

// An id is a number or a Shopify gid of one of the expected types; nothing else.
function gid(value, type, ...otherTypes) {
	const text = String(value === undefined ? '' : value).trim();
	if (/^\d+$/.test(text)) return `gid://shopify/${type}/${text}`;
	const match = /^gid:\/\/shopify\/([A-Za-z]+)\/\d+$/.exec(text);
	if (match && [type, ...otherTypes].includes(match[1])) return text;
	throw new Error(`Invalid ${type} ID: ${JSON.stringify(value)}`);
}

function isoDate(value, name) {
	if (!/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) {
		throw new Error(`${name} must be an ISO 8601 date, got ${JSON.stringify(value)}`);
	}
	return value;
}

const quote = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const filter = (terms) => terms.filter(Boolean).join(' AND ') || null;

// A date without a time means midnight to Shopify, so a last day is "before the next one".
function upTo(field, max, name) {
	if (isoDate(max, name).includes('T')) return `${field}:<=${quote(max)}`;
	const next = new Date(Date.parse(`${max}T00:00:00Z`) + 86400000);
	return `${field}:<${quote(next.toISOString().slice(0, 10))}`;
}

function dateTerms(field, min, max, names) {
	return [min && `${field}:>=${quote(isoDate(min, names[0]))}`, max && upTo(field, max, names[1])];
}

// Each word is searched on its own. "field:value" and a trailing "*" keep their meaning;
// everything else is quoted, so no word can act as an operator.
function searchQuery(text) {
	const term = (word) => (/^[\p{L}\p{N}@._+-]+\*$/u.test(word) ? word : quote(word));
	return text
		.trim()
		.split(/\s+/)
		.map((word) => {
			const field = /^([a-z_]+):(.+)$/.exec(word);
			return field ? `${field[1]}:${term(field[2])}` : term(word);
		})
		.join(' ');
}

function required(args, name) {
	const value = args[name] === undefined || args[name] === null ? '' : String(args[name]);
	if (!value.trim()) throw new Error(`${name} is required`);
	return value;
}

// Shopify's order search has no "unpaid": it means money is still owed.
const paymentTerm = (status) =>
	status === 'unpaid'
		? '(financial_status:pending OR financial_status:authorized OR financial_status:partially_paid)'
		: `financial_status:${quote(status)}`;

// ---------------------------------------------------------------- output

const short = (id) => String(id || '').split('/').pop().split('?')[0];
const day = (value) => (value ? String(value).slice(0, 10) : 'N/A');
const words = (value) => (value ? String(value).toLowerCase() : 'N/A');
const yes = (value) => (value ? 'Yes' : 'No');
const amount = (money) => (money ? `${money.amount} ${money.currencyCode}` : 'N/A');
const shopAmount = (set) => amount(set && set.shopMoney);

function found(value, what) {
	if (!value) throw new Error(`${what} not found`);
	return value;
}

function listing(title, connection, render) {
	const nodes = connection.nodes;
	const more = connection.pageInfo && connection.pageInfo.hasNextPage;
	return (
		`${title} (${nodes.length}${more ? ', more available' : ''}):\n\n` +
		nodes.map(render).join('\n\n') +
		(more ? `\n\nMore results: call again with after: ${JSON.stringify(connection.pageInfo.endCursor)}` : '')
	);
}

const cut = (connection, what) =>
	connection.pageInfo && connection.pageInfo.hasNextPage ? `\n  (more ${what} not shown)` : '';

// ---------------------------------------------------------------- queries

const PAGE = 'pageInfo { hasNextPage endCursor }';
const MONEY = 'shopMoney { amount currencyCode }';

const PRODUCT_ROW = `id title status productType vendor variantsCount { count }
	priceRangeV2 { minVariantPrice { amount currencyCode } }`;

const productRow = (p) =>
	`• ${p.title} (ID: ${short(p.id)})\n` +
	`  Type: ${p.productType || 'N/A'}\n` +
	`  Vendor: ${p.vendor}\n` +
	`  Status: ${words(p.status)}\n` +
	`  Variants: ${p.variantsCount ? p.variantsCount.count : 'N/A'}\n` +
	`  Price from: ${amount(p.priceRangeV2 && p.priceRangeV2.minVariantPrice)}`;

const ORDER_ROW = `id name createdAt displayFinancialStatus displayFulfillmentStatus
	totalPriceSet { ${MONEY} } customer { displayName }`;

const orderRow = (o) =>
	`• Order ${o.name} (ID: ${short(o.id)})\n` +
	`  Customer: ${(o.customer && o.customer.displayName) || 'Guest'}\n` +
	`  Total: ${shopAmount(o.totalPriceSet)}\n` +
	`  Payment: ${words(o.displayFinancialStatus)}\n` +
	`  Fulfillment: ${words(o.displayFulfillmentStatus)}\n` +
	`  Date: ${day(o.createdAt)}`;

const CUSTOMER_ROW = `id displayName createdAt numberOfOrders amountSpent { amount currencyCode }
	defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber }`;

const emailOf = (c) => (c.defaultEmailAddress && c.defaultEmailAddress.emailAddress) || 'N/A';
const phoneOf = (c) => (c.defaultPhoneNumber && c.defaultPhoneNumber.phoneNumber) || 'N/A';

const customerRow = (c) =>
	`• ${c.displayName} (ID: ${short(c.id)})\n` +
	`  Email: ${emailOf(c)}\n` +
	`  Phone: ${phoneOf(c)}\n` +
	`  Orders: ${c.numberOfOrders}\n` +
	`  Total Spent: ${amount(c.amountSpent)}\n` +
	`  Created: ${day(c.createdAt)}`;

export const QUERIES = {
	...LINK_QUERIES,
	products: `query Products($first: Int!, $after: String, $query: String) {
		products(first: $first, after: $after, query: $query) { nodes { ${PRODUCT_ROW} } ${PAGE} } }`,
	product: `query Product($id: ID!, $first: Int!) { product(id: $id) {
		id title status productType vendor createdAt tags description(truncateAt: 200)
		variants(first: $first) { nodes { id title sku price barcodes(first: 1) { nodes { value } } inventoryQuantity } ${PAGE} } }
		shop { currencyCode } }`,
	inventoryByVariant: `query Inventory($first: Int!, $after: String) {
		productVariants(first: $first, after: $after) { nodes { title product { title }
			inventoryItem { id sku inventoryLevels(first: 5) { nodes { location { id name }
				quantities(names: ["available"]) { quantity } } ${PAGE} } } } ${PAGE} } }`,
	inventoryByLocation: `query LocationInventory($id: ID!, $first: Int!, $after: String) {
		location(id: $id) { name inventoryLevels(first: $first, after: $after) { nodes {
			item { id sku } quantities(names: ["available"]) { quantity } } ${PAGE} } } }`,
	orders: `query Orders($first: Int!, $after: String, $query: String) {
		orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
			nodes { ${ORDER_ROW} } ${PAGE} } }`,
	order: `query Order($id: ID!) { order(id: $id) { ${ORDER_ROW} email
		subtotalPriceSet { ${MONEY} } totalTaxSet { ${MONEY} } totalShippingPriceSet { ${MONEY} }
		shippingAddress { name address1 city provinceCode zip country }
		lineItems(first: 100) { nodes { title quantity originalUnitPriceSet { ${MONEY} } } ${PAGE} } } }`,
	transactions: `query Transactions($id: ID!) { order(id: $id) { name
		transactions(first: 100) { id kind status gateway createdAt amountSet { ${MONEY} } } } }`,
	customers: `query Customers($first: Int!, $after: String, $query: String) {
		customers(first: $first, after: $after, query: $query) { nodes { ${CUSTOMER_ROW} } ${PAGE} } }`,
	customer: `query Customer($id: ID!) { customer(id: $id) { ${CUSTOMER_ROW} state tags
		lastOrder { name createdAt } } }`,
	customerOrders: `query CustomerOrders($id: ID!, $first: Int!, $after: String) { customer(id: $id) {
		orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) { nodes { ${ORDER_ROW} } ${PAGE} } } }`,
	shop: `query Shop { shop { name myshopifyDomain primaryDomain { host } email currencyCode
		currencyFormats { moneyFormat } shopAddress { country } ianaTimezone plan { publicDisplayName }
		createdAt taxShipping taxesIncluded } }`,
	reportOrders: `query ReportOrders($first: Int!, $after: String, $query: String) {
		orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) { nodes {
			id createdAt displayFinancialStatus test totalPriceSet { ${MONEY} }
			lineItems(first: 8) { nodes { title variantTitle sku quantity product { id }
				variant { id } originalUnitPriceSet { ${MONEY} } } ${PAGE} } } ${PAGE} } }`,
	reportLineItems: `query ReportLineItems($id: ID!, $after: String) { order(id: $id) {
		lineItems(first: 100, after: $after) { nodes { title variantTitle sku quantity product { id }
			variant { id } originalUnitPriceSet { ${MONEY} } } ${PAGE} } } }`,
	locations: `query Locations($first: Int!, $after: String) { locations(first: $first, after: $after, includeInactive: true, includeLegacy: true) {
		nodes { id name isActive address { address1 city province country zip phone } } ${PAGE} } }`,
	collections: `query Collections($first: Int!, $after: String, $query: String) {
		collections(first: $first, after: $after, query: $query) {
			nodes { id title handle sortOrder productsCount { count } } ${PAGE} } }`,
	collectionProducts: `query CollectionProducts($id: ID!, $first: Int!, $after: String) { collection(id: $id) {
		title products(first: $first, after: $after) { nodes { ${PRODUCT_ROW} } ${PAGE} } } }`,
	discounts: `query Discounts($first: Int!, $after: String) { discountNodes(first: $first, after: $after) {
		nodes { id discount { __typename
			... on DiscountCodeBasic { title status summary }
			... on DiscountCodeBxgy { title status summary }
			... on DiscountCodeFreeShipping { title status summary }
			... on DiscountCodeApp { title status }
			... on DiscountAutomaticBasic { title status summary }
			... on DiscountAutomaticBxgy { title status summary }
			... on DiscountAutomaticFreeShipping { title status summary }
			... on DiscountAutomaticApp { title status } } } ${PAGE} } }`,
	discount: `query Discount($id: ID!) { discountNode(id: $id) { id discount { __typename
		... on DiscountCodeBasic { title status summary startsAt endsAt usageLimit appliesOncePerCustomer
			codes(first: 100) { nodes { code asyncUsageCount } ${PAGE} } }
		... on DiscountCodeBxgy { title status summary startsAt endsAt usageLimit appliesOncePerCustomer
			codes(first: 100) { nodes { code asyncUsageCount } ${PAGE} } }
		... on DiscountCodeFreeShipping { title status summary startsAt endsAt usageLimit appliesOncePerCustomer
			codes(first: 100) { nodes { code asyncUsageCount } ${PAGE} } }
		... on DiscountCodeApp { title status startsAt endsAt usageLimit appliesOncePerCustomer
			codes(first: 100) { nodes { code asyncUsageCount } ${PAGE} } }
		... on DiscountAutomaticBasic { title status summary startsAt endsAt }
		... on DiscountAutomaticBxgy { title status summary startsAt endsAt }
		... on DiscountAutomaticFreeShipping { title status summary startsAt endsAt }
		... on DiscountAutomaticApp { title status startsAt endsAt } } } }`,
	metafields: `query Metafields($id: ID!, $first: Int!, $after: String) { product(id: $id) {
		metafields(first: $first, after: $after) { nodes { namespace key type value updatedAt } ${PAGE} } } }`,
	fulfillmentServices: `query FulfillmentServices { shop { fulfillmentServices {
		id serviceName handle trackingSupport inventoryManagement } } }`,
	shippingZones: `query ShippingZones($first: Int!, $after: String) { deliveryProfiles(first: $first, after: $after) {
		nodes { name profileLocationGroups { locationGroupZones(first: 10) { nodes {
			zone { id name countries { name } }
			methodDefinitions(first: 10) { nodes { name active rateProvider {
				... on DeliveryRateDefinition { price { amount currencyCode } } } } ${PAGE} } } ${PAGE} } } } ${PAGE} } }`,
};

// ---------------------------------------------------------------- reports

export const REPORT_MAX_ORDERS = 1000;
const REPORT_PAGE = 20;
const REPORT_BUDGET_MS = 45000; // MCP clients commonly give up at 60 seconds.

// Every order in the range with all its line items, up to a stated limit.
async function reportOrders(client, query) {
	const orders = [];
	const deadline = Date.now() + REPORT_BUDGET_MS;
	let after = null;
	let partial = false;
	for (;;) {
		// sequential-loop: bound=REPORT_MAX_ORDERS; depends-on=the previous page's cursor
		const { orders: page } = await client.graphql(QUERIES.reportOrders, { first: REPORT_PAGE, after, query });
		for (const order of page.nodes) {
			const items = [...order.lineItems.nodes];
			let info = order.lineItems.pageInfo;
			while (info.hasNextPage && Date.now() <= deadline) {
				// sequential-loop: bound=the order's line items; depends-on=the previous page's cursor
				const data = await client.graphql(QUERIES.reportLineItems, { id: order.id, after: info.endCursor });
				items.push(...data.order.lineItems.nodes);
				info = data.order.lineItems.pageInfo;
			}
			// An order read only in part would skew the totals: it is left out and said so.
			if (info.hasNextPage) partial = true;
			else orders.push({ ...order, items });
		}
		if (partial || !page.pageInfo.hasNextPage) break;
		after = page.pageInfo.endCursor;
		if (orders.length + REPORT_PAGE > REPORT_MAX_ORDERS || Date.now() > deadline) {
			partial = true;
			break;
		}
	}
	const note = partial
		? `PARTIAL: only the ${orders.length} most recent orders of the period were read. Narrow the date range for complete totals.\n`
		: '';
	return { orders: orders.filter((o) => !o.test), note };
}

// Money is added in thousandths so that no float error reaches a total.
const units = (set) => Math.round(Number(set.shopMoney.amount) * 1000);
const decimal = (value) => (value / 1000).toFixed(2);

function tally(items, key, into) {
	for (const item of items) {
		const id = key(item);
		const row = into.get(id) || {
			title: item.title,
			variant: item.variantTitle,
			sku: item.sku,
			quantity: 0,
			revenue: 0,
		};
		row.quantity += item.quantity;
		row.revenue += units(item.originalUnitPriceSet) * item.quantity;
		into.set(id, row);
	}
}

const productKey = (item) => (item.product ? item.product.id : item.title);

async function salesSummary(client, args) {
	const query = filter(dateTerms('created_at', args.date_from, args.date_to, ['date_from', 'date_to']));
	const { orders, note } = await reportOrders(client, query);
	const paid = orders.filter((o) => o.displayFinancialStatus === 'PAID');
	const currency = paid.length ? paid[0].totalPriceSet.shopMoney.currencyCode : '';
	const revenue = paid.reduce((sum, o) => sum + units(o.totalPriceSet), 0);
	const products = new Map();
	for (const order of paid) tally(order.items, productKey, products);
	const rows = [...products.values()];
	const sold = rows.reduce((sum, r) => sum + r.quantity, 0);
	const top = rows.sort((a, b) => b.revenue - a.revenue).slice(0, 5);
	return (
		`Sales Summary (orders with payment status "paid", test orders left out):\n${note}\n` +
		`Period: ${args.date_from || 'Start of readable history'} to ${args.date_to || 'Present'}\n` +
		`Total Revenue: ${decimal(revenue)} ${currency}\n` +
		`Total Orders: ${paid.length}\n` +
		`Total Items Sold: ${sold}\n` +
		`Average Order Value: ${decimal(paid.length ? revenue / paid.length : 0)} ${currency}\n` +
		`\nTop 5 Products by Revenue (before discounts):\n` +
		top.map((r, i) => `${i + 1}. ${r.title}\n   Revenue: ${decimal(r.revenue)} (${r.quantity} units)`).join('\n\n')
	);
}

async function bestSellers(client, args) {
	const days = Number(args.days) > 0 ? Number(args.days) : 30;
	const limit = pageArgs(args, 100).first;
	const from = new Date(Date.now() - days * 86400000).toISOString();
	const { orders, note } = await reportOrders(client, `created_at:>=${quote(from)}`);
	const variants = new Map();
	for (const order of orders) {
		if (!['PAID', 'PARTIALLY_PAID'].includes(order.displayFinancialStatus)) continue;
		tally(order.items, (i) => (i.variant ? i.variant.id : `${productKey(i)} ${i.variantTitle}`), variants);
	}
	const rows = [...variants.values()];
	const sold = rows.reduce((sum, r) => sum + r.quantity, 0);
	const top = rows.sort((a, b) => b.quantity - a.quantity).slice(0, limit);
	return (
		`Best Sellers (Last ${days} days):\n${note}\n` +
		top
			.map(
				(r, i) =>
					`${i + 1}. ${r.title}${r.variant ? ` - ${r.variant}` : ''}\n` +
					`   Quantity: ${r.quantity} units (${((r.quantity / sold) * 100).toFixed(1)}% of sales)\n` +
					`   Revenue (before discounts): ${decimal(r.revenue)}\n` +
					`   SKU: ${r.sku || 'N/A'}`
			)
			.join('\n\n') +
		`\n\nTotal items sold in period: ${sold}`
	);
}

// ---------------------------------------------------------------- tools

async function product(client, args, first) {
	const id = gid(required(args, 'product_id'), 'Product');
	const data = await client.graphql(QUERIES.product, { id, first });
	return { product: found(data.product, 'Product'), currency: (data.shop && data.shop.currencyCode) || '' };
}

const available = (level) => (level.quantities[0] ? level.quantities[0].quantity : 'N/A');

export const TOOLS = [
	{
		name: 'list_products',
		description: 'List products from your Shopify store',
		inputSchema: schema({
			...paging(200),
			product_type: string('Filter by product type'),
			vendor: string('Filter by vendor'),
			status: string('Filter by status (active, archived, draft)', { enum: ['active', 'archived', 'draft'] }),
			collection_id: string('Filter by collection ID'),
		}),
		async run(client, args) {
			const query = filter([
				args.product_type && `product_type:${quote(args.product_type)}`,
				args.vendor && `vendor:${quote(args.vendor)}`,
				args.status && `status:${quote(args.status)}`,
				args.collection_id && `collection_id:${short(gid(args.collection_id, 'Collection'))}`,
			]);
			const data = await client.graphql(QUERIES.products, { ...pageArgs(args, 200), query });
			return listing('Products', data.products, productRow);
		},
	},
	{
		name: 'get_product',
		description: 'Get detailed information about a specific product',
		inputSchema: schema({ product_id: string('The product ID') }, ['product_id']),
		async run(client, args) {
			const { product: p, currency } = await product(client, args, 100);
			return (
				`Product: ${p.title}\nID: ${short(p.id)}\nStatus: ${words(p.status)}\n` +
				`Type: ${p.productType || 'N/A'}\nVendor: ${p.vendor}\nCreated: ${day(p.createdAt)}\n` +
				`Tags: ${(p.tags || []).join(', ')}\n\nVariants:\n` +
				p.variants.nodes
					.map((v) => `  - ${v.title}: ${v.price} ${currency} (SKU: ${v.sku || 'N/A'}, Stock: ${v.inventoryQuantity})`)
					.join('\n') +
				cut(p.variants, 'variants') +
				`\n\nDescription: ${p.description || ''}`
			);
		},
	},
	{
		name: 'search_products',
		description: 'Search products by title, SKU or other text',
		inputSchema: schema({ query: string('Search text'), ...paging(200) }, ['query']),
		async run(client, args) {
			const text = required(args, 'query');
			const data = await client.graphql(QUERIES.products, { ...pageArgs(args, 200), query: searchQuery(text) });
			return listing(`Products matching ${JSON.stringify(text)}`, data.products, productRow);
		},
	},
	{
		name: 'get_product_variants',
		description: 'Get the variants of a specific product (first 100)',
		inputSchema: schema({ product_id: string('The product ID') }, ['product_id']),
		async run(client, args) {
			const { product: p, currency } = await product(client, args, 100);
			return (
				`Variants for "${p.title}":\n\n` +
				p.variants.nodes
					.map(
						(v, i) =>
							`${i + 1}. ${v.title}\n   ID: ${short(v.id)}\n   SKU: ${v.sku || 'N/A'}\n` +
							`   Price: ${v.price} ${currency}\n   Inventory: ${v.inventoryQuantity} units\n` +
							`   Barcode: ${(v.barcodes && v.barcodes.nodes[0] && v.barcodes.nodes[0].value) || 'N/A'}`
					)
					.join('\n\n') +
				cut(p.variants, 'variants')
			);
		},
	},
	{
		name: 'get_inventory_levels',
		description: 'Get available inventory, for one location or across locations',
		inputSchema: schema({ location_id: string('Location ID (optional)'), ...paging(40) }),
		async run(client, args) {
			const paged = pageArgs(args, 40);
			if (args.location_id) {
				const id = gid(args.location_id, 'Location');
				const data = await client.graphql(QUERIES.inventoryByLocation, { id, ...paged });
				const location = found(data.location, 'Location');
				return listing(`Inventory at ${location.name}`, location.inventoryLevels, (level) =>
					`• Inventory Item: ${short(level.item.id)}\n  SKU: ${level.item.sku || 'N/A'}\n  Available: ${available(level)}`
				);
			}
			const data = await client.graphql(QUERIES.inventoryByVariant, paged);
			return listing('Inventory Levels', data.productVariants, (v) => {
				const levels = v.inventoryItem.inventoryLevels;
				return (
					`• ${v.product.title} - ${v.title}\n  Inventory Item: ${short(v.inventoryItem.id)}` +
					levels.nodes
						.map((l) => `\n  ${l.location.name} (ID: ${short(l.location.id)}): ${available(l)}`)
						.join('') +
					cut(levels, 'locations')
				);
			});
		},
	},
	{
		name: 'list_orders',
		description:
			'List orders, newest first. Open orders unless status says otherwise. Shopify shows the last 60 days unless the app has read_all_orders.',
		inputSchema: schema({
			...paging(100),
			status: string('Filter by status (default: open)', { enum: ['open', 'closed', 'cancelled', 'any'] }),
			financial_status: string('Filter by payment status', {
				enum: ['authorized', 'pending', 'paid', 'partially_paid', 'refunded', 'voided', 'partially_refunded', 'unpaid'],
			}),
			fulfillment_status: string('Filter by fulfillment status', {
				enum: ['shipped', 'partial', 'unshipped', 'unfulfilled', 'fulfilled'],
			}),
			created_at_min: string('Orders created after this date (ISO 8601)'),
			created_at_max: string('Orders created before this date (ISO 8601)'),
		}),
		async run(client, args) {
			const status = args.status || 'open';
			const query = filter([
				status !== 'any' && `status:${quote(status)}`,
				args.financial_status && paymentTerm(args.financial_status),
				args.fulfillment_status && `fulfillment_status:${quote(args.fulfillment_status)}`,
				...dateTerms('created_at', args.created_at_min, args.created_at_max, ['created_at_min', 'created_at_max']),
			]);
			const data = await client.graphql(QUERIES.orders, { ...pageArgs(args, 100), query });
			return listing('Orders', data.orders, orderRow);
		},
	},
	{
		name: 'get_order',
		description: 'Get detailed information about a specific order',
		inputSchema: schema({ order_id: string('The order ID') }, ['order_id']),
		async run(client, args) {
			const data = await client.graphql(QUERIES.order, { id: gid(required(args, 'order_id'), 'Order') });
			const o = found(data.order, 'Order');
			const a = o.shippingAddress;
			return (
				`Order ${o.name}\nID: ${short(o.id)}\n` +
				`Status: ${words(o.displayFinancialStatus)} / ${words(o.displayFulfillmentStatus)}\n` +
				`Customer: ${(o.customer && o.customer.displayName) || 'Guest'} (${o.email || 'no email'})\n` +
				`Total: ${shopAmount(o.totalPriceSet)}\nSubtotal: ${shopAmount(o.subtotalPriceSet)}\n` +
				`Tax: ${shopAmount(o.totalTaxSet)}\nShipping: ${shopAmount(o.totalShippingPriceSet)}\n` +
				`Created: ${day(o.createdAt)}\n\nItems:\n` +
				o.lineItems.nodes
					.map((i) => `  - ${i.title} x${i.quantity} @ ${shopAmount(i.originalUnitPriceSet)} each`)
					.join('\n') +
				cut(o.lineItems, 'items') +
				`\n\nShipping Address:\n` +
				(a
					? [a.name, a.address1, [a.city, a.provinceCode, a.zip].filter(Boolean).join(' '), a.country]
							.filter(Boolean)
							.map((line) => `  ${line}`)
							.join('\n')
					: 'N/A')
			);
		},
	},
	{
		name: 'get_order_transactions',
		description: 'Get transactions for a specific order',
		inputSchema: schema({ order_id: string('The order ID') }, ['order_id']),
		async run(client, args) {
			const data = await client.graphql(QUERIES.transactions, { id: gid(required(args, 'order_id'), 'Order') });
			const o = found(data.order, 'Order');
			return (
				`Transactions for Order ${o.name || short(args.order_id)}:\n\n` +
				o.transactions
					.map(
						(t) =>
							`• ${words(t.kind)} - ${words(t.status)}\n  Amount: ${shopAmount(t.amountSet)}\n` +
							`  Gateway: ${t.gateway || 'N/A'}\n  Date: ${day(t.createdAt)}\n  ID: ${short(t.id)}`
					)
					.join('\n\n')
			);
		},
	},
	{
		name: 'list_customers',
		description: 'List customers from your Shopify store',
		inputSchema: schema({
			...paging(200),
			created_at_min: string('Customers created after this date (ISO 8601)'),
			created_at_max: string('Customers created before this date (ISO 8601)'),
		}),
		async run(client, args) {
			const query = filter(
				dateTerms('customer_date', args.created_at_min, args.created_at_max, ['created_at_min', 'created_at_max'])
			);
			const data = await client.graphql(QUERIES.customers, { ...pageArgs(args, 200), query });
			return listing('Customers', data.customers, customerRow);
		},
	},
	{
		name: 'get_customer',
		description: 'Get detailed information about a specific customer',
		inputSchema: schema({ customer_id: string('The customer ID') }, ['customer_id']),
		async run(client, args) {
			const data = await client.graphql(QUERIES.customer, { id: gid(required(args, 'customer_id'), 'Customer') });
			const c = found(data.customer, 'Customer');
			const spent = c.amountSpent;
			const orders = Number(c.numberOfOrders);
			return (
				`Customer: ${c.displayName}\nID: ${short(c.id)}\nEmail: ${emailOf(c)}\nPhone: ${phoneOf(c)}\n` +
				`State: ${words(c.state)}\nOrders: ${c.numberOfOrders}\nTotal Spent: ${amount(spent)}\n` +
				`Average Order: ${spent && orders > 0 ? (Number(spent.amount) / orders).toFixed(2) : '0'}\n` +
				`Tags: ${(c.tags || []).join(', ')}\nCreated: ${day(c.createdAt)}\n` +
				`Last Order: ${c.lastOrder ? `${c.lastOrder.name} (${day(c.lastOrder.createdAt)})` : 'N/A'}`
			);
		},
	},
	{
		name: 'search_customers',
		description: 'Search customers by name, email, or phone',
		inputSchema: schema({ query: string('Search text'), ...paging(200) }, ['query']),
		async run(client, args) {
			const text = required(args, 'query');
			const data = await client.graphql(QUERIES.customers, { ...pageArgs(args, 200), query: searchQuery(text) });
			return listing(`Customers matching ${JSON.stringify(text)}`, data.customers, customerRow);
		},
	},
	{
		name: 'get_customer_orders',
		description: 'Get the orders of a specific customer, newest first',
		inputSchema: schema({ customer_id: string('The customer ID'), ...paging(100) }, ['customer_id']),
		async run(client, args) {
			const id = gid(required(args, 'customer_id'), 'Customer');
			const data = await client.graphql(QUERIES.customerOrders, { id, ...pageArgs(args, 100) });
			return listing(`Orders for Customer ${short(id)}`, found(data.customer, 'Customer').orders, orderRow);
		},
	},
	{
		name: 'get_shop_info',
		description: 'Get general information about the shop',
		inputSchema: schema({}),
		async run(client) {
			const s = found((await client.graphql(QUERIES.shop)).shop, 'Shop');
			return (
				`Shop Information:\n\nName: ${s.name}\n` +
				`Domain: ${(s.primaryDomain && s.primaryDomain.host) || s.myshopifyDomain}\nEmail: ${s.email}\n` +
				`Currency: ${s.currencyCode}\nMoney Format: ${(s.currencyFormats && s.currencyFormats.moneyFormat) || 'N/A'}\n` +
				`Country: ${(s.shopAddress && s.shopAddress.country) || 'N/A'}\nTimezone: ${s.ianaTimezone}\n` +
				`Plan: ${(s.plan && s.plan.publicDisplayName) || 'N/A'}\nCreated: ${day(s.createdAt)}\n` +
				`Tax Shipping: ${yes(s.taxShipping)}\nTaxes Included: ${yes(s.taxesIncluded)}`
			);
		},
	},
	{
		name: 'get_sales_summary',
		description: 'Get sales summary and statistics (paid orders)',
		inputSchema: schema({ date_from: string('Start date (ISO 8601)'), date_to: string('End date (ISO 8601)') }),
		run: salesSummary,
	},
	{
		name: 'get_best_sellers',
		description: 'Analyze best-selling products',
		inputSchema: schema({
			limit: number('Number of top products (default: 10, max: 100)'),
			days: number('Number of days to analyze (default: 30)'),
		}),
		run: bestSellers,
	},
	{
		name: 'get_locations',
		description: 'Get shop locations',
		inputSchema: schema(paging(100, 50)),
		async run(client, args) {
			const data = await client.graphql(QUERIES.locations, pageArgs(args, 100, 50));
			return listing('Shop Locations', data.locations, (l) => {
				const a = l.address || {};
				return (
					`• ${l.name} (ID: ${short(l.id)})\n  Active: ${yes(l.isActive)}\n` +
					`  Address: ${[a.address1, a.city].filter(Boolean).join(', ')}\n  ${a.province || ''}, ${a.country || ''} ${a.zip || ''}\n` +
					`  Phone: ${a.phone || 'N/A'}`
				);
			});
		},
	},
	{
		name: 'list_collections',
		description: 'List collections (smart and custom)',
		inputSchema: schema({
			...paging(250),
			collection_type: string('Type of collection', { enum: ['smart', 'custom'] }),
		}),
		async run(client, args) {
			const query = args.collection_type ? `collection_type:${quote(args.collection_type)}` : null;
			const data = await client.graphql(QUERIES.collections, { ...pageArgs(args, 250), query });
			return listing('Collections', data.collections, (c) =>
				`• ${c.title} (ID: ${short(c.id)})\n  Handle: ${c.handle}\n` +
				`  Products: ${c.productsCount ? c.productsCount.count : 'N/A'}\n  Sort Order: ${words(c.sortOrder)}`
			);
		},
	},
	{
		name: 'get_collection_products',
		description: 'Get the products in a specific collection',
		inputSchema: schema({ collection_id: string('The collection ID'), ...paging(200) }, ['collection_id']),
		async run(client, args) {
			const id = gid(required(args, 'collection_id'), 'Collection');
			const data = await client.graphql(QUERIES.collectionProducts, { id, ...pageArgs(args, 200) });
			const c = found(data.collection, 'Collection');
			return listing(`Products in Collection ${c.title}`, c.products, productRow);
		},
	},
	{
		name: 'list_discounts',
		description: 'List discounts, both codes and automatic ones',
		inputSchema: schema(paging(100)),
		async run(client, args) {
			const data = await client.graphql(QUERIES.discounts, pageArgs(args, 100));
			return listing('Discounts', data.discountNodes, ({ id, discount: d }) =>
				`• ${d.title} (ID: ${id})\n  Kind: ${d.__typename.replace('Discount', '')}\n` +
				`  Status: ${words(d.status)}\n  Summary: ${d.summary || 'N/A'}`
			);
		},
	},
	{
		name: 'get_discount',
		description: 'Get details about a specific discount',
		inputSchema: schema({ discount_id: string('The discount ID from list_discounts') }, ['discount_id']),
		async run(client, args) {
			const id = gid(
				required(args, 'discount_id'),
				'DiscountNode',
				'DiscountCodeNode',
				'DiscountAutomaticNode'
			);
			const node = found((await client.graphql(QUERIES.discount, { id })).discountNode, 'Discount');
			const d = node.discount;
			return (
				`Discount: ${d.title}\nID: ${node.id}\nStatus: ${words(d.status)}\nSummary: ${d.summary || 'N/A'}\n` +
				`Usage Limit: ${d.usageLimit || 'Unlimited'}\nOnce Per Customer: ${yes(d.appliesOncePerCustomer)}\n` +
				`Starts: ${day(d.startsAt)}\nEnds: ${d.endsAt ? day(d.endsAt) : 'Never'}` +
				(d.codes
					? `\n\nDiscount Codes:\n` +
						d.codes.nodes.map((c) => `  - ${c.code} (Uses: ${c.asyncUsageCount})`).join('\n') +
						cut(d.codes, 'codes')
					: '')
			);
		},
	},
	{
		name: 'get_product_metafields',
		description: 'Get metafields for a product',
		inputSchema: schema({ product_id: string('The product ID'), ...paging(250, 50) }, ['product_id']),
		async run(client, args) {
			const id = gid(required(args, 'product_id'), 'Product');
			const data = await client.graphql(QUERIES.metafields, { id, ...pageArgs(args, 250, 50) });
			return listing(`Metafields for Product ${short(id)}`, found(data.product, 'Product').metafields, (f) =>
				`• ${f.namespace}.${f.key}\n  Type: ${f.type}\n  Value: ${JSON.stringify(f.value)}\n  Updated: ${day(f.updatedAt)}`
			);
		},
	},
	{
		name: 'list_fulfillment_services',
		description: 'List all fulfillment services',
		inputSchema: schema({}),
		async run(client) {
			const services = found((await client.graphql(QUERIES.fulfillmentServices)).shop, 'Shop').fulfillmentServices;
			return (
				`Fulfillment Services (${services.length}):\n\n` +
				services
					.map(
						(s) =>
							`• ${s.serviceName} (ID: ${short(s.id)})\n  Handle: ${s.handle}\n` +
							`  Tracking Support: ${yes(s.trackingSupport)}\n  Inventory Management: ${yes(s.inventoryManagement)}`
					)
					.join('\n\n')
			);
		},
	},
	{
		name: 'get_shipping_zones',
		description: 'Get shipping zones and rates, by delivery profile',
		inputSchema: schema(paging(2, 2)),
		async run(client, args) {
			const data = await client.graphql(QUERIES.shippingZones, pageArgs(args, 2, 2));
			return listing('Delivery Profiles', data.deliveryProfiles, (profile) =>
				`Profile: ${profile.name}` +
				profile.profileLocationGroups
					.map(
						(group) =>
							group.locationGroupZones.nodes
								.map(
									({ zone, methodDefinitions }) =>
										`\n• ${zone.name} (ID: ${short(zone.id)})\n` +
										`  Countries: ${zone.countries.map((c) => c.name).join(', ')}\n  Rates: ` +
										methodDefinitions.nodes
											.map(
												(m) =>
													`${m.name}${m.rateProvider && m.rateProvider.price ? ` ${amount(m.rateProvider.price)}` : ' (carrier calculated)'}${m.active ? '' : ' (inactive)'}`
											)
											.join('; ') +
										cut(methodDefinitions, 'rates')
								)
								.join('') + cut(group.locationGroupZones, 'zones')
					)
					.join('')
			);
		},
	},
	{
		name: 'find_broken_links',
		description:
			'Find dead links to this store: menus, pages, blog posts and descriptions that point to a deleted, draft, archived or hidden page. Links set in the theme editor and links to other websites are not checked.',
		inputSchema: schema({}),
		run: brokenLinks,
	},
];
