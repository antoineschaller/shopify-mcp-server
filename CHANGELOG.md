# Changelog

All notable changes to MCP Shopify will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - not yet published

### Security
- A record ID can no longer reach another API path (`../`); only numbers and Shopify IDs of the right kind are accepted.
- The npm package contains only the server and its documents.
- The token is sent to `*.myshopify.com` domains only, is removed from error messages, and a warning is printed when it is passed on the command line.

### Changed (breaking)
- Moved from REST Admin API 2023-10 (retired) to GraphQL Admin API 2026-10.
- `list_discounts` and `get_discount` use discount IDs, not price rule IDs.
- No longer shown: variant weight, item count in order lists, marketing consent, password protection, collection type and published state, inventory update date, discount target and customer selection.
- `get_locations`, `get_shipping_zones` and `get_product_metafields` take paging arguments.

### Added
- Client credentials sign-in (`SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`), needed by apps created since 2026.
- Cursor paging on lists, waiting and retry on rate limits, request timeouts.
- Several stores on one server (`SHOPIFY_STORES`): each tool takes a `store`, or `all` for one labelled answer per store.
- `find_broken_links`: links in menus, pages, blog posts and descriptions that point to a missing, draft, archived or hidden page of the store.

### Fixed
- `get_sales_summary` always failed.
- The server exited silently when installed in a path with a space.
- Errors are now marked as errors.
- The sales reports read every page (up to 1000 orders) instead of the first 250, and leave test orders out.
- The README no longer lists write and analytics tools that never existed.

## [1.0.3] - 2024-08-04

### Fixed
- Removed ALL optional chaining operators throughout the codebase
- Fixed remaining Node.js v12 compatibility issues
- Ensured compatibility with Claude Desktop's Node.js environment

## [1.0.2] - 2024-08-04

### Fixed
- Fixed Node.js v12 compatibility by removing optional chaining operator
- Updated minimum Node.js version requirement to 12.0.0

## [1.0.1] - 2024-08-04

### Fixed
- Fixed bin command to match package name (`mcp-shopify` instead of `shopify-mcp-server`)
- Updated all documentation to use correct command name
- Fixed npx execution issue

## [1.0.0] - 2024-08-04

### Added
- Initial release of MCP Shopify
- 22 comprehensive tools for Shopify store management
- Product management tools (list, search, create, update, delete)
- Order management tools (list, update, fulfill, cancel)
- Customer management tools (list, search, create)
- Inventory management capabilities
- Analytics and reporting tools
- Collection management
- Discount code creation
- Location listing
- Full ES module support
- Environment variable configuration
- Command-line argument support
- Claude Desktop integration
- Comprehensive error handling
- Automatic rate limit handling
- Detailed documentation and examples

### Technical Details
- Built with Model Context Protocol (MCP) SDK
- Uses Shopify Admin API version 2023-10
- Supports Node.js 14.0.0 and higher
- Zero runtime dependencies (besides MCP SDK)

[1.0.0]: https://github.com/antoineschaller/shopify-mcp-server/releases/tag/v1.0.0