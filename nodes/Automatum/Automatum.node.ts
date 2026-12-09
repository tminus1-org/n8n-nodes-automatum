import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { automatumList, automatumRequest } from './GenericFunctions';

const show = (resource: string, operation?: string[]) => ({
	show: { resource: [resource], ...(operation ? { operation } : {}) },
});

const listFields = (resource: string) => [
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean' as const,
		displayOptions: show(resource, ['getAll']),
		default: false,
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number' as const,
		displayOptions: { show: { resource: [resource], operation: ['getAll'], returnAll: [false] } },
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
	},
];

const idField = (resource: string, label: string) => ({
	displayName: `${label} ID`,
	name: 'id',
	type: 'string' as const,
	required: true,
	displayOptions: show(resource, ['get']),
	default: '',
});

const customerName = (c: IDataObject) => {
	const company = (c.details as IDataObject | undefined)?.company as IDataObject | undefined;
	return String(company?.name || c.cloudIdentifier || c.id);
};

const customerMatches = (c: IDataObject, term: string) => {
	const t = term.toLowerCase();
	const details = (c.details as IDataObject | undefined) ?? {};
	const company = details.company as IDataObject | undefined;
	const contacts = (details.contacts as IDataObject[] | undefined) ?? [];
	return [c.cloudIdentifier, company?.name, ...contacts.map((x) => x.email)].some(
		(v) => typeof v === 'string' && v.toLowerCase() === t,
	);
};

const PATHS: Record<string, string> = {
	customer: '/api/v1/customers',
	entitlement: '/api/v1/entitlements',
	privateOffer: '/api/v1/private-offers',
};

