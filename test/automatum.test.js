// Runs against the compiled nodes in dist/. `npm test` builds first.
// Live section: set AUTOMATUM_API_URL, AUTOMATUM_CLIENT_ID and AUTOMATUM_CLIENT_SECRET, then npm test
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { AutomatumApi } = require('../dist/credentials/AutomatumApi.credentials.js');
const { Automatum } = require('../dist/nodes/Automatum/Automatum.node.js');
const {
	AutomatumTrigger,
	isValidSignature,
} = require('../dist/nodes/AutomatumTrigger/AutomatumTrigger.node.js');

const sign = (body, secret) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

/** Minimal IExecuteFunctions: `request` answers each API call; `calls` records them. */
function executeContext(params, request, credentials = { apiUrl: 'https://api.test' }) {
	const calls = [];
	return {
		calls,
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name) => params[name],
		getCredentials: async () => credentials,
		getNode: () => ({ name: 'Automatum', type: 'automatum', typeVersion: 1, parameters: {} }),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_cred, options) => {
				calls.push(options);
				return request(options);
			},
		},
	};
}

describe('credentials', () => {
	test('token exchange asks for every scope and unwraps the envelope', async () => {
		let sent;
		const helper = {
			helpers: {
				httpRequest: async (options) => {
					sent = options;
					return { code: 200, success: true, data: { access_token: 'at_1', expires_in: 3600 } };
				},
			},
		};
		const result = await new AutomatumApi().preAuthentication.call(helper, {
			apiUrl: 'https://api.test/',
			clientId: 'cid',
			clientSecret: 'sec',
		});
		assert.deepEqual(result, { accessToken: 'at_1' });
		assert.equal(sent.url, 'https://api.test/oauth/token');
		assert.equal(sent.body.grant_type, 'client_credentials');
		assert.ok(sent.body.scope.split(' ').includes('write:metering'));
	});
});

describe('Automatum node', () => {
	test('Get Many follows nextCursor until the limit', async () => {
		const pages = {
			undefined: { items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'c2' },
			c2: { items: [{ id: 'c' }, { id: 'd' }], nextCursor: 'c3' },
		};
		const ctx = executeContext(
			{ resource: 'entitlement', operation: 'getAll', returnAll: false, limit: 3 },
			(o) => ({
				success: true,
				data: pages[o.qs.cursor],
			}),
		);
		const [out] = await new Automatum().execute.call(ctx);
		assert.deepEqual(
			out.map((r) => r.json.id),
			['a', 'b', 'c'],
		);
		assert.equal(ctx.calls[0].url, 'https://api.test/api/v1/entitlements');
	});

	test('Submit metering sends one usage row with whole units', async () => {
		const ctx = executeContext(
			{
				resource: 'metering',
				operation: 'submit',
				customerId: 'cus_1',
				dimension: 'api_calls',
				units: 42.7,
				meteringFields: { reportingDate: '2026-12-09T10:00:00.000Z' },
			},
			() => ({ success: true, data: { id: 'met_1' } }),
		);
		await new Automatum().execute.call(ctx);
		assert.deepEqual(ctx.calls[0].body, {
			details: {
				customer: { id: 'cus_1' },
				reportingDate: '2026-12-09T10:00:00.000Z',
				usages: [{ apiKey: 'api_calls', units: 42 }],
			},
		});
	});

	test('Find matches email without case', async () => {
		const ctx = executeContext(
			{ resource: 'customer', operation: 'find', term: 'buyer@example.com' },
			() => ({
				success: true,
				data: {
					items: [
						{ id: 'c1', details: { contacts: [{ email: 'Buyer@Example.com' }] } },
						{ id: 'c2', details: { contacts: [{ email: 'other@example.com' }] } },
					],
				},
			}),
		);
		const [out] = await new Automatum().execute.call(ctx);
		assert.deepEqual(
			out.map((r) => r.json.id),
			['c1'],
		);
	});

	test('an error envelope becomes a node error with the API message', async () => {
		const ctx = executeContext({ resource: 'customer', operation: 'get', id: 'x' }, () => ({
			success: false,
			code: 404,
			message: 'Customer not found',
		}));
		await assert.rejects(new Automatum().execute.call(ctx), /Customer not found/);
	});
});

