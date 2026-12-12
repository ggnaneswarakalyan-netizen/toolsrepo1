import "dotenv/config";
import express from "express";
import {
  getChatInfoResponse,
  getHealthResponse,
  getNotFoundResponse,
  getRootResponse,
  getToolsResponse,
  processChatRequest,
  processResetSessionRequest,
  processToolTestRequest,
} from "./src/server/handlers";

const PORT = Number(process.env.PORT) || 3000;

export function createLocalApp() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/", (_req, res) => {
    const result = getRootResponse();
    res.status(result.status).json(result.body);
  });

  app.get("/api/health", (_req, res) => {
    const result = getHealthResponse();
    res.status(result.status).json(result.body);
  });

  app.get("/api/tools", (_req, res) => {
    const result = getToolsResponse();
    res.status(result.status).json(result.body);
  });

  app.post("/api/tools/test", async (req, res) => {
    const result = await processToolTestRequest(req.body);
    res.status(result.status).json(result.body);
  });

  app.get("/api/chat", (_req, res) => {
    const result = getChatInfoResponse();
    res.status(result.status).json(result.body);
  });

  app.post("/api/chat", async (req, res) => {
    const result = await processChatRequest(req.body);
    res.status(result.status).json(result.body);
  });

  app.post("/api/query", async (req, res) => {
    const result = await processChatRequest(req.body);
    res.status(result.status).json(result.body);
  });

  app.post("/api/sessions/reset", (req, res) => {
    const result = processResetSessionRequest(req.body);
    res.status(result.status).json(result.body);
  });

  app.use((_req, res) => {
    const result = getNotFoundResponse();
    res.status(result.status).json(result.body);
  });

  return app;
}

const app = createLocalApp();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Research Tool Loop API server running on http://0.0.0.0:${PORT}`);
});
