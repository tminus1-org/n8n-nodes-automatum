import type {
	IAuthenticateGeneric,
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestHelper,
	INodeProperties,
	Icon,
} from 'n8n-workflow';

// A token gets only the scopes it asks for, so ask for all of them.
const SCOPES = [
	'read:customers',
	'write:customers',
	'read:entitlements',
	'read:analytics',
	'write:metering',
	'read:private-offers',
	'write:private-offers',
	'read:webhooks',
	'write:webhooks',
].join(' ');

export class AutomatumApi implements ICredentialType {
	name = 'automatumApi';

	displayName = 'Automatum API';

	icon: Icon = {
		light: 'file:../nodes/Automatum/automatum.svg',
		dark: 'file:../nodes/Automatum/automatum.dark.svg',
	};

	documentationUrl = 'https://docs.automatum.io/api/overview';

	properties: INodeProperties[] = [
		{
			displayName: 'Client ID',
			name: 'clientId',
			type: 'string',
			default: '',
			required: true,
			description:
				'In Automatum, go to Settings > Integrations > API Access and create an OAuth application',
		},
		{
			displayName: 'Client Secret',
			name: 'clientSecret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
		},
		{
			displayName: 'API URL',
			name: 'apiUrl',
			type: 'string',
			default: 'https://api.automatum.io',
			description: 'Leave the default unless Automatum support gives you another URL',
		},
		{
			// Filled by preAuthentication. n8n renews it when a request returns 401.
			displayName: 'Access Token',
			name: 'accessToken',
			type: 'hidden',
			typeOptions: { expirable: true, password: true },
			default: '',
		},
	];

	async preAuthentication(this: IHttpRequestHelper, credentials: ICredentialDataDecryptedObject) {
		let response: { data?: { access_token?: string } };
		try {
			response = (await this.helpers.httpRequest({
				method: 'POST',
				url: `${String(credentials.apiUrl).replace(/\/$/, '')}/oauth/token`,
				body: {
					grant_type: 'client_credentials',
					client_id: credentials.clientId,
					client_secret: credentials.clientSecret,
					scope: SCOPES,
				},
				json: true,
			})) as { data?: { access_token?: string } };
		} catch (error) {
			// Re-throw without the request, whose body holds the client secret.
			// n8n puts the status either on the response or in a top-level httpCode.
			const err = error as { httpCode?: string; response?: { status?: number } };
			const status = err.response?.status ?? (err.httpCode ? Number(err.httpCode) : undefined);
			throw new Error(
				status === 401 || status === 400
					? 'The Client ID or Client Secret is not valid.'
					: `Could not get an Automatum access token${status ? ` (HTTP ${status})` : ''}.`,
			);
		}
		// The API wraps every response as {code, success, message, data}.
		return { accessToken: response.data?.access_token ?? '' };
	}

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.accessToken}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.apiUrl.replace(/\\/$/, "")}}',
			url: '/api/v1/customers',
			qs: { limit: 1 },
		},
	};
}
