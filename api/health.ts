import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  getHealthResponse,
  sendMethodNotAllowed,
  sendVercelJson,
} from "../src/server/handlers";

export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (req.method !== "GET") {
    sendMethodNotAllowed(res, ["GET"]);
    return;
  }
  sendVercelJson(res, getHealthResponse());
}
