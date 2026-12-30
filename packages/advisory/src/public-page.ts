import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { isIP } from "node:net";

/** Allow global unicast only. Reject mapped IPv4, translation and tunnel prefixes too. */
export function isPublicIp(address: string): boolean {
  if (isIP(address) === 6) {
    const canonical = new URL(`https://[${address}]/`).hostname.slice(1, -1);
    return /^[23]/.test(canonical) && !/^(2001:(?:0?:|[12][\da-f]:|db8:)|2002:|3fff:)/.test(canonical);
  }
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split(".").map(Number) as [number, number, number];
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** Resolve once. Preserve the original host for TLS and HTTP, pin the socket to a checked address. */
export async function publicPage(raw: string, userAgent: string, timeout: number, maxBytes: number) {
  const url = new URL(raw);
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
    /(^|\.)(localhost|local)$/.test(hostname)) throw new Error("Expected a public HTTPS page on port 443.");
  const signal = AbortSignal.timeout(timeout);
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true, order: "ipv4first" });
  const pinned = addresses[0];
  if (!pinned || addresses.some(({ address }) => !isPublicIp(address))) {
    throw new Error("Only public addresses are allowed.");
  }

  return new Promise<{ status: number; contentType: string; body: string }>((resolve, reject) => {
    get(url, {
      agent: false,
      signal,
      family: pinned.family,
      lookup: (_name, _options, done) => done(null, pinned.address, pinned.family),
      headers: { "User-Agent": userAgent, Accept: "text/html,text/plain,application/json" },
    }, (res) => {
      const status = res.statusCode ?? 0;
      const contentType = res.headers["content-type"] ?? "";
      if (status < 200 || status >= 300) {
        res.destroy();
        resolve({ status, contentType, body: "" });
        return;
      }
      if (Number(res.headers["content-length"]) > maxBytes || res.headers["content-encoding"] ||
          (contentType && !/^(text\/|application\/(json|xml|xhtml\+xml))/i.test(contentType))) {
        res.destroy();
        reject(new Error("Unsupported or oversized evidence."));
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on("error", reject);
      res.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) res.destroy(new Error("Oversized evidence."));
        else chunks.push(chunk);
      });
      res.on("end", () => resolve({ status, contentType, body: Buffer.concat(chunks).toString("utf8") }));
    }).on("error", reject);
  });
}
