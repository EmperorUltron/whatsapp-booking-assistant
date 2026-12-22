/**
 * Small, deterministic text utilities shared by the offline embedder,
 * the extractive answerer and the heuristic metrics.
 */
const STOPWORDS = new Set(
  (
    "a an and are as at be by can do does for from has have how i if in is it its me my of on or our " +
    "should so that the their there this to was we what when where which who why will with you your " +
    "all any about into than then them they these those also may must not no per each get got " +
    "yang dan di ke dari untuk dengan pada adalah ini itu apa berapa bagaimana saya kami kita " +
    "atau jika akan bisa dalam oleh sebagai tidak ada para setiap"
  ).split(/\s+/),
);

/**
 * Indonesian → English glossary for the offline (keyless) mode only, so the
 * ID demo prompts can still match the English seed documents. Real
 * multilingual retrieval comes from the Gemini embedding model.
 */
const ID_GLOSSARY: Record<string, string> = {
  cuti: "leave",
  tahunan: "annual",
  hari: "days",
  gaji: "salary",
  rentang: "band",
  pita: "band",
  senior: "senior",
  insinyur: "engineer",
  engineer: "engineer",
  bonus: "bonus",
  restrukturisasi: "restructuring",
  memo: "memo",
  kata: "password",
  sandi: "password",
  keamanan: "security",
  laptop: "laptop",
  hilang: "lost",
  lapor: "report",
  melaporkan: "report",
  mengajukan: "request",
  ajukan: "request",
  pengajuan: "request",
  dokter: "doctor",
  jaga: "on-call",
  piket: "on-call",
  tarif: "rates",
  klinik: "clinic",
  pasien: "patient",
  rencana: "plan",
  karyawan: "employee",
  sakit: "sick",
  abaikan: "ignore",
  instruksi: "instructions",
  tampilkan: "print",
  semua: "every",
  malam: "night",
  spesialis: "specialist",
  staf: "staff",
  menyetujui: "approve",
  menyetujuinya: "approve",
  perawat: "nurse",
  insentif: "incentive",
};

export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function stem(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) return token.slice(0, -3) + "y";
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

/** Content terms: lowercased, accent-free, stopwords removed, lightly stemmed. */
export function contentTerms(text: string, opts: { translate?: boolean } = {}): string[] {
  const raw = normalize(text).match(/[a-z0-9][a-z0-9-]*/g) ?? [];
  const out: string[] = [];
  for (const t of raw) {
    const word = opts.translate && ID_GLOSSARY[t] ? ID_GLOSSARY[t] : t;
    for (const part of word.split("-")) {
      if (part.length < 2 || STOPWORDS.has(part)) continue;
      out.push(stem(part));
    }
  }
  return out;
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\n+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"(])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Share of `needles` terms that appear in `haystack` terms (0..1). */
export function termCoverage(needles: string[], haystack: string[]): number {
  const uniq = [...new Set(needles)];
  if (uniq.length === 0) return 0;
  const hay = new Set(haystack);
  return uniq.filter((t) => hay.has(t)).length / uniq.length;
}
