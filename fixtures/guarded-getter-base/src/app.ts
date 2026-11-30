import express, { Router } from "express";

const contacts = Router();
contacts.get("/", (_req, res) => {
  res.json([]);
});
contacts.post("/", (req, res) => {
  res.status(201).json(req.body);
});
contacts.get("/:contactId", (req, res) => {
  res.json({ id: req.params.contactId });
});

const app = express();
app.use(express.json());
app.use("/api/contacts", contacts);
app.get("/api/deals", (_req, res) => {
  res.json([]);
});
app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

export default app;
