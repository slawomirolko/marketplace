export const API = `${import.meta.env.BASE_URL}api`;

/** How often the viewer reloads data that changes while a run is live: the open run, the run list and the pending decisions. */
export const LIVE_REFRESH_MS = 15_000;

/** Shown when a change is refused with 401: a server beyond loopback keeps the token from the page, so the viewer is read-only there. */
export const READ_ONLY_NOTE = "This viewer is read-only here: changes need the factory token, which the page does not get. Use the factory tools, or open the viewer on the factory machine.";

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const bodyOf = async (response: Response): Promise<unknown> => {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
};

const serverError = (body: unknown): string | null => {
  if (body && typeof body === "object" && "error" in body && typeof body.error === "string" && body.error) {
    return body.error;
  }
  return null;
};

const failureOf = async (response: Response, label: string, isAction: boolean): Promise<Error> => {
  if (response.status === 401) {
    return new Error(READ_ONLY_NOTE);
  }
  const reason = serverError(await bodyOf(response));
  if (isAction && reason) {
    return new Error(reason);
  }
  return new Error(`${label}: ${response.status}${reason ? ` (${reason})` : ""}`);
};

export const requestJson = async <T>(url: string, label: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw await failureOf(response, label, init?.method === "POST");
  }
  return (await response.json()) as T;
};

export const getJson = <T>(path: string, headers?: Record<string, string>): Promise<T> => requestJson<T>(`${API}${path}`, path, headers ? { headers } : undefined);

export const postAction = <T>(url: string, action: string, body?: unknown): Promise<T> => {
  const headers: Record<string, string> = { "x-factory-action": action };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  return requestJson<T>(url, `${action} failed`, { method: "POST", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
};
