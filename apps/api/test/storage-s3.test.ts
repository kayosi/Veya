import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { S3Storage } from "../src/lib/storage-s3";

/**
 * The adapter is exercised against an in-process stub that speaks just enough of the S3 REST protocol
 * (path-style PUT/GET/DELETE). This proves our request/response handling; it is NOT a test against a real
 * bucket (docs/express.md lists that as manual verification).
 */
describe("S3Storage (against a stub S3 server)", () => {
  let srv: Server;
  const objects = new Map<string, { body: Buffer; type: string }>();
  const seen: { method: string; url: string; auth: string | undefined }[] = [];
  let s3: S3Storage;
  const key = "posts/2f6805eb-f9c7-4cf8-9637-92dff4520f35/2b1fd3c3aae76c1f906634f4.mp4";

  beforeAll(async () => {
    process.env.AWS_ACCESS_KEY_ID = "test";
    process.env.AWS_SECRET_ACCESS_KEY = "test";
    srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const path = decodeURIComponent((req.url ?? "").split("?")[0] as string);
        seen.push({ method: req.method ?? "", url: path, auth: req.headers.authorization });
        if (req.method === "PUT") {
          // aws-chunked bodies are not used for Buffer payloads over http with the default checksum config here
          objects.set(path, {
            body: Buffer.concat(chunks),
            type: String(req.headers["content-type"]),
          });
          return void res.writeHead(200, { etag: '"x"' }).end();
        }
        if (req.method === "DELETE") {
          objects.delete(path);
          return void res.writeHead(204).end();
        }
        const o = objects.get(path);
        if (!o)
          return void res
            .writeHead(404, { "content-type": "application/xml" })
            .end(
              '<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>missing</Message></Error>',
            );
        res.writeHead(200, { "content-type": o.type, "content-length": o.body.length }).end(o.body);
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    s3 = new S3Storage({
      bucket: "veya-test",
      region: "us-east-1",
      endpoint: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
      forcePathStyle: true,
      prefix: "dev/",
    });
  });
  afterAll(() => srv.close());

  it("stores, reads back and deletes an object under the configured prefix", async () => {
    const data = Buffer.from("video-bytes".repeat(1000));
    await s3.put(key, data);
    const stored = objects.get(`/veya-test/dev/${key}`);
    expect(stored?.type).toBe("video/mp4");
    expect(seen.at(-1)?.auth).toMatch(/^AWS4-HMAC-SHA256/); // requests are signed
    expect(Buffer.from((await s3.get(key)) as Buffer).equals(data)).toBe(true);
    await s3.delete(key);
    expect(objects.size).toBe(0);
  });
  it("returns null for a missing object instead of throwing", async () => {
    expect(await s3.get(key)).toBeNull();
  });
  it("refuses keys that are not ours", async () => {
    await expect(s3.put("../../etc/passwd", Buffer.from("x"))).rejects.toThrow(
      /invalid storage key/,
    );
    await expect(s3.get("posts/not-a-uuid/x.mp4")).rejects.toThrow(/invalid storage key/);
    await expect(s3.delete("avatars/x")).rejects.toThrow(/invalid storage key/);
  });
});
