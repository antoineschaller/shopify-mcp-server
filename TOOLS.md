# MCP Shopify: tools reference

Every tool only reads. When `SHOPIFY_STORES` names several stores, every tool also takes `store`: a name, or `all` (not with an ID or a cursor). IDs are the numbers shown by the list tools; a Shopify `gid://` ID of the right kind also works. Lists answer with a cursor when there is more: pass it as `after`.

### `list_products`

List products from your Shopify store.

- `limit` (optional): Number of results per page (default: 10, max: 200).
- `after` (optional): Cursor from the previous page, to read the next one.
- `product_type` (optional): Filter by product type.
- `vendor` (optional): Filter by vendor.
- `status` (optional): Filter by status (active, archived, draft). One of: active, archived, draft.
- `collection_id` (optional): Filter by collection ID.

### `get_product`

Get detailed information about a specific product.

- `product_id` (required): The product ID.

### `search_products`

Search products by title, SKU or other text.

- `query` (required): Search text.
- `limit` (optional): Number of results per page (default: 10, max: 200).
- `after` (optional): Cursor from the previous page, to read the next one.

### `get_product_variants`

Get the variants of a specific product (first 100).

- `product_id` (required): The product ID.

### `get_inventory_levels`

Get available inventory, for one location or across locations.

- `location_id` (optional): Location ID (optional).
- `limit` (optional): Number of results per page (default: 10, max: 40).
- `after` (optional): Cursor from the previous page, to read the next one.

### `list_orders`

List orders, newest first. Open orders unless status says otherwise. Shopify shows the last 60 days unless the app has read_all_orders.

- `limit` (optional): Number of results per page (default: 10, max: 100).
- `after` (optional): Cursor from the previous page, to read the next one.
- `status` (optional): Filter by status (default: open). One of: open, closed, cancelled, any.
- `financial_status` (optional): Filter by payment status. One of: authorized, pending, paid, partially_paid, refunded, voided, partially_refunded, unpaid.
- `fulfillment_status` (optional): Filter by fulfillment status. One of: shipped, partial, unshipped, unfulfilled, fulfilled.
- `created_at_min` (optional): Orders created after this date (ISO 8601).
- `created_at_max` (optional): Orders created before this date (ISO 8601).

### `get_order`

Get detailed information about a specific order.

- `order_id` (required): The order ID.

### `get_order_transactions`

Get transactions for a specific order.

- `order_id` (required): The order ID.

### `list_customers`

List customers from your Shopify store.

- `limit` (optional): Number of results per page (default: 10, max: 200).
- `after` (optional): Cursor from the previous page, to read the next one.
- `created_at_min` (optional): Customers created after this date (ISO 8601).
- `created_at_max` (optional): Customers created before this date (ISO 8601).

### `get_customer`

Get detailed information about a specific customer.

- `customer_id` (required): The customer ID.

### `search_customers`

Search customers by name, email, or phone.

- `query` (required): Search text.
- `limit` (optional): Number of results per page (default: 10, max: 200).
- `after` (optional): Cursor from the previous page, to read the next one.

### `get_customer_orders`

Get the orders of a specific customer, newest first.

- `customer_id` (required): The customer ID.
- `limit` (optional): Number of results per page (default: 10, max: 100).
- `after` (optional): Cursor from the previous page, to read the next one.

### `get_shop_info`

Get general information about the shop.

No arguments.

### `get_sales_summary`

Get sales summary and statistics (paid orders).

- `date_from` (optional): Start date (ISO 8601).
- `date_to` (optional): End date (ISO 8601).

### `get_best_sellers`

Analyze best-selling products.

- `limit` (optional): Number of top products (default: 10, max: 100).
- `days` (optional): Number of days to analyze (default: 30).

### `get_locations`

Get shop locations.

- `limit` (optional): Number of results per page (default: 50, max: 100).
- `after` (optional): Cursor from the previous page, to read the next one.

### `list_collections`

List collections (smart and custom).

- `limit` (optional): Number of results per page (default: 10, max: 250).
- `after` (optional): Cursor from the previous page, to read the next one.
- `collection_type` (optional): Type of collection. One of: smart, custom.

### `get_collection_products`

Get the products in a specific collection.

- `collection_id` (required): The collection ID.
- `limit` (optional): Number of results per page (default: 10, max: 200).
- `after` (optional): Cursor from the previous page, to read the next one.

### `list_discounts`

List discounts, both codes and automatic ones.

- `limit` (optional): Number of results per page (default: 10, max: 100).
- `after` (optional): Cursor from the previous page, to read the next one.

### `get_discount`

Get details about a specific discount.

- `discount_id` (required): The discount ID from list_discounts.

### `get_product_metafields`

Get metafields for a product.

- `product_id` (required): The product ID.
- `limit` (optional): Number of results per page (default: 50, max: 250).
- `after` (optional): Cursor from the previous page, to read the next one.

### `list_fulfillment_services`

List all fulfillment services.

No arguments.

### `get_shipping_zones`

Get shipping zones and rates, by delivery profile.

- `limit` (optional): Number of results per page (default: 2, max: 2).
- `after` (optional): Cursor from the previous page, to read the next one.

### `find_broken_links`

Find dead links to this store: menus, pages, blog posts and descriptions that point to a deleted, draft, archived or hidden page. A dead address that already has a URL redirect is left out. Links set in the theme editor and links to other websites are not checked. Needs `read_products`, `read_content` and `read_online_store_navigation`.

No arguments.
