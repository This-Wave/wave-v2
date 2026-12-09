import { LEGACY_SIZE_NAMES, SIZE_INFO } from "@wave/shared";

/** Shared by the order page and the PDF export. */

/** Split the Send flow's " · "-joined pickup notes back into rows. */
export function parseNotes(notes?: string | null) {
  const out = { building: null as string | null, landmark: null as string | null, handover: null as string | null, instructions: null as string | null };
  if (!notes) return out;
  const rest: string[] = [];
  notes.split(" · ").map((p) => p.trim()).filter(Boolean).forEach((p, i) => {
    const m = /^(Landmark|Handover):\s*(.*)$/i.exec(p);
    if (m) {
      if (m[1]!.toLowerCase() === "landmark") out.landmark = m[2] || null;
      else out.handover = m[2] || null;
    } else if (i === 0) out.building = p;
    else rest.push(p);
  });
  out.instructions = rest.join(" · ") || null;
  return out;
}

/** "+233245550101" → "024 555 0101". */
export function localPhone(phone?: string | null): string | null {
  if (!phone) return null;
  const d = phone.replace(/\D/g, "");
  const local = d.startsWith("233") ? `0${d.slice(3)}` : d;
  return local.length === 10 ? `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}` : phone;
}

/** "swell" (or a legacy "large") → "Large". */
export function sizeLabel(size?: string | null): string | null {
  if (!size) return null;
  const key = LEGACY_SIZE_NAMES[size] ?? size;
  return SIZE_INFO.find((s) => s.key === key)?.label ?? size;
}

export function formatGhs(amount: number): string {
  return `GH₵${amount.toFixed(2)}`;
}
