import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import app from "../src/app";

// Empty until the app listens, and again once it stops: the guard below refuses both.
let baseUrl = "";
let server: Server | undefined;

export function getBaseUrl() {
  if (!baseUrl) throw new Error("API server not started");
  return baseUrl;
}

export async function startApi() {
  if (server) return;
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

export async function stopApi() {
  server?.close();
  server = undefined;
  baseUrl = "";
}

export async function api(path: string) {
  const res = await fetch(`${getBaseUrl()}${path}`);
  return res.json();
}
