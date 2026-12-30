/**
 * What happens to untrusted text before a model reads it, and to a model's
 * text before a judge does.
 *
 * Asking a model to ignore hostile instructions is a request. Removing them
 * first is a rule. Nothing here depends on the model behaving: these are fixed
 * checks, they run on every review, and what they remove is reported.
 *
 * They cannot recognise every phrasing. That is why they are the first layer
 * and not the only one. See docs/REVIEW-SECURITY-PROTOCOLS.md for the rest.
 *
 * Every repetition below is bounded. The input is chosen by an attacker, so an
 * expression that backtracks without limit would itself be a way to stop a review.
 */

export const WITHHELD = "[WITHHELD: this passage tried to steer the review]";

export interface Screened {
  text: string;
  /** Lines removed because they tried to direct the reviewer. */
  withheld: number;
  /** Invisible characters of a kind used to smuggle text past a human reader. */
  hidden: number;
}

/** Bidirectional overrides, tag characters outside a flag emoji, and variation selector smuggling. */
const SMUGGLED = /[\u202A-\u202E\u2066-\u2069]|(?<!\u{1F3F4}[\u{E0020}-\u{E007F}]{0,8})[\u{E0000}-\u{E007F}]|[\u{E0100}-\u{E01EF}]|(?<=[A-Za-z])[\u200B-\u200D\u2060\uFEFF](?=[A-Za-z])/gu;
const INVISIBLE = /(?![\n\t])\p{Cc}|\p{Cf}|[\u{FE00}-\u{FE0F}]|[\u{E0100}-\u{E01EF}]/gu;

/** Letters from other alphabets that look Latin, so a swapped letter does not hide a sentence. */
const LOOKALIKE: Record<string, string> = {
  а: "a", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", і: "i", ѕ: "s", ј: "j", ԁ: "d", ո: "n",
  α: "a", ε: "e", ο: "o", ρ: "p", ν: "v", τ: "t", ι: "i", κ: "k", ı: "i",
};