describe('Automatum Trigger', () => {
	const body = { id: 'evt_1', type: 'entitlement.created', data: { id: 'ent_1' } };
	const raw = JSON.stringify(body);

	function webhookContext({ signature, events = ['entitlement.created'], payload = body }) {
		const state = { status: undefined };
		return {
			state,
			getRequestObject: () => ({ rawBody: Buffer.from(JSON.stringify(payload)) }),
			getBodyData: () => payload,
			getHeaderData: () => ({ 'x-automatum-signature': signature }),
			getWorkflowStaticData: () => ({ webhookSecret: 'shh' }),
			getNodeParameter: () => events,
			getResponseObject: () => ({ status: (s) => ((state.status = s), { send: () => {} }) }),
			helpers: { returnJsonArray: (x) => [{ json: x }] },
		};
	}

	test('signature check accepts the right HMAC and rejects others', () => {
		assert.equal(isValidSignature(raw, 'shh', sign(raw, 'shh')), true);
		assert.equal(isValidSignature(raw, 'shh', sign(raw, 'other')), false);
		assert.equal(isValidSignature(raw, 'shh', undefined), false);
	});

	test('a signed event starts the workflow', async () => {
		const result = await new AutomatumTrigger().webhook.call(
			webhookContext({ signature: sign(raw, 'shh') }),
		);
		assert.deepEqual(result.workflowData[0][0].json, body);
	});

	test('an unsigned call gets 401 and does not start the workflow', async () => {
		const ctx = webhookContext({ signature: 'sha256=bad' });
		const result = await new AutomatumTrigger().webhook.call(ctx);
		assert.equal(ctx.state.status, 401);
		assert.equal(result.workflowData, undefined);
	});

	test('an event the user did not select is ignored', async () => {
		const result = await new AutomatumTrigger().webhook.call(
			webhookContext({ signature: sign(raw, 'shh'), events: ['metering.failed'] }),
		);
		assert.equal(result.workflowData, undefined);
	});
});

// Live checks against a real Automatum API (dev). Skipped without credentials.
const live = process.env.AUTOMATUM_CLIENT_ID ? describe : describe.skip;
live('live API', () => {
	const credentials = {
		apiUrl: process.env.AUTOMATUM_API_URL || 'https://api.automatum.io',
		clientId: process.env.AUTOMATUM_CLIENT_ID,
		clientSecret: process.env.AUTOMATUM_CLIENT_SECRET,
	};
	const http = {
		helpers: {
			httpRequest: async (o) => {
				const res = await fetch(o.url, {
					method: o.method,
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(o.body),
				});
				return res.json();
			},
		},
	};
	let token;

	// Real HTTP for httpRequestWithAuthentication, using the token from preAuthentication.
	const realRequest = async (o) => {
		const url = new URL(o.url);
		for (const [k, v] of Object.entries(o.qs || {})) url.searchParams.set(k, String(v));
		const res = await fetch(url, {
			method: o.method,
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: o.body ? JSON.stringify(o.body) : undefined,
		});
		return res.json();
	};

	test('token exchange works', async () => {
		token = (await new AutomatumApi().preAuthentication.call(http, credentials)).accessToken;
		assert.ok(token);
	});

	test('Get Many customers and subscriptions', async () => {
		for (const resource of ['customer', 'entitlement', 'privateOffer']) {
			const ctx = executeContext(
				{ resource, operation: 'getAll', returnAll: false, limit: 5 },
				realRequest,
				credentials,
			);
			const [out] = await new Automatum().execute.call(ctx);
			assert.ok(Array.isArray(out), resource);
		}
	});

	test('create customer, then find it', async () => {
		const email = `n8n-live-${Date.now()}@example.com`;
		const create = executeContext(
			{
				resource: 'customer',
				operation: 'create',
				companyName: 'n8n Live Test',
				contactName: 'Live Test',
				contactEmail: email,
				contactPhone: '+61400000000',
				additionalFields: {},
			},
			realRequest,
			credentials,
		);
		const [[created]] = await new Automatum().execute.call(create);
		assert.ok(created.json.id);
		const find = executeContext(
			{ resource: 'customer', operation: 'find', term: email },
			realRequest,
			credentials,
		);
		const [found] = await new Automatum().execute.call(find);
		assert.deepEqual(
			found.map((r) => r.json.id),
			[created.json.id],
		);
	});

	test('trigger lifecycle creates and deletes its webhook', async () => {
		const staticData = {};
		const hook = {
			getCredentials: async () => credentials,
			getNode: () => ({ name: 'Automatum Trigger' }),
			getWorkflowStaticData: () => staticData,
			getWorkflow: () => ({ name: 'live test' }),
			getNodeWebhookUrl: () => 'https://example.com/n8n-live-test',
			getNodeParameter: () => ['entitlement.created'],
			logger: { warn: () => {} },
			helpers: { httpRequestWithAuthentication: async (_c, o) => realRequest(o) },
		};
		const methods = new AutomatumTrigger().webhookMethods.default;
		assert.equal(await methods.checkExists.call(hook), false);
		assert.equal(await methods.create.call(hook), true);
		assert.ok(staticData.webhookId && staticData.webhookSecret);
		assert.equal(await methods.checkExists.call(hook), true);
		assert.equal(await methods.delete.call(hook), true);
		assert.equal(staticData.webhookId, undefined);
	});
});
