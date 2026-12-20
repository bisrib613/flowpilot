import { angles } from "../../affiliate/knowledge"

// Affiauto's 21 content types, grouped so the list reads quickly (docs/rencana-affiliate.md, 2.3).
const GROUPS: [string, string[]][] = [
  ["Orang bicara", ["ugc", "review", "podcast", "interview", "seminar"]],
  ["Demo produk", ["demo", "unboxing", "detail", "tangan", "asmr", "showcase"]],
  ["Fashion", ["tryon", "flatlay", "mirror", "pov"]],
  ["Format jualan", ["masalah", "beforeafter", "versus", "listicle", "haul", "ads"]],
]

const INFO = angles.ANGLE_INFO as Record<string, { label: string; desc: string }>

export function angleLabel(key: string): string {
  if (!key || key === "auto") return "Otomatis"
  return INFO[key]?.label || key
}

export default function ContentTypeSelect({ value, onChange, id, compact = false }: { value: string; onChange: (v: string) => void; id?: string; compact?: boolean }) {
  const current = value || "auto"
  return (
    <>
      <select id={id} value={current} onChange={(e) => onChange(e.target.value)} aria-label="Jenis konten">
        <option value="auto">Otomatis (sesuai kategori produk)</option>
        {GROUPS.map(([group, keys]) => (
          <optgroup key={group} label={group}>
            {keys.filter((k) => INFO[k]).map((k) => (
              <option key={k} value={k}>{INFO[k].label}</option>
            ))}
          </optgroup>
        ))}
      </select>
      {!compact && <span>{current === "auto" ? "Dipilih dari kategori produk, berganti antar video." : INFO[current]?.desc}</span>}
    </>
  )
}
