import { endSession, guess, nested, req, send, upgrade } from "./client";

const LOGOUT = { method: "DELETE" } as const;

export function readSession() {
  return req("/session");
}

export function readWithToken(token: string) {
  return req("/session", { token });
}

export function login(name: string) {
  return req("/session", { method: "POST", body: { name } });
}

export function logout() {
  return req("/session", LOGOUT);
}

export function sendLogin() {
  return send("/session", { method: "POST" });
}

export function sendRead() {
  return send("/session");
}

export function leave() {
  return endSession();
}

export function leaveByPost() {
  return endSession({ method: "POST" });
}

// Control: options the analyzer can't see.
export function replay(options: { method?: string }) {
  return req("/session", options);
}

// Control: a default only known at runtime.
export function peek() {
  return guess("/session");
}

// Control: the method is reassigned when there's a body.
export function refresh() {
  return upgrade("/session", { body: { renew: true } });
}

// Control: a nested pattern isn't read.
export function deepDelete() {
  return nested("/session", { init: { method: "DELETE" } });
}
