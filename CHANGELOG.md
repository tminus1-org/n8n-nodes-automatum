# Changelog

## 0.1.3

- Credentials: request the `read:webhooks` and `write:webhooks` scopes, which the Automatum Trigger needs. Existing keys continue to work.

## 0.1.2

- Metering: choose AWS or Azure Marketplace, send the marketplace vendor, keep decimal units for Azure, require the Azure plan ID, and add an optional idempotency key (needs Usage Time). Saved nodes without the new field stay AWS.
- Credentials: a failed token exchange no longer includes the request (and so the client secret) in the error.

## 0.1.1

- Publish through npm trusted publishing (no stored token).

## 0.1.0

- First release: Automatum Trigger and Automatum action node.
