# n8n-nodes-automatum

n8n community nodes for [Automatum](https://www.automatum.io), the platform
that helps software companies sell on AWS, Azure and Google Cloud
marketplaces.

Use them to start workflows from marketplace events (new subscriptions,
cancellations, private offers, failed metering) and to manage customers,
subscriptions, private offers and usage metering from n8n.

[Installation](#installation) · [Credentials](#credentials) ·
[Nodes](#nodes) · [Compatibility](#compatibility) · [Resources](#resources)

## Installation

Follow the [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/)
in the n8n documentation. In n8n, go to **Settings > Community Nodes**, click
**Install**, and enter `n8n-nodes-automatum`.

## Credentials

1. In Automatum, go to **Settings > Integrations > API Access**.
2. Create an OAuth application. Copy its **Client ID** and **Client Secret**.
3. In n8n, create an **Automatum API** credential and paste both values.
   Leave **API URL** at its default.

n8n exchanges the client ID and secret for a one-hour access token and renews
it automatically.

## Nodes

### Automatum Trigger

Starts a workflow when one of these events happens:

| Event | When |
|---|---|
| Subscription Created | A buyer subscribes on a cloud marketplace |
| Subscription Updated | A subscription changes, for example a renewal |
| Subscription Cancelled | A subscription is cancelled |
| Private Offer Created | A private offer is created |
| Metering Submitted | A usage record is sent to the marketplace |
| Metering Failed | The marketplace rejects a usage record |

When you activate the workflow, the node registers a webhook in Automatum
with a random secret. It rejects any request that does not carry a valid
`X-Automatum-Signature` for that secret. Deactivating the workflow removes the
webhook.

### Automatum

| Resource | Operations |
|---|---|
| Customer | Create, Find (by contact email, company name or cloud identifier), Get, Get Many |
| Subscription | Get, Get Many |
| Private Offer | Get, Get Many |
| Metering Event | Submit (reports usage for a customer and pricing dimension) |

The node can also be used as a tool by n8n AI agents.

## Compatibility

Built and tested with n8n nodes API version 1 and `n8n-workflow` 3.5.

## Resources

- [Automatum API documentation](https://docs.automatum.io/api/overview)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- Support: hello@automatum.io
