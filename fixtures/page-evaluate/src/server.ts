import express from "express";

// One route, so every request below either matches it or is unresolved.
const server = express();
server.get("/api/catalog", (_req, res) => {
  res.json({ items: [] });
});

server.listen(8787);
