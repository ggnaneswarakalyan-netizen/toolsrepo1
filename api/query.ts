import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  parseVercelBody,
  processChatRequest,
  sendMethodNotAllowed,
  sendVercelJson,
} from "../src/server/handlers";

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    sendMethodNotAllowed(res, ["POST"]);
    return;
  }
  const result = await processChatRequest(parseVercelBody(req));
  sendVercelJson(res, result);
}
