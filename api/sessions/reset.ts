import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  parseVercelBody,
  processResetSessionRequest,
  sendMethodNotAllowed,
  sendVercelJson,
} from "../../src/server/handlers";

export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (req.method !== "POST") {
    sendMethodNotAllowed(res, ["POST"]);
    return;
  }
  const result = processResetSessionRequest(parseVercelBody(req));
  sendVercelJson(res, result);
}
