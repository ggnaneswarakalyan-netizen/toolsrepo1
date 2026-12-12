import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  getChatInfoResponse,
  parseVercelBody,
  processChatRequest,
  sendMethodNotAllowed,
  sendVercelJson,
} from "../src/server/handlers";

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method === "GET") {
    sendVercelJson(res, getChatInfoResponse());
    return;
  }
  if (req.method === "POST") {
    const result = await processChatRequest(parseVercelBody(req));
    sendVercelJson(res, result);
    return;
  }
  sendMethodNotAllowed(res, ["GET", "POST"]);
}
