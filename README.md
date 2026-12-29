# MCP Shopify

A small, **read-only** Model Context Protocol (MCP) server for one Shopify store: an AI assistant can read products, inventory, orders, customers, collections, discounts and shipping settings. It cannot change anything.

## You may want an official tool instead

| Your need | Use |
|---|---|
| Run your own store from Claude, with changes | [Shopify connector for Claude](https://help.shopify.com/en/manual/ai-powered-tools/connecting-ai-tools/shopify-connector-for-claude) (official) |
| Query or change a store from a coding agent | [Shopify AI Toolkit](https://shopify.dev/docs/apps/build/ai-toolkit) with [`shopify store execute`](https://shopify.dev/docs/api/shopify-cli/store/store-execute) (official) |
| A self-hosted MCP server that also writes | [shopify-mcp](https://github.com/GeLi2001/shopify-mcp) or [cob-shopify-mcp](https://github.com/callobuzz/cob-shopify-mcp) (community) |

This server is useful when you want a short list of tools that can only read.

## Install

```bash
npm install -g @akson/mcp-shopify
```

This page describes version 2.0.0. Check the version npm gives you with `npm view @akson/mcp-shopify version`. Versions 1.x are different: they use a retired API version.

Requires Node.js 18 or newer.

## Credentials

Create an app in the Shopify [Dev Dashboard](https://shopify.dev/docs/apps/build/dev-dashboard), give it the read scopes below, and install it on your store. Then set:

```bash
export SHOPIFY_DOMAIN=your-store.myshopify.com
export SHOPIFY_CLIENT_ID=...
export SHOPIFY_CLIENT_SECRET=...
```

The server exchanges these for a 24-hour token and renews it ([client credentials grant](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant)). This works when the app and the store belong to the same organization.

If you have an app created in the store admin before 2026, you can set `SHOPIFY_ACCESS_TOKEN` instead of the client ID and secret.

`--accessToken=` and `--domain=` also work, but a token on the command line can be read by other programs on your computer.

**Scopes:** `read_products`, `read_inventory`, `read_locations`, `read_orders`, `read_customers`, `read_discounts`, `read_shipping`, and for fulfillment services `read_fulfillments`. Grant only what you use, with these exceptions: order lists also read the customer's name (`read_customers`), and the two reports also read product IDs (`read_products`). Shopify shows orders of the last 60 days unless the app also has `read_all_orders`. Customer fields need [protected customer data access](https://shopify.dev/docs/apps/launch/protected-customer-data).

### Claude Desktop

```json
{
  "mcpServers": {
    "shopify": {
      "command": "npx",
      "args": ["-y", "@akson/mcp-shopify"],
      "env": {
        "SHOPIFY_DOMAIN": "your-store.myshopify.com",
        "SHOPIFY_CLIENT_ID": "...",
        "SHOPIFY_CLIENT_SECRET": "..."
      }
    }
  }
}
```

## Tools

All 23 tools only read. See [TOOLS.md](TOOLS.md) for their arguments.

- `list_products`
- `get_product`
- `search_products`
- `get_product_variants`
- `get_inventory_levels`
- `get_locations`
- `list_orders`
- `get_order`
- `get_order_transactions`
- `list_customers`
- `get_customer`
- `search_customers`
- `get_customer_orders`
- `get_shop_info`
- `get_sales_summary`
- `get_best_sellers`
- `list_collections`
- `get_collection_products`
- `list_discounts`
- `get_discount`
- `get_product_metafields`
- `list_fulfillment_services`
- `get_shipping_zones`

## How it behaves

- Uses the GraphQL Admin API, version 2026-10, and warns if Shopify answers with another version.
- Lists are paged: each answer that has more results gives a cursor to pass as `after`.
- When Shopify throttles, it waits and retries, then reports an error.
- The two reports read at most 1000 orders in about 45 seconds, and say `PARTIAL` when there was more.
- What the tools return, including customer names, emails and addresses, goes to the AI model you use.

## Development

```bash
npm test              # made-up Shopify answers, no store needed
npm run check:schema  # validates the queries against Shopify's published schema
```

## License

MIT
