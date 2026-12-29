// Several stores on one server: each call names a store, or asks them all.
// Every store keeps its own client, so one store's token is never sent to another.

// An id or a page cursor belongs to one store.
const belongsToOneStore = (key) => key === 'after' || key.endsWith('_id');

export function withStoreArgument(tool, names) {
	const needsOne = (tool.inputSchema.required || []).some(belongsToOneStore);
	return {
		...tool,
		inputSchema: {
			...tool.inputSchema,
			properties: {
				store: {
					type: 'string',
					enum: needsOne ? names : [...names, 'all'],
					description: needsOne
						? 'Which store to read'
						: 'Which store to read, or "all" to ask every store and label each answer',
				},
				...tool.inputSchema.properties,
			},
			required: ['store', ...(tool.inputSchema.required || [])],
		},
	};
}

const heading = ({ name, client }) => `=== Store ${name} (${client.config.domain}) ===`;

export async function runOnStores(stores, tool, { store, ...args }) {
	const wanted = String(store || '').toLowerCase();
	const chosen = wanted === 'all' ? stores : stores.filter((s) => s.name.toLowerCase() === wanted);
	if (!chosen.length) {
		throw new Error(`Say which store: ${stores.map((s) => s.name).join(', ')}, or "all".`);
	}
	if (wanted === 'all') {
		const own = Object.keys(args).find((key) => belongsToOneStore(key) && args[key]);
		if (own) throw new Error(`${own} belongs to one store: name the store instead of "all".`);
	}
	// Each store has its own rate limit, so they are read side by side.
	const settled = await Promise.allSettled(chosen.map((s) => tool.run(s.client, args)));
	const text = settled
		.map((result, i) => {
			const body = result.status === 'fulfilled' ? result.value : `Error: ${result.reason.message}`;
			return `${heading(chosen[i])}\n${body}`;
		})
		.join('\n\n');
	return { text, failed: settled.every((result) => result.status === 'rejected') };
}
