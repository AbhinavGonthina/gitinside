// neowatch's test helper (M12.3a): the method is destructured with a default from the
// options parameter, so a caller passing no options, or options with no `method`, sends GET.

const BASE = "/api";

interface Options {
  method?: string;
  token?: string;
  body?: unknown;
}

export const req = async (path: string, { method = "GET", token, body }: Options = {}) => {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(BASE + path, { method, headers, body: JSON.stringify(body) });
};

// The same, destructured in the body from the options parameter.
export function send(path: string, options: Options = {}) {
  const { method = "GET" } = options;
  return fetch(BASE + path, { method });
}

// Control: a fixed route whose method is an option isn't a wrapper, so its request stays here.
export const endSession = ({ method = "DELETE" }: Options = {}) =>
  fetch(BASE + "/session", { method });

function pick(): string {
  return Math.random() > 0.5 ? "GET" : "POST";
}

// Control: a default only known at runtime.
export const guess = (path: string, { method = pick() }: Options = {}) =>
  fetch(BASE + path, { method });

// Control: the destructured method is written in the body, so the default may not be sent.
export const upgrade = async (path: string, { method = "GET", body }: Options = {}) => {
  if (body) method = "POST";
  return fetch(BASE + path, { method, body: JSON.stringify(body) });
};

// Control: a nested pattern.
export const nested = (path: string, { init: { method = "GET" } = {} }: { init?: Options } = {}) =>
  fetch(BASE + path, { method });
