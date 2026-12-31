import type { IncomingMessage } from "node:http";

export async function readRawBody(req: IncomingMessage, maxBytes = 1_048_576): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.length;
    if (size > maxBytes) throw new Error("Webhook request body is too large.");
    chunks.push(part);
  }
  return Buffer.concat(chunks, size);
}
