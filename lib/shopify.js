// A small client for the Shopify GraphQL Admin API: auth, rate limits, errors.

export const API_VERSION = '2026-10';

const ATTEMPTS = 5;
const TIMEOUT_MS = 30000;
const MAX_WAIT_MS = 20000;

export class ShopifyClient {
	constructor(config, deps = {}) {
		this.config = config;
		const fetch = deps.fetch || globalThis.fetch;
		// A network error can quote a header back: it is redacted like any answer.
		this.fetch = async (url, init) => {
			try {
				return await fetch(url, init);
			} catch (error) {
				const cause = error.cause && error.cause.message ? ` (${error.cause.message})` : '';
				throw new Error(`Cannot reach Shopify: ${this.redact(error.message + cause)}`);
			}
		};
		this.sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
		this.log = deps.log || ((message) => console.error(message));
		this.token = config.accessToken;
		this.expiresAt = config.accessToken ? Infinity : 0;
		this.versionWarned = false;
	}

	// No secret may reach the model or a log through an error message.
	redact(text) {
		let out = String(text);
		for (const secret of [this.token, this.config.accessToken, this.config.clientSecret]) {
			if (secret) out = out.split(secret).join('[redacted]');
		}
		return out.slice(0, 500);
	}

	async accessToken() {
		if (Date.now() < this.expiresAt) return this.token;
		// Calls made side by side share one request for a token.
		this.renewal ||= this.requestToken().finally(() => {
			this.renewal = null;
		});
		return this.renewal;
	}

	async requestToken() {
		const response = await this.fetch(`https://${this.config.domain}/admin/oauth/access_token`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
			body: new URLSearchParams({
				grant_type: 'client_credentials',
				client_id: this.config.clientId,
				client_secret: this.config.clientSecret,
			}).toString(),
			redirect: 'error',
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) {
			throw new Error(
				`Shopify refused the client credentials: ${response.status} ${this.redact(await response.text())}`
			);
		}
		const data = await response.json();
		this.token = data.access_token;
		// Renew five minutes early.
		this.expiresAt = Date.now() + Math.max(0, (data.expires_in || 3600) - 300) * 1000;
		return this.token;
	}

	async graphql(query, variables = {}) {
		let renewed = false;
		for (let attempt = 1; ; attempt++) {
			// sequential-loop: bound=5 attempts; depends-on=the previous refusal
			const response = await this.fetch(
				`https://${this.config.domain}/admin/api/${API_VERSION}/graphql.json`,
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-Shopify-Access-Token': await this.accessToken(),
					},
					body: JSON.stringify({ query, variables }),
					redirect: 'error',
					signal: AbortSignal.timeout(TIMEOUT_MS),
				}
			);

			if (response.status === 401 && !this.config.accessToken && !renewed) {
				renewed = true;
				this.expiresAt = 0;
				continue;
			}
			if (response.status === 429 && attempt < ATTEMPTS) {
				const seconds = Number(response.headers.get('Retry-After')) || 2 ** attempt;
				await this.sleep(Math.min(seconds * 1000, MAX_WAIT_MS));
				continue;
			}
			if (!response.ok) {
				throw new Error(
					`Shopify API error: ${response.status} ${response.statusText} ${this.redact(await response.text())}`
				);
			}

			const served = response.headers.get('X-Shopify-API-Version');
			if (served && served !== API_VERSION && !this.versionWarned) {
				this.versionWarned = true;
				this.log(`Warning: asked for API ${API_VERSION}, Shopify answered with ${served}. Update mcp-shopify.`);
			}

			const body = await response.json();
			if (body.errors) {
				const errors = [].concat(body.errors);
				const throttled = errors.some((e) => e.extensions && e.extensions.code === 'THROTTLED');
				if (throttled && attempt < ATTEMPTS) {
					await this.sleep(throttleWait(body));
					continue;
				}
				throw new Error(`Shopify API error: ${this.redact(errors.map((e) => e.message || e).join('; '))}`);
			}
			return body.data;
		}
	}
}

// Time for the cost bucket to refill enough for the refused query.
function throttleWait(body) {
	const cost = (body.extensions && body.extensions.cost) || {};
	const status = cost.throttleStatus || {};
	const missing = (cost.requestedQueryCost || 0) - (status.currentlyAvailable || 0);
	const seconds = missing > 0 && status.restoreRate ? Math.ceil(missing / status.restoreRate) : 2;
	return Math.min(seconds * 1000, MAX_WAIT_MS);
}
