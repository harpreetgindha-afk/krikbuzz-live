// One function for every call to our API.

/** An error the page can show as it is. `status` is the HTTP code; 0 means the request never arrived. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

/** GET when there is no body, POST when there is one. Throws an ApiError with a message a fan can read. */
export async function api<T = any>(path: string, options: { token?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(options.token && { authorization: `Bearer ${options.token}` }) },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(10_000), // on a bad network a request can hang for minutes; give up and say so
    });
  } catch {
    throw new ApiError("No connection. Check your internet and try again.", 0);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error ?? "Something went wrong. Please try again.", res.status, body.code);
  return body;
}
