# MCP Shopify

A small, **read-only** Model Context Protocol (MCP) server for Shopify: an AI assistant can read products, inventory, orders, customers, collections, discounts and shipping settings. It cannot change anything.

Two things it does that Shopify's own chat connector did not do on 29 December 2026:

- **Ask several stores in one question.** See [Several stores](#several-stores).
- **Find dead links** in your menus, pages, blog posts and descriptions. Ask: "Are there dead links in my store?"

## You may want an official tool instead

| Your need | Use |
|---|---|
| Run your own store from Claude, with changes | [Shopify connector for Claude](https://help.shopify.com/en/manual/ai-powered-tools/connecting-ai-tools/shopify-connector-for-claude) (official) |
| Query or change a store from a coding agent | [Shopify AI Toolkit](https://shopify.dev/docs/apps/build/ai-toolkit) with [`shopify store execute`](https://shopify.dev/docs/api/shopify-cli/store/store-execute) (official) |
| A self-hosted MCP server that also writes | [shopify-mcp](https://github.com/GeLi2001/shopify-mcp) or [cob-shopify-mcp](https://github.com/callobuzz/cob-shopify-mcp) (community) |

This server is useful when you want tools that can only read, several stores in one chat, or the dead-link check. With a coding agent, the Shopify CLI can also reach several stores, one command per store.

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

**Scopes:** `read_products`, `read_inventory`, `read_locations`, `read_orders`, `read_customers`, `read_discounts`, `read_shipping`, for fulfillment services `read_fulfillments`, and for the dead-link check `read_content` (pages and blog posts) and `read_online_store_navigation` (menus and URL redirects). Grant only what you use, with these exceptions: order lists also read the customer's name (`read_customers`), and the two reports also read product IDs (`read_products`). Shopify shows orders of the last 60 days unless the app also has `read_all_orders`. Customer fields need [protected customer data access](https://shopify.dev/docs/apps/launch/protected-customer-data).

### Several stores

Name your stores, then give each one its own variables:

```bash
export SHOPIFY_STORES=north,south
export SHOPIFY_NORTH_DOMAIN=north-shop.myshopify.com
export SHOPIFY_NORTH_CLIENT_ID=...
export SHOPIFY_NORTH_CLIENT_SECRET=...
export SHOPIFY_SOUTH_DOMAIN=south-shop.myshopify.com
export SHOPIFY_SOUTH_CLIENT_ID=...
export SHOPIFY_SOUTH_CLIENT_SECRET=...
```

`_ACCESS_TOKEN` works in place of the ID and secret. Every tool then takes a `store`: one of the names, or `all` to ask every store and label each answer. A store's credentials are only ever sent to that store. Amounts are reported per store and never added across currencies.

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

All 24 tools only read. See [TOOLS.md](TOOLS.md) for their arguments.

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
- `find_broken_links`

## How it behaves

- Uses the GraphQL Admin API, version 2026-10, and warns if Shopify answers with another version.
- Lists are paged: each answer that has more results gives a cursor to pass as `after`.
- When Shopify throttles, it waits and retries, then reports an error.
- The dead-link check compares your store's own records; it opens no web page. It does not see links set in the theme editor, links to other websites, or whether a collection is hidden. A link that uses a domain other than your primary or `myshopify.com` one counts as another website. An address with a language prefix is not judged when only its handle is unknown, as handles can be translated. It names each part it could not read.
- The two reports read at most 1000 orders in about 45 seconds, and say `PARTIAL` when there was more.
- What the tools return, including customer names, emails and addresses, goes to the AI model you use.

## Development

```bash
npm test              # made-up Shopify answers, no store needed
npm run check:schema  # validates the queries against Shopify's published schema
```

## License

MIT