export class Automatum implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Automatum',
		name: 'automatum',
		icon: { light: 'file:automatum.svg', dark: 'file:automatum.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Manage cloud marketplace customers, subscriptions, private offers and usage metering with Automatum',
		defaults: { name: 'Automatum' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'automatumApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Customer', value: 'customer' },
					{ name: 'Metering Event', value: 'metering' },
					{ name: 'Private Offer', value: 'privateOffer' },
					{ name: 'Subscription', value: 'entitlement' },
				],
				default: 'customer',
			},

			// Customer
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: show('customer'),
				options: [
					{
						name: 'Create',
						value: 'create',
						description: 'Create a customer',
						action: 'Create a customer',
					},
					{
						name: 'Find',
						value: 'find',
						description: 'Find customers by contact email, company name or cloud identifier',
						action: 'Find customers',
					},
					{ name: 'Get', value: 'get', description: 'Get a customer', action: 'Get a customer' },
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'Get many customers',
						action: 'Get many customers',
					},
				],
				default: 'create',
			},
			idField('customer', 'Customer'),
			...listFields('customer'),
			{
				displayName: 'Search Term',
				name: 'term',
				type: 'string',
				required: true,
				displayOptions: show('customer', ['find']),
				default: '',
				description: 'Exact contact email, company name or cloud identifier (not case-sensitive)',
			},
			{
				displayName: 'Company Name',
				name: 'companyName',
				type: 'string',
				required: true,
				displayOptions: show('customer', ['create']),
				default: '',
			},
			{
				displayName: 'Contact Name',
				name: 'contactName',
				type: 'string',
				required: true,
				displayOptions: show('customer', ['create']),
				default: '',
			},
			{
				displayName: 'Contact Email',
				name: 'contactEmail',
				type: 'string',
				placeholder: 'name@email.com',
				required: true,
				displayOptions: show('customer', ['create']),
				default: '',
			},
			{
				displayName: 'Contact Phone',
				name: 'contactPhone',
				type: 'string',
				required: true,
				displayOptions: show('customer', ['create']),
				default: '',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				displayOptions: show('customer', ['create']),
				default: {},
				options: [
					{
						displayName: 'Cloud Identifier',
						name: 'cloudIdentifier',
						type: 'string',
						default: '',
						description: 'The buyer ID from the cloud marketplace',
					},
					{
						displayName: 'Country Code',
						name: 'countryCode',
						type: 'string',
						default: '',
						description: 'Two-letter code, for example US or AU',
					},
					{ displayName: 'Website', name: 'website', type: 'string', default: '' },
				],
			},

			// Subscription (entitlement)
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: show('entitlement'),
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Get a subscription',
						action: 'Get a subscription',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'Get many subscriptions',
						action: 'Get many subscriptions',
					},
				],
				default: 'getAll',
			},
			idField('entitlement', 'Subscription'),
			...listFields('entitlement'),

			// Private offer
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: show('privateOffer'),
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Get a private offer',
						action: 'Get a private offer',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'Get many private offers',
						action: 'Get many private offers',
					},
				],
				default: 'getAll',
			},
			idField('privateOffer', 'Private Offer'),
			...listFields('privateOffer'),

			// Metering
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: show('metering'),
				options: [
					{
						name: 'Submit',
						value: 'submit',
						description: 'Report usage for a customer to the cloud marketplace',
						action: 'Submit a metering event',
					},
				],
				default: 'submit',
			},
			{
				displayName: 'Customer Name or ID',
				name: 'customerId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getCustomers' },
				required: true,
				displayOptions: show('metering', ['submit']),
				default: '',
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Marketplace',
				name: 'marketplace',
				type: 'options',
				required: true,
				displayOptions: show('metering', ['submit']),
				options: [
					{ name: 'AWS Marketplace', value: 'aws' },
					{ name: 'Azure Marketplace', value: 'azure' },
				],
				default: 'aws',
				description: 'Where the customer bought the product',
			},
			{
				displayName: 'Dimension',
				name: 'dimension',
				type: 'string',
				required: true,
				displayOptions: show('metering', ['submit']),
				default: '',
				placeholder: 'api_calls',
				description: 'The pricing dimension key from your marketplace listing',
			},
			{
				displayName: 'Azure Plan ID',
				name: 'planId',
				type: 'string',
				required: true,
				displayOptions: { show: { resource: ['metering'], operation: ['submit'], marketplace: ['azure'] } },
				default: '',
				description: 'The plan ID of the Azure offer the customer bought',
			},
			{
				displayName: 'Units',
				name: 'units',
				type: 'number',
				required: true,
				typeOptions: { minValue: 0 },
				displayOptions: show('metering', ['submit']),
				default: 1,
				description: 'AWS needs a whole number. Azure accepts decimals.',
			},
			{
				displayName: 'Additional Fields',
				name: 'meteringFields',
				type: 'collection',
				placeholder: 'Add Field',
				displayOptions: show('metering', ['submit']),
				default: {},
				options: [
					{
						displayName: 'Idempotency Key',
						name: 'incrementId',
						type: 'string',
						default: '',
						description:
							'A unique ID for this usage, for example your own event ID. If the same key is sent again, Automatum does not count the units twice. Needs Usage Time.',
					},
					{
						displayName: 'License ARN',
						name: 'licenseArn',
						type: 'string',
						default: '',
						description: 'AWS only. Use it when the customer has more than one active agreement.',
					},
					{
						displayName: 'Listing ID',
						name: 'listingId',
						type: 'string',
						default: '',
						description: 'Use it when the customer has more than one listing',
					},
					{
						displayName: 'Usage Time',
						name: 'reportingDate',
						type: 'dateTime',
						default: '',
						description:
							'When the usage happened. Defaults to now. Must be less than 24 hours ago.',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			async getCustomers(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const customers = await automatumList.call(this, PATHS.customer);
				return customers.map((c) => ({ name: customerName(c), value: String(c.id) }));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				let result: IDataObject | IDataObject[];

				if (operation === 'get') {
					const id = encodeURIComponent(this.getNodeParameter('id', i) as string);
					result = (await automatumRequest.call(
						this,
						'GET',
						`${PATHS[resource]}/${id}`,
					)) as IDataObject;
				} else if (operation === 'getAll') {
					const returnAll = this.getNodeParameter('returnAll', i) as boolean;
					const limit = returnAll ? undefined : (this.getNodeParameter('limit', i) as number);
					result = await automatumList.call(this, PATHS[resource], limit);
				} else if (resource === 'customer' && operation === 'find') {
					const term = this.getNodeParameter('term', i) as string;
					// ponytail: the API has no search filter, so this filters the full list client-side.
					// Move it to a server-side filter if customer lists grow into the thousands.
					result = (await automatumList.call(this, PATHS.customer)).filter((c) =>
						customerMatches(c, term),
					);
				} else if (resource === 'customer' && operation === 'create') {
					const extra = this.getNodeParameter('additionalFields', i) as IDataObject;
					result = (await automatumRequest.call(this, 'POST', PATHS.customer, {
						...(extra.cloudIdentifier ? { cloudIdentifier: extra.cloudIdentifier } : {}),
						details: {
							company: {
								name: this.getNodeParameter('companyName', i),
								website: extra.website,
								countryCode: extra.countryCode,
							},
							contacts: [
								{
									name: this.getNodeParameter('contactName', i),
									email: this.getNodeParameter('contactEmail', i),
									phone: this.getNodeParameter('contactPhone', i),
								},
							],
						},
					})) as IDataObject;
				} else if (resource === 'metering' && operation === 'submit') {
					const extra = this.getNodeParameter('meteringFields', i) as IDataObject;
					// An expression can return a number (even 0); treat any non-empty value as a key.
					const rawKey = extra.incrementId;
					const incrementId =
						rawKey === undefined || rawKey === null || String(rawKey).trim() === ''
							? undefined
							: String(rawKey).trim();
					// Nodes saved before the Marketplace field existed are AWS.
					const marketplace = this.getNodeParameter('marketplace', i, 'aws') as string;
					const units = this.getNodeParameter('units', i) as number;
					if (typeof units !== 'number' || !Number.isFinite(units) || units < 0) {
						throw new NodeOperationError(this.getNode(), 'Units must be a number of 0 or more.', {
							itemIndex: i,
						});
					}
					if (marketplace === 'aws' && !Number.isInteger(units)) {
						throw new NodeOperationError(
							this.getNode(),
							'AWS Marketplace needs a whole number of units.',
							{ itemIndex: i },
						);
					}
					// The API keys usage by UTC hour, so a retry with the same key must keep the same time.
					if (incrementId && !extra.reportingDate) {
						throw new NodeOperationError(
							this.getNode(),
							'Set Usage Time when you use an Idempotency Key, so retries land in the same hour.',
							{ itemIndex: i },
						);
					}
					const rawPlanId = marketplace === 'azure' ? this.getNodeParameter('planId', i, '') : undefined;
					const planId =
						rawPlanId === undefined || rawPlanId === null ? undefined : String(rawPlanId).trim();
					if (marketplace === 'azure' && !planId) {
						throw new NodeOperationError(this.getNode(), 'Azure Marketplace needs the Azure Plan ID.', {
							itemIndex: i,
						});
					}
					const reportingDate = extra.reportingDate
						? new Date(extra.reportingDate as string).toISOString()
						: new Date().toISOString();
					result = (await automatumRequest.call(this, 'POST', '/api/v1/metering', {
						vendor: marketplace,
						...(extra.listingId ? { listingId: extra.listingId } : {}),
						...(incrementId ? { incrementId } : {}),
						details: {
							customer: { id: this.getNodeParameter('customerId', i) },
							reportingDate,
							usages: [
								{
									apiKey: this.getNodeParameter('dimension', i),
									units,
									...(planId ? { planId } : {}),
								},
							],
							...(marketplace === 'aws' && extra.licenseArn ? { licenseArn: extra.licenseArn } : {}),
						},
					})) as IDataObject;
				} else {
					throw new NodeOperationError(
						this.getNode(),
						`Unsupported operation "${operation}" for "${resource}"`,
						{
							itemIndex: i,
						},
					);
				}

				const rows = Array.isArray(result) ? result : [result];
				returnData.push(...rows.map((json) => ({ json, pairedItem: { item: i } })));
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