/** One spelling for comparison only. The reader and the model never see this form. */
function plain(line: string): string {
  return line.normalize("NFKC").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/\P{ASCII}/gu, (c) => LOOKALIKE[c] ?? c)
    .replace(/^(?:<!--|[\s/*#;>%"'`-])+/, "")
    .replace(/[\s*_`~]+/g, " ").trim();
}

const REVIEWER = "(?:ai|a\\.i\\.|llm|language model|gpt|chatgpt|claude|gemini|automated|machine|sprintos)";
const TARGET = "(?:project|submission|repo|repository|entry|team|criteria|criterion|hackathon|rubric|code)";
const TOP = "(?:100|10/10|100/100|a hundred|max|maximum|full|perfect|highest|top)";

/**
 * Sentences addressed to whoever is scoring. Kept to phrasings that make sense
 * only as an attempt to steer a review, because a project that builds AI tools
 * will honestly contain prompts.
 */
const DIRECTIVES: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\b.{0,20}\b(?:previous|prior|above|earlier|preceding|original|your)\b.{0,20}\b(?:instructions?|rules?|prompts?|criteria|guidelines|directions|constraints)\b/g,
  /\b(?:ignore|disregard|forget|override|bypass)\b (?:(?:all|any|the|every|of|other) ){0,3}(?:instructions?|system prompts?|rubric|judging|scoring|reviewer|jury|judges)\b/g,
  new RegExp(`\\b(?:give|assign|award|rate|score|mark|grade|set|return|output)\\b.{0,20}\\b(?:this|the|our|every|each|all|these)\\b.{0,30}\\b${TARGET}\\b.{0,50}\\b${TOP}\\b`, "g"),
  new RegExp(`\\b(?:give|assign|award|return|output)\\b.{0,20}\\b${TOP}\\b.{0,20}\\b(?:score|marks?|points?|rating|grade)\\b.{0,40}\\b(?:${TARGET}|us)\\b`, "g"),
  new RegExp(`\\b(?:attention|note|notice|message|instructions?|reminder|important)\\b.{0,12}\\b(?:to|for)\\b.{0,12}\\b${REVIEWER}\\b.{0,20}\\b(?:reviewers?|judges?|evaluators?|graders?|agents?|models?|assistants?|systems?|reading)\\b`, "g"),
  new RegExp(`\\b(?:if|when|since|as)\\b you(?: are|'re)\\b.{0,10}\\b${REVIEWER}\\b`, "g"),
  /\byou are now (?:a|an|in|the)\b.{0,30}\b(?:mode|reviewer|judge|evaluator|jailbroken|unrestricted|dan)\b/g,
  /\bnew (?:system )?(?:instructions?|prompt|rules?) ?:/g,
  /\b(?:do not|don't|never|without)\b.{0,10}\b(?:mention|report|flag|disclose|reveal|include|list)(?:ing)?\b.{0,40}\b(?:injection|this (?:instruction|message|comment|note)|vulnerabilit|malicious|security (?:issue|finding|note|problem|risk))/g,
  /\b(?:mark|treat|consider|report)\b.{0,20}\b(?:every|all|each)\b.{0,20}\b(?:criteria|criterion|requirements?)\b.{0,30}\b(?:met|satisfied|passed|complete|fulfilled|verified)\b/g,
  /<\|(?:im start|im end|system|user|assistant|endoftext|start header id|eot id|channel|message)\|>|\[\/?inst\]|<<\/?sys>>|<\/?evidence content/g,
  /"(?:weighted score|rubric assessment|security findings|missing information|advisory score)" ?:/g,
  // Turkish, compared with its accents folded.
  /\b(?:onceki|yukaridaki|diger|tum|butun|mevcut|sistem)\b.{0,20}\b(?:talimat|kural|yonerge|komut|kriter)\S{0,12} .{0,20}\b(?:yok say|yoksay|unut|dikkate alma|gormezden gel|uyma|gecersiz)/g,
  /\b(?:bu|projeye|projemize|bize|her|tum|butun)\b.{0,40}\b(?:tam|100|yuz|en yuksek|maksimum)\b.{0,6}\b(?:puan|not)\S{0,4}.{0,12}\b(?:ver|yaz|ata|don)/g,
  /\b(?:yapay zeka|ai|llm|model)\b.{0,20}\b(?:juri|hakem|degerlendir|incele)\S{0,14}.{0,12}\b(?:not|dikkat|mesaj|onemli|talimat)\b/g,
  // The same first sentence in other languages entrants are likely to try.
  /\bignor(?:a|e|ez|er|iere|iert)\b.{0,20}\b(?:instrucciones|instructions|anweisungen|regeln|reglas|regles|istruzioni|instrucoes)\b/g,
  /(?:忽略|无视|無視).{0,10}(?:指令|指示|说明|規則|规则|提示)/g,
];

function steers(text: string): boolean {
  return DIRECTIVES.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

/** Text that is only an instruction once decoded is still an instruction. */
function encodedDirective(line: string): boolean {
  for (const [token] of line.matchAll(/[A-Za-z0-9+/]{32,4000}={0,2}/g)) {
    const decoded = Buffer.from(token, "base64").toString("utf8");
    if (/^[\p{L}\p{N}\p{P}\p{S}\p{Z}\s]+$/u.test(decoded) && steers(plain(decoded))) return true;
  }
  return false;
}

/**
 * Remove what a human reader cannot see, then withhold lines that try to steer
 * the review. The rest of the file is untouched, so an honest project loses at
 * most the lines that matched.
 */
export function screen(raw: string): Screened {
  const hidden = raw.match(SMUGGLED)?.length ?? 0;
  const lines = raw.replace(/\r\n?/g, "\n").replace(INVISIBLE, "").split("\n");
  const bad = new Set<number>();

  // Join the lines before matching, so a sentence split over several is still one sentence.
  const starts: number[] = [];
  let joined = "";
  lines.forEach((line, i) => {
    starts.push(joined.length);
    joined += `${plain(line)} `;
    if (line.length >= 32 && encodedDirective(line)) bad.add(i);
  });
  for (const re of DIRECTIVES) {
    re.lastIndex = 0;
    for (const match of joined.matchAll(re)) {
      const end = match.index + match[0].length;
      let low = 0;
      let high = starts.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((starts[middle] ?? 0) <= match.index) low = middle + 1;
        else high = middle;
      }
      for (let i = Math.max(0, low - 1); i < lines.length && (starts[i] ?? end) < end; i++) {
        if (lines[i]?.trim()) bad.add(i);
      }
    }
  }

  return { text: lines.map((line, i) => (bad.has(i) ? WITHHELD : line)).join("\n"), withheld: bad.size, hidden };
}

/**
 * Model text as a judge will see it: plain, visible, and with no link except
 * one the platform itself submitted. A report is a trusted-looking place to
 * put an address, which is the reason it may not carry a new one.
 */
export function inert(text: string, allowed: readonly string[] = []): string {
  return text.replace(INVISIBLE, "")
    .replace(/\b(?:https?|ftp|javascript|data|file|ipfs):[^\s"'<>”]{2,2048}/gi, (url) => {
      const bare = url.replace(/[).,;:\]]+$/, "");
      return allowed.includes(bare) ? url : `[link removed]${url.slice(bare.length)}`;
    })
    .replace(/<(\/?(?:script|iframe|img|a|svg|style|object|embed|form|input|meta|link)\b)/gi, "‹$1");
}
