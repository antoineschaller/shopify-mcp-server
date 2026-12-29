#!/usr/bin/env node
// Validates every query of the server against Shopify's published Admin API schema.
// Reads the schema only (introspection on shopify.dev): no store, no token.
import { buildClientSchema, getIntrospectionQuery, parse, validate, specifiedRules, NoDeprecatedCustomRule } from 'graphql';

import { API_VERSION } from '../lib/shopify.js';
import { QUERIES } from '../lib/tools.js';

const response = await fetch(`https://shopify.dev/admin-graphql-direct-proxy/${API_VERSION}`, {
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify({ query: getIntrospectionQuery() }),
	signal: AbortSignal.timeout(60000),
});
if (!response.ok) throw new Error(`Schema download failed: ${response.status}`);
const schema = buildClientSchema((await response.json()).data);

let failures = 0;
for (const [name, query] of Object.entries(QUERIES)) {
	const errors = validate(schema, parse(query), [...specifiedRules, NoDeprecatedCustomRule]);
	for (const error of errors) console.log(`${name}: ${error.message}`);
	failures += errors.length ? 1 : 0;
}
console.log(`${Object.keys(QUERIES).length - failures}/${Object.keys(QUERIES).length} queries valid on ${API_VERSION}`);
process.exit(failures ? 1 : 0);
