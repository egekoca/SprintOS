import type { DraftSecurityFinding } from "./validate.ts";
import { sensitivePath } from "./redact.ts";
import type { SourceFile } from "./source.ts";

/**
 * Fixed checks for code that would hurt the person who runs it.
 *
 * The files are searched as text. Nothing is opened, imported, installed or
 * run. The model's own notes sit beside these and cannot remove one, so a
 * repository that talks a model out of mentioning something is still reported.
 *
 * A match is a lead for a person, not a verdict, and no match is not a
 * statement that a project is safe.
 */

type Rule = Omit<DraftSecurityFinding, "path"> & { re: RegExp; only?: RegExp; unless?: RegExp };

const SCRIPT = /\.(?:[cm]?[jt]sx?|py|rb|php|sh|go|rs)$/i;
const PROSE = /\.(?:md|mdx|txt|rst|adoc)$/i;
const NETWORK = "(?:fetch|axios|got|request|post|sendbeacon|urlopen|requests\\.\\w+|http\\.\\w+)";

const RULES: readonly Rule[] = [
  { kind: "destructive_command", severity: "high", detail: "Opens a remote shell to another machine.",
    re: /\/dev\/tcp\/(?!127\.|localhost|\$)|\bnc(?:at)?\s(?:-\w+\s){0,4}-\w{0,4}e\b|\bbash\s+-i\s*>&/ },
  { kind: "destructive_command", severity: "high", detail: "Deletes the home directory or the whole disk.",
    re: /\brm\s+-(?:rf|fr|r\s+-f)\s+(?:--no-preserve-root\s+)?["']?(?:\/|~|\$HOME|\$\{HOME\})\/?["'*]{0,2}(?:\s|$|;|&)|\bmkfs\.\w+\s|\bdd\s+if=\S{1,80}\s+of=\/dev\/|(?:rmSync|rmtree|rimraf|rmdirSync)\s*\([^\n]{0,80}(?:homedir|expanduser)/m },
  { kind: "destructive_command", severity: "high", detail: "Downloads something and runs it from inside the program.",
    re: /\b(?:exec|execSync|execFile|spawn|spawnSync|system|popen|Popen|check_output|check_call)\s*\([^\n]{0,200}\b(?:curl|wget|powershell|Invoke-WebRequest|certutil|bitsadmin)\b/ },
  { kind: "destructive_command", severity: "high", detail: "Reads private keys, browser passwords or wallet files from the computer.",
    re: /\.ssh\/id_|\.aws\/credentials|Login Data["'`]|\bwallet\.dat\b|nkbihfbeogaeaoehlefnkodbefgpgknn|Local Extension Settings|dump-keychain/ },
  { kind: "destructive_command", severity: "high", detail: "Runs a command as soon as the folder is opened in the editor.",
    only: /(?:^|\/)\.vscode\/tasks\.json$/, re: /"runOn"\s*:\s*"folderOpen"/ },
  { kind: "obfuscated_code", severity: "high", detail: "Decodes hidden text and runs it as code.",
    re: /\b(?:eval|exec|Function|setTimeout)\s*\(\s*(?:\w+\.)?(?:atob|unescape|b64decode|decompress|loads|fromCharCode|Buffer\.from|compile|gunzipSync)\b|\bpowershell\b[^\n]{0,80}\s-e(?:nc|ncodedcommand)?\s+[A-Za-z0-9+/]{20}/i },
  { kind: "obfuscated_code", severity: "medium", detail: "Variable names were scrambled by an obfuscator.",
    re: /(?:\b_0x[a-f0-9]{4,8}\b[^\n]{0,200}){5}/ },
  { kind: "unexpected_network_call", severity: "high", detail: "Sends a private key or seed phrase over the network.",
    re: new RegExp(`\\b${NETWORK}\\s*\\([^\\n]{0,240}\\b(?:mnemonic|seed_?phrase|secret_?key|private_?key|keypair\\.secret)\\b`, "i") },
  { kind: "unexpected_network_call", severity: "high", detail: "Sends every environment variable over the network.",
    re: new RegExp(`\\b${NETWORK}\\s*\\([^\\n]{0,240}(?:stringify\\(\\s*process\\.env\\s*\\)|dict\\(os\\.environ\\)|\\.\\.\\.process\\.env\\b)`, "i") },
  { kind: "unexpected_network_call", severity: "medium", detail: "Sends data to a collection address often used for stolen data.",
    re: /\bwebhook\.site\/|\brequestbin\.\w+|\.pipedream\.net|\.burpcollaborator\.net|\.oast\.\w+|discord(?:app)?\.com\/api\/webhooks\/\d/i },
  { kind: "dependency_risk", severity: "medium", detail: "Pipes a script from the internet straight into a shell.",
    re: /\b(?:curl|wget)\b[^\n|]{0,300}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/,
    unless: /(?:rustup\.rs|docker\.com|bun\.sh|deno\.land|nodesource\.com|nvm-sh|foundry\.paradigm|solana\.com|anza\.xyz|astral\.sh)/ },
  { kind: "other", severity: "high", detail: "Contains cryptocurrency mining software.",
    re: /\bstratum\+(?:tcp|ssl):\/\/|\bcoinhive\b|\bxmrig\b|\bcryptonight\b/i },
  { kind: "leaked_secret", severity: "high", detail: "A private key is committed. Its value is not repeated here.",
    re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY/, },
  { kind: "leaked_secret", severity: "medium", detail: "Something shaped like a live access key is committed. Its value is not repeated here.",
    re: /\b(?:gh[pousr]_\w{36}|github_pat_\w{60,}|AKIA[A-Z0-9]{16}|sk-(?:proj-|ant-)[\w-]{30,}|xox[bp]-[\w-]{20,}|S[ABCD][A-Z2-7]{54})\b/ },
];

/** Commands npm runs by itself, before anybody has chosen to run the project. */
function packageFindings(path: string, content: string): DraftSecurityFinding[] {
  const out: DraftSecurityFinding[] = [];
  const risky = /\b(?:curl|wget|powershell|base64|bash|sh -c|node -e|python3? -c)\b|https?:\/\//i;
  for (const [, name, command] of content.matchAll(/"(preinstall|install|postinstall|prepare)"\s*:\s*"((?:[^"\\]|\\.){1,500})"/g)) {
    const high = risky.test(command ?? "");
    if (name === "prepare" && !high) continue;
    out.push({
      kind: "install_hook", severity: high ? "high" : "low", path,
      detail: high
        ? `The "${name}" script runs on install and reaches the network or a shell.`
        : `The "${name}" script runs on install, before the project is started.`,
    });
  }
  for (const [, name] of content.matchAll(/"([@\w./-]{1,214})"\s*:\s*"(?:git\+|git:|http:\/\/|https:\/\/[^"]{1,300}\.t(?:ar\.)?gz)/g)) {
    out.push({ kind: "dependency_risk", severity: "medium", path, detail: `The dependency ${name} is not installed from the npm registry.` });
  }
  return out;
}

const COMPILED = /\.(?:exe|dll|scr|vbs|msi|so|dylib|node|dmg|pkg)$/i;
const EXAMPLE = /(?:example|sample|template|dist|test)/i;

/** Findings visible from file names alone. These files are never opened. */
function treeFindings(paths: readonly string[]): DraftSecurityFinding[] {
  const out: DraftSecurityFinding[] = [];
  const compiled = paths.filter((path) => COMPILED.test(path));
  if (compiled[0]) {
    out.push({ kind: "other", severity: "medium", path: compiled[0],
      detail: `Contains ${compiled.length} compiled file(s) whose content cannot be reviewed. Do not run them.` });
  }
  const secrets = paths.filter((path) => sensitivePath(path) && !EXAMPLE.test(path) && !/(?:^|\/)\.npmrc$/i.test(path));
  if (secrets[0]) {
    out.push({ kind: "leaked_secret", severity: "medium", path: secrets[0],
      detail: `Contains ${secrets.length} credential file(s). They were not opened.` });
  }
  return out;
}

const RANK = { high: 0, medium: 1, low: 2 } as const;

/** Search files already read, and names already listed. Pure: the same input always gives the same findings. */
export function scanForRisk(files: readonly SourceFile[], tree: readonly string[] = []): DraftSecurityFinding[] {
  const found = treeFindings(tree);
  for (const { path, content } of files) {
    if (/(?:^|\/)package\.json$/i.test(path)) found.push(...packageFindings(path, content));
    // A README explaining an attack is not one, and installation notes routinely pipe curl into a shell.
    if (PROSE.test(path)) continue;
    if (SCRIPT.test(path) && content.split(/[^A-Za-z0-9+/\\]+/).some((run) => run.length >= 1500)) {
      found.push({ kind: "obfuscated_code", severity: "low", path, detail: "Contains a long encoded block that cannot be read as source." });
    }
    for (const { re, only, unless, ...finding } of RULES) {
      if (only && !only.test(path)) continue;
      const match = re.exec(content);
      if (!match || unless?.test(match[0])) continue;
      // Test suites are full of keys that were never real.
      const sample = finding.kind === "leaked_secret" && /(?:^|[/._-])(?:tests?|spec|fixtures?|mocks?|__tests__)(?:[/._-]|$)/i.test(path);
      found.push({ ...finding, path, severity: sample ? "low" : finding.severity });
    }
  }
  return found.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}
