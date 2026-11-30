import { after, before, test } from "node:test";
import { api, getBaseUrl, startApi, stopApi } from "./helpers";

before(startApi);
after(stopApi);

test("lists contacts", async () => {
  await api("/api/contacts");
});

test("reads a contact", async () => {
  await api("/api/contacts/42");
});

test("creates a contact", async () => {
  await fetch(`${getBaseUrl()}/api/contacts`, { method: "POST", body: "{}" });
});

test("lists deals", async () => {
  await fetch(`${getBaseUrl()}/api/deals`);
});
