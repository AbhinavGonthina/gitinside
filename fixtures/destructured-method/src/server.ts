import express, { Router } from "express";

// The session: one path, three methods, so only the method picks the route.
const session = Router();
session.get("/", (_req, res) => {
  res.json({ user: null });
});
session.post("/", (req, res) => {
  res.status(201).json({ token: req.body });
});
session.delete("/", (_req, res) => {
  res.sendStatus(204);
});

const server = express();
server.use(express.json());
server.use("/api/session", session);

server.listen(8787);
