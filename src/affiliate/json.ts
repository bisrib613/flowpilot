// Reading a brain's JSON answer, adopted from Affiauto (groq.js extractJson / repairJson): a fenced block or the first
// {…} in the text; loose JSON (raw line breaks inside strings, trailing commas, smart quotes around keys) is repaired.
export function repairJson(j: string): string {
  let out = ""
  let str = false
  let esc = false
  for (const ch of String(j).replace(/^\uFEFF/, "")) {
    if (str) {
      if (esc) { out += ch; esc = false; continue }
      if (ch === "\\") { out += ch; esc = true; continue }
      if (ch === '"') { out += ch; str = false; continue }
      out += ch === "\n" ? "\\n" : ch === "\r" ? "" : ch === "\t" ? "\\t" : ch < " " ? " " : ch
      continue
    }
    if (ch === '"') { str = true; out += ch; continue }
    out += ch === "\u201c" || ch === "\u201d" ? '"' : ch
  }
  return out.replace(/,(\s*[}\]])/g, "$1")
}

export function extractJson(text: string): unknown {
  let t = String(text || "").trim()
  t = t.replace(/<think>[\s\S]*?<\/think>/g, "").trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) t = fence[1].trim()
  const a = t.indexOf("{")
  const b = t.lastIndexOf("}")
  if (a < 0 || b < a) throw new Error("Jawaban bukan JSON")
  const j = t.slice(a, b + 1)
  try { return JSON.parse(j) } catch { return JSON.parse(repairJson(j)) }
}
