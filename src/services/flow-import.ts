import { invoke } from "@tauri-apps/api/core"

export type FlowImportFilePayload = {
  fileName: string
  rawText: string
}

export type FlowImportRowStatus = "ready" | "duplicate" | "invalid"

export type FlowImportRow = {
  lineNumber: number
  email: string
  profileName: string
  password: string
  status: FlowImportRowStatus
  error?: string
}

export type FlowLoginStepStatus =
  | "queued"
  | "signing_in"
  | "verification_required"
  | "signed_in"
  | "wrong_password"
  | "account_not_found"
  | "password_missing"
  | "skipped"
  | "cancelled"
  | "window_closed"
  | "verification_timeout"
  | "timeout"
  | "error"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function isValidEmail(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 254 || !EMAIL_RE.test(trimmed)) return false
  const at = trimmed.indexOf("@")
  const domain = trimmed.slice(at + 1)
  return !domain.startsWith(".") && !domain.endsWith(".")
}

function detectDelimiter(line: string): string {
  if (line.includes("\t")) return "\t"
  if (line.includes(",")) return ","
  if (line.includes(";")) return ";"
  return ","
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const fields: string[] = []
  let current = ""
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === delimiter && !inQuotes) {
      fields.push(current.trim())
      current = ""
    } else {
      current += ch
    }
  }
  fields.push(current.trim())
  return fields
}

function isHeaderRow(fields: string[]): boolean {
  const first = (fields[0] || "").replace(/^\ufeff/, "").trim().toLowerCase()
  if (isValidEmail(first)) return false
  return first === "email" || first === "e-mail" || first === "gmail" || first === "account" || first === "akun"
}

export function parseFlowImportText(raw: string, existingFlowEmails: Set<string>): FlowImportRow[] {
  const rows: FlowImportRow[] = []
  const seenInBatch = new Set<string>()
  const normalizedExisting = new Set(Array.from(existingFlowEmails, (e) => e.trim().toLowerCase()))
  let headerChecked = false

  const lines = raw.split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNumber = idx + 1
    const trimmed = lines[idx].replace(/^\ufeff/, "").trim()
    if (!trimmed || trimmed.startsWith("#")) continue

    const fields = splitDelimitedLine(trimmed, detectDelimiter(trimmed))
    if (!headerChecked) {
      headerChecked = true
      if (isHeaderRow(fields)) continue
    }

    const email = (fields[0] || "").trim().toLowerCase()
    const password = fields[1] || ""
    const customName = (fields[2] || "").trim()
    const profileName = (customName || email).slice(0, 80)

    if (!isValidEmail(email)) {
      rows.push({
        lineNumber,
        email,
        profileName,
        password,
        status: "invalid",
        error: "Invalid email",
      })
      continue
    }

    const isDuplicate = normalizedExisting.has(email) || seenInBatch.has(email)
    seenInBatch.add(email)
    rows.push({
      lineNumber,
      email,
      profileName,
      password,
      status: isDuplicate ? "duplicate" : "ready",
      error: isDuplicate ? "Already exists" : undefined,
    })
  }

  return rows
}

export async function chooseFlowImportFile(): Promise<FlowImportFilePayload | null> {
  return invoke<FlowImportFilePayload | null>("choose_flow_import_file")
}

export async function loadGoogleReloginStatus(): Promise<boolean> {
  return invoke<boolean>("google_relogin_status")
}

export async function runFlowFreshLogin(params: {
  accountId: string
  email: string
  password: string | null
  useSharedPassword: boolean
  cleanupOnFailure?: boolean
}): Promise<FlowLoginStepStatus> {
  return invoke<FlowLoginStepStatus>("run_flow_fresh_login", {
    accountId: params.accountId,
    email: params.email,
    password: params.password,
    useSharedPassword: params.useSharedPassword,
    cleanupOnFailure: Boolean(params.cleanupOnFailure),
  })
}

export async function skipFlowFreshLogin(): Promise<void> {
  await invoke("skip_flow_fresh_login")
}

export async function cancelFlowFreshLogin(): Promise<void> {
  await invoke("cancel_flow_fresh_login")
}
