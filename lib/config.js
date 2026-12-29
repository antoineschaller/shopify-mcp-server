// Credentials and store domain, from the environment (preferred) or the command line.

const DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

function flag(argv, name) {
	const found = argv.find((arg) => arg.startsWith(`--${name}=`));
	return found ? found.slice(name.length + 3) : undefined;
}

// One store's settings, checked. `label` names the variables in an error.
function storeConfig({ accessToken, clientId, clientSecret, rawDomain }, label) {
	if (!rawDomain || !(accessToken || (clientId && clientSecret))) {
		throw new Error(
			`${label}DOMAIN and either ${label}ACCESS_TOKEN, or ${label}CLIENT_ID with ${label}CLIENT_SECRET, are required.`
		);
	}
	// A wrapped paste would end up quoted in an HTTP header error.
	for (const [name, value] of [
		['ACCESS_TOKEN', accessToken],
		['CLIENT_ID', clientId],
		['CLIENT_SECRET', clientSecret],
	]) {
		if (value && /[^\x21-\x7e]/.test(value.trim())) {
			throw new Error(`${label}${name} contains a space, a line break or another invalid character.`);
		}
	}
	// The token is sent to this host, so nothing but a Shopify store domain is accepted.
	const domain = rawDomain.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '');
	if (!DOMAIN.test(domain)) {
		throw new Error(`${label}DOMAIN must look like your-store.myshopify.com, got "${rawDomain}".`);
	}
	return accessToken
		? { domain, accessToken: accessToken.trim() }
		: { domain, clientId: clientId.trim(), clientSecret: clientSecret.trim() };
}

// SHOPIFY_STORES=north,south, then SHOPIFY_NORTH_DOMAIN and so on for each.
function readStores(env) {
	const names = env.SHOPIFY_STORES.split(',').map((name) => name.trim()).filter(Boolean);
	const seen = new Set();
	const domains = new Set();
	const stores = names.map((name) => {
		const key = name.toUpperCase();
		if (!/^[A-Z0-9_]{1,30}$/.test(key) || key === 'ALL') {
			throw new Error(`SHOPIFY_STORES: "${name}" is not a usable store name (letters, digits and _, and not "all").`);
		}
		if (seen.has(key)) throw new Error(`SHOPIFY_STORES names "${name}" twice.`);
		seen.add(key);
		const prefix = `SHOPIFY_${key}_`;
		const config = storeConfig(
			{
				accessToken: env[`${prefix}ACCESS_TOKEN`],
				clientId: env[`${prefix}CLIENT_ID`],
				clientSecret: env[`${prefix}CLIENT_SECRET`],
				rawDomain: env[`${prefix}DOMAIN`],
			},
			prefix
		);
		if (domains.has(config.domain)) throw new Error(`Two stores of SHOPIFY_STORES have the domain ${config.domain}.`);
		domains.add(config.domain);
		return { name, config };
	});
	if (!stores.length) throw new Error('SHOPIFY_STORES names no store.');
	return stores;
}

export function readConfig(env = process.env, argv = process.argv.slice(2)) {
	const warnings = [];
	const tokenFlag = flag(argv, 'accessToken');
	if (tokenFlag) {
		warnings.push(
			'Warning: --accessToken puts the token in the process list, readable by other programs on this computer. Use the SHOPIFY_ACCESS_TOKEN environment variable.'
		);
	}
	if (env.SHOPIFY_STORES) {
		if (env.SHOPIFY_DOMAIN || flag(argv, 'domain') || env.SHOPIFY_ACCESS_TOKEN || tokenFlag) {
			warnings.push(
				'Warning: SHOPIFY_STORES is set, so the single-store settings (SHOPIFY_DOMAIN, SHOPIFY_ACCESS_TOKEN, --domain, --accessToken) are ignored.'
			);
		}
		return { stores: readStores(env), warnings };
	}
	const config = storeConfig(
		{
			accessToken: env.SHOPIFY_ACCESS_TOKEN || tokenFlag,
			clientId: env.SHOPIFY_CLIENT_ID,
			clientSecret: env.SHOPIFY_CLIENT_SECRET,
			rawDomain: env.SHOPIFY_DOMAIN || flag(argv, 'domain'),
		},
		'SHOPIFY_'
	);
	return { config, warnings };
}
