// Credentials and store domain, from the environment (preferred) or the command line.

const DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

function flag(argv, name) {
	const found = argv.find((arg) => arg.startsWith(`--${name}=`));
	return found ? found.slice(name.length + 3) : undefined;
}

export function readConfig(env = process.env, argv = process.argv.slice(2)) {
	const warnings = [];
	const tokenFlag = flag(argv, 'accessToken');
	if (tokenFlag) {
		warnings.push(
			'Warning: --accessToken puts the token in the process list, readable by other programs on this computer. Use the SHOPIFY_ACCESS_TOKEN environment variable.'
		);
	}
	const accessToken = env.SHOPIFY_ACCESS_TOKEN || tokenFlag;
	const clientId = env.SHOPIFY_CLIENT_ID;
	const clientSecret = env.SHOPIFY_CLIENT_SECRET;
	const rawDomain = env.SHOPIFY_DOMAIN || flag(argv, 'domain');

	if (!rawDomain || !(accessToken || (clientId && clientSecret))) {
		throw new Error(
			'SHOPIFY_DOMAIN and either SHOPIFY_ACCESS_TOKEN, or SHOPIFY_CLIENT_ID with SHOPIFY_CLIENT_SECRET, are required.'
		);
	}
	// A wrapped paste would end up quoted in an HTTP header error.
	for (const [name, value] of [
		['SHOPIFY_ACCESS_TOKEN', accessToken],
		['SHOPIFY_CLIENT_ID', clientId],
		['SHOPIFY_CLIENT_SECRET', clientSecret],
	]) {
		if (value && /[^\x21-\x7e]/.test(value.trim())) {
			throw new Error(`${name} contains a space, a line break or another invalid character.`);
		}
	}
	// The token is sent to this host, so nothing but a Shopify store domain is accepted.
	const domain = rawDomain.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '');
	if (!DOMAIN.test(domain)) {
		throw new Error(`SHOPIFY_DOMAIN must look like your-store.myshopify.com, got "${rawDomain}".`);
	}

	return {
		config: accessToken
			? { domain, accessToken: accessToken.trim() }
			: { domain, clientId: clientId.trim(), clientSecret: clientSecret.trim() },
		warnings,
	};
}
