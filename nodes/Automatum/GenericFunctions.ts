import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

type Context = IExecuteFunctions | ILoadOptionsFunctions | IHookFunctions;

interface Envelope {
	code?: number;
	success?: boolean;
	message?: string;
	data?: unknown;
}

/** Calls the Automatum API and returns the `data` field of its {code, success, message, data} envelope. */
export async function automatumRequest(
	this: Context,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<unknown> {
	const credentials = await this.getCredentials('automatumApi');
	const baseUrl = String(credentials.apiUrl).replace(/\/$/, '');
	let response: Envelope;
	try {
		response = (await this.helpers.httpRequestWithAuthentication.call(this, 'automatumApi', {
			method,
			url: `${baseUrl}${path}`,
			body,
			qs,
			json: true,
		})) as Envelope;
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject);
	}
	if (response?.success === false) {
		throw new NodeApiError(this.getNode(), response as JsonObject, {
			message: response.message ?? 'Automatum API error',
		});
	}
	return response?.data;
}

/** List endpoints return an array, or {items, nextCursor} when paginated. */
export function asList(data: unknown): IDataObject[] {
	if (Array.isArray(data)) return data as IDataObject[];
	const items = (data as IDataObject | undefined)?.items;
	return Array.isArray(items) ? (items as IDataObject[]) : [];
}

/** Reads a list endpoint, following `nextCursor` until `limit` items or the end. */
export async function automatumList(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	path: string,
	limit?: number,
): Promise<IDataObject[]> {
	const results: IDataObject[] = [];
	let cursor: string | undefined;
	do {
		const pageSize = limit === undefined ? 100 : Math.min(100, limit - results.length);
		const data = await automatumRequest.call(this, 'GET', path, undefined, {
			limit: pageSize,
			...(cursor ? { cursor } : {}),
		});
		results.push(...asList(data));
		cursor = (data as IDataObject | undefined)?.nextCursor as string | undefined;
	} while (cursor && (limit === undefined || results.length < limit));
	return limit === undefined ? results : results.slice(0, limit);
}
