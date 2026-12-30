export function requestClientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "local";
}

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;

  const direct = new URL(request.url).origin;
  const forwardedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const forwardedProto = request.headers.get("x-forwarded-proto") || new URL(request.url).protocol.replace(":", "");
  const publicOrigin = forwardedHost ? `${forwardedProto}://${forwardedHost}` : direct;
  return origin === direct || origin === publicOrigin;
}

export function requestBodyIsTooLarge(request: Request, maxBytes = 32_768): boolean {
  const length = Number(request.headers.get("content-length"));
  return Number.isFinite(length) && length > maxBytes;
}

/** Content-Length may be absent or wrong for streamed bodies. Count actual bytes. */
export async function readBoundedJson(request: Request, limit = 32_768): Promise<
  { tooLarge: true } | { tooLarge: false; body: unknown }
> {
  const reader = request.body?.getReader();
  if (!reader) return { tooLarge: false, body: null };
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let json = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      json += decoder.decode(value, { stream: true });
    }
    return { tooLarge: false, body: JSON.parse(json + decoder.decode()) };
  } catch {
    return { tooLarge: false, body: null };
  }
}
