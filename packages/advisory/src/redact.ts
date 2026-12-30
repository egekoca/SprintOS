/** Best effort only. Never send known credential files as source, even after masking. */
export function sensitivePath(path: string): boolean {
  return /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|id_rsa|id_ed25519|credentials\.json|.*\.(?:pem|p12|pfx|key))$/i.test(path);
}

export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/g, "[REDACTED]")
    .replace(/\b(?:sk-[\w-]{15,}|sk_[a-f0-9]{48}|gh[pousr]_[\w]{20,}|github_pat_\w{20,}|S[A-Z2-7]{55}|AKIA[A-Z0-9]{16})\b/g, "[REDACTED]")
    .replace(/(\b(?:api[_-]?key|access[_-]?token|password|client[_-]?secret)["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, "$1[REDACTED]");
}
