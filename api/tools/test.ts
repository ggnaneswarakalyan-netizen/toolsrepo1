import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  parseVercelBody,
  processToolTestRequest,
  sendMethodNotAllowed,
  sendVercelJson,
} from "../../src/server/handlers";

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    sendMethodNotAllowed(res, ["POST"]);
    return;
  }
  const result = await processToolTestRequest(parseVercelBody(req));
  sendVercelJson(res, result);
}
