import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getNotFoundResponse, sendVercelJson } from "../src/server/handlers";

export default function handler(_req: VercelRequest, res: VercelResponse): void {
  sendVercelJson(res, getNotFoundResponse());
}
