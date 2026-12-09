import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { automatumRequest } from '../Automatum/GenericFunctions';

export const EVENTS = [
	{
		name: 'Subscription Created',
		value: 'entitlement.created',
		description: 'A buyer subscribed on a cloud marketplace',
	},
	{
		name: 'Subscription Updated',
		value: 'entitlement.updated',
		description: 'A subscription changed, for example a renewal',
	},
	{
		name: 'Subscription Cancelled',
		value: 'entitlement.cancelled',
		description: 'A subscription was cancelled',
	},
	{
		name: 'Private Offer Created',
		value: 'private_offer.created',
		description: 'A private offer was created',
	},
	{
		name: 'Metering Submitted',
		value: 'metering.submitted',
		description: 'A usage record was sent to the marketplace',
	},
	{
		name: 'Metering Failed',
		value: 'metering.failed',
		description: 'The marketplace rejected a usage record',
	},
];

/** True when `signature` is `sha256=<hex HMAC-SHA256 of body with secret>`. */
export function isValidSignature(
	body: string,
	secret: string,
	signature: string | undefined,
): boolean {
	if (!signature) return false;
	const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`);
	const received = Buffer.from(signature);
	return expected.length === received.length && timingSafeEqual(expected, received);
}

export class AutomatumTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Automatum Trigger',
		name: 'automatumTrigger',
		icon: {
			light: 'file:../Automatum/automatum.svg',
			dark: 'file:../Automatum/automatum.dark.svg',
		},
		group: ['trigger'],
		version: [1],
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when a cloud marketplace event happens in Automatum',
		defaults: { name: 'Automatum Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'automatumApi', required: true }],
		webhooks: [
			{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' },
		],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				options: EVENTS,
				default: ['entitlement.created'],
				description: 'The events that start the workflow',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (!data.webhookId) return false;
				try {
					await automatumRequest.call(this, 'GET', `/webhooks/${data.webhookId}`);
					return true;
				} catch {
					delete data.webhookId;
					delete data.webhookSecret;
					return false;
				}
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				const secret = randomBytes(32).toString('hex');
				const webhook = (await automatumRequest.call(this, 'POST', '/webhooks', {
					name: `n8n: ${this.getWorkflow().name ?? 'workflow'}`.slice(0, 100),
					url: this.getNodeWebhookUrl('default'),
					events: this.getNodeParameter('events') as string[],
					secret,
				})) as IDataObject;
				if (!webhook?.id) return false;
				data.webhookId = webhook.id;
				data.webhookSecret = secret;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (data.webhookId) {
					try {
						await automatumRequest.call(this, 'DELETE', `/webhooks/${data.webhookId}`);
					} catch (error) {
						this.logger.warn(
							`Automatum: could not delete webhook ${data.webhookId}: ${(error as Error).message}`,
						);
						return false;
					}
				}
				delete data.webhookId;
				delete data.webhookSecret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as ReturnType<IWebhookFunctions['getRequestObject']> & {
			rawBody?: Buffer;
		};
		const body = this.getBodyData();
		const secret = this.getWorkflowStaticData('node').webhookSecret as string | undefined;

		// Reject calls that do not carry Automatum's signature for this webhook.
		if (secret) {
			const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(body);
			if (
				!isValidSignature(
					raw,
					secret,
					this.getHeaderData()['x-automatum-signature'] as string | undefined,
				)
			) {
				this.getResponseObject().status(401).send('Invalid signature');
				return { noWebhookResponse: true };
			}
		}

		const events = this.getNodeParameter('events') as string[];
		if (typeof body.type === 'string' && !events.includes(body.type)) {
			return { webhookResponse: 'ignored' };
		}
		return { workflowData: [this.helpers.returnJsonArray(body)] };
	}
}
