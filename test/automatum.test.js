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
		getNodeParameter: (name, _i, fallback) => (name in params ? params[name] : fallback),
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
		const scopes = sent.body.scope.split(' ');
		for (const scope of ['write:metering', 'read:webhooks', 'write:webhooks']) {
			assert.ok(scopes.includes(scope), scope);
		}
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

	test('Submit metering sends the vendor, decimal Azure units and the idempotency key', async () => {
		const ctx = executeContext(
			{
				resource: 'metering',
				operation: 'submit',
				customerId: 'cus_1',
				marketplace: 'azure',
				planId: 'plan_pro',
				dimension: 'api_calls',
				units: 42.5,
				meteringFields: { reportingDate: '2026-12-09T10:00:00.000Z', incrementId: 'use_1' },
			},
			() => ({ success: true, data: { id: 'met_1' } }),
		);
		await new Automatum().execute.call(ctx);
		assert.deepEqual(ctx.calls[0].body, {
			vendor: 'azure',
			incrementId: 'use_1',
			details: {
				customer: { id: 'cus_1' },
				reportingDate: '2026-12-09T10:00:00.000Z',
				usages: [{ apiKey: 'api_calls', units: 42.5, planId: 'plan_pro' }],
			},
		});
	});

	test('Submit metering rejects fractional AWS units without calling the API', async () => {
		const ctx = executeContext(
			{ resource: 'metering', operation: 'submit', customerId: 'c', marketplace: 'aws', dimension: 'd', units: 1.5, meteringFields: {} },
			() => ({ success: true, data: {} }),
		);
		await assert.rejects(new Automatum().execute.call(ctx), /whole number/);
		assert.equal(ctx.calls.length, 0);
	});

	test('Submit metering defaults to AWS for nodes saved without a Marketplace', async () => {
		const ctx = executeContext(
			{ resource: 'metering', operation: 'submit', customerId: 'c', dimension: 'd', units: 2, meteringFields: { licenseArn: 'arn:x' } },
			() => ({ success: true, data: {} }),
		);
		await new Automatum().execute.call(ctx);
		assert.equal(ctx.calls[0].body.vendor, 'aws');
		assert.equal(ctx.calls[0].body.details.licenseArn, 'arn:x');
	});

	test('Submit metering rejects negative units, an empty Azure plan, and drops the ARN for Azure', async () => {
		const base = { resource: 'metering', operation: 'submit', customerId: 'c', dimension: 'd', meteringFields: { licenseArn: 'arn:x' } };
		const reply = () => ({ success: true, data: {} });
		await assert.rejects(new Automatum().execute.call(executeContext({ ...base, marketplace: 'azure', planId: 'p', units: -1 }, reply)), /0 or more/);
		await assert.rejects(new Automatum().execute.call(executeContext({ ...base, marketplace: 'azure', planId: '  ', units: 1 }, reply)), /Plan ID/);
		const ok = executeContext({ ...base, marketplace: 'azure', planId: 'p', units: 1 }, reply);
		await new Automatum().execute.call(ok);
		assert.equal(ok.calls[0].body.details.licenseArn, undefined);
	});

	test('Submit metering keeps a numeric 0 idempotency key and rejects a null Azure plan', async () => {
		const reply = () => ({ success: true, data: {} });
		const keyed = executeContext(
			{ resource: 'metering', operation: 'submit', customerId: 'c', marketplace: 'aws', dimension: 'd', units: 1, meteringFields: { incrementId: 0, reportingDate: '2026-12-09T10:00:00.000Z' } },
			reply,
		);
		await new Automatum().execute.call(keyed);
		assert.equal(keyed.calls[0].body.incrementId, '0');
		await assert.rejects(
			new Automatum().execute.call(executeContext({ resource: 'metering', operation: 'submit', customerId: 'c', marketplace: 'azure', planId: null, dimension: 'd', units: 1, meteringFields: {} }, reply)),
			/Plan ID/,
		);
	});

	test('Submit metering needs a usage time with an idempotency key', async () => {
		const ctx = executeContext(
			{ resource: 'metering', operation: 'submit', customerId: 'c', marketplace: 'aws', dimension: 'd', units: 1, meteringFields: { incrementId: 'k' } },
			() => ({ success: true, data: {} }),
		);
		await assert.rejects(new Automatum().execute.call(ctx), /Usage Time/);
		assert.equal(ctx.calls.length, 0);
	});

	test('a token error with a top-level httpCode reads as invalid credentials', async () => {
		const helper = { helpers: { httpRequest: async () => { const e = new Error('Bad'); e.httpCode = '401'; throw e; } } };
		await assert.rejects(
			new AutomatumApi().preAuthentication.call(helper, { apiUrl: 'https://api.test', clientId: 'c', clientSecret: 's' }),
			/not valid/,
		);
	});

	test('a failed token exchange does not leak the client secret', async () => {
		const helper = {
			helpers: {
				httpRequest: async (options) => {
					const error = new Error(`Request failed: ${JSON.stringify(options.body)}`);
					error.response = { status: 401 };
					throw error;
				},
			},
		};
		await assert.rejects(
			new AutomatumApi().preAuthentication.call(helper, { apiUrl: 'https://api.test', clientId: 'cid', clientSecret: 'TOPSECRET' }),
			(error) => /not valid/.test(error.message) && !error.message.includes('TOPSECRET'),
		);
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
