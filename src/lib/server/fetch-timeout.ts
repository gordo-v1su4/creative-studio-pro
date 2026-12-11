/**
 * A connect/headers timeout for reads that stream media (CODING_STANDARDS.md: every outside call gives up after a
 * set time). The call is given up when the response headers have not arrived within `ms`; once they have, the body
 * streams with no deadline, so a long video is never cut off part-way. A caller's own signal still applies.
 */
export async function fetchWithHeadersTimeout(
	fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
	input: string | URL | Request,
	init: RequestInit = {},
	ms = 30_000
): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new DOMException(`No answer within ${Math.round(ms / 1000)} s`, 'TimeoutError')), ms);
	const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
	try { return await fetchImpl(input, { ...init, signal }); }
	finally { clearTimeout(timer); }
}

/** The headers timeout for media reads from a storage service. */
export const MEDIA_HEADERS_TIMEOUT_MS = 30_000;
