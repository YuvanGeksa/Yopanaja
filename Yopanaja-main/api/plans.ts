import { db } from "../src/server/db.js";
import { enforceRateLimit } from "../src/server/rate-limit.js";

export default async function handler(req: any, res: any) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  try {
    if (!(await enforceRateLimit(req, res, "public-catalog", 120, 60))) return;
    res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
    return res.status(200).json(await db("plans?active=is.true&select=id,product,name,price,specs,needs&order=price", undefined, "GET"));
  } catch {
    return res.status(503).json({ error: "Katalog belum tersedia" });
  }
}
