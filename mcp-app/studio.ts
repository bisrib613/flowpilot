import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/app-with-deps";

type ProfileItem = {
  id: string;
  name: string;
  service: string;
  email?: string | null;
  favorite?: boolean;
  flowSessionId?: string | null;
  bulkExcluded?: boolean;
};

type JobItem = {
  jobId: string;
  kind: "bulk_video" | "motion_control" | "flow_batch" | string;
  status: "queued" | "running" | "done" | "error" | "cancelled" | string;
  phase: string;
  progressPercent: number;
  recentLogs: string[];
  outputDir?: string | null;
  outputPath?: string | null;
  outputPaths?: string[];
  error?: string | null;
  cancelRequested?: boolean;
  createdAtMs?: number;
  updatedAtMs?: number;
};

type BrowserSessionItem = {
  sessionId: string;
  service: string;
  profileId: string;
  idleSecs: number;
};

type CreditEstimate = {
  model: string;
  quality: string;
  duration?: number | null;
  videoCount?: number | null;
  estimatedCreditsPerVideo: number;
  totalEstimatedCredits?: number | null;
};

type StudioPayload = {
  view?: "studio" | "profiles" | "job" | "credits";
  tab?: TabId;
  serviceFilter?: string | null;
  focusJobId?: string | null;
  version?: string;
  profiles?: ProfileItem[];
  jobs?: JobItem[];
  job?: JobItem;
  browserSessions?: BrowserSessionItem[];
  allowedFolders?: string[];
  downloadFolder?: string | null;
  estimate?: CreditEstimate;
};

type TabId = "profiles" | "jobs" | "sessions" | "credits";

const SERVICES = [
  "flow",
  "chatgpt",
  "claude",
  "gemini",
  "aistudio",
  "dola",
  "leonardo",
  "migoo",
  "suno",
  "pinterest",
  "threads",
  "facebook",
  "shopee",
  "tiktok",
  "youtube",
] as const;

const SERVICE_LABELS: Record<string, string> = {
  flow: "Google Flow",
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  aistudio: "AI Studio",
  dola: "Dola",
  leonardo: "Leonardo",
  migoo: "Migoo",
  suno: "Suno",
  pinterest: "Pinterest",
  threads: "Threads",
  facebook: "Facebook",
  shopee: "Shopee",
  tiktok: "TikTok",
  youtube: "YouTube",
};

const TABS: { id: TabId; label: string }[] = [
  { id: "profiles", label: "Profiles" },
  { id: "jobs", label: "Jobs" },
  { id: "sessions", label: "Leases" },
  { id: "credits", label: "Credits" },
];

const state = {
  loading: true,
  activeTab: "profiles" as TabId,
  compactInline: false,
  serviceFilter: "all",
  searchQuery: "",
  selectedProfileIds: new Set<string>(),
  profiles: [] as ProfileItem[],
  jobs: [] as JobItem[],
  browserSessions: [] as BrowserSessionItem[],
  allowedFolders: [] as string[],
  downloadFolder: null as string | null,
  version: "1.7.2",
  estimate: {
    model: "Veo 3.1 - Lite",
    quality: "720p",
    duration: 6,
    videoCount: 5,
    estimatedCreditsPerVideo: 10,
    totalEstimatedCredits: 50,
  } as CreditEstimate,
  statusBanner: "",
  errorBanner: "",
  busyAction: false,
  canMessage: false,
  canUpdateContext: false,
  canServerTools: true,
};

let pollTimer: number | null = null;

const app = new App({ name: "Flowpilot Studio", version: "1.7.2" }, {});

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toFileUri(winOrPosixPath: string): string {
  const normalized = winOrPosixPath.replace(/\\/g, "/");
  if (normalized.startsWith("file://")) return normalized;
  if (/^[a-zA-Z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }
  return `file://${encodeURI(normalized)}`;
}

function syncCapabilities(): void {
  const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
  state.canMessage = Boolean(caps && caps.message);
  state.canUpdateContext = Boolean(caps && caps.updateModelContext);
  state.canServerTools = caps ? Boolean(caps.serverTools ?? true) : true;
}

function applyThemeFromContext(ctx: Record<string, unknown> | undefined): void {
  if (!ctx) return;
  const theme = ctx.theme;
  if (theme === "light" || theme === "dark") {
    applyDocumentTheme(theme);
  }
  const styles = ctx.styles as { variables?: Record<string, string> } | undefined;
  if (styles?.variables) {
    applyHostStyleVariables(styles.variables as Parameters<typeof applyHostStyleVariables>[0]);
  }
}

function ingestResult(raw: unknown): void {
  state.loading = false;
  state.errorBanner = "";
  if (!raw || typeof raw !== "object") {
    render();
    return;
  }
  const obj = raw as Record<string, unknown>;
  const data = ((obj.structuredContent as StudioPayload | undefined) ??
    tryParseFirstText(obj.content)) as StudioPayload | Record<string, unknown> | null;

  if (!data) {
    render();
    return;
  }

  if ("view" in data && data.view === "studio") {
    const sp = data as StudioPayload;
    state.compactInline = false;
    if (sp.tab && TABS.some((t) => t.id === sp.tab)) state.activeTab = sp.tab;
    if (sp.serviceFilter) state.serviceFilter = sp.serviceFilter;
    if (Array.isArray(sp.profiles)) state.profiles = sp.profiles;
    if (Array.isArray(sp.jobs)) state.jobs = sp.jobs;
    if (Array.isArray(sp.browserSessions)) state.browserSessions = sp.browserSessions;
    if (Array.isArray(sp.allowedFolders)) state.allowedFolders = sp.allowedFolders;
    if (sp.downloadFolder !== undefined) state.downloadFolder = sp.downloadFolder ?? null;
    if (sp.version) state.version = sp.version;
  } else if ("profiles" in data && Array.isArray(data.profiles)) {
    state.profiles = data.profiles as ProfileItem[];
    state.activeTab = "profiles";
  } else if ("jobId" in data && typeof data.jobId === "string") {
    const jobItem = normalizeJobPayload(data);
    upsertJob(jobItem);
    state.activeTab = "jobs";
    if (state.profiles.length === 0) void refreshStudioSilently();
  } else if ("estimatedCreditsPerVideo" in data) {
    state.estimate = {
      model: String(data.model ?? state.estimate.model),
      quality: String(data.quality ?? state.estimate.quality),
      duration: typeof data.duration === "number" ? data.duration : state.estimate.duration,
      videoCount: typeof data.videoCount === "number" ? data.videoCount : state.estimate.videoCount,
      estimatedCreditsPerVideo: Number(data.estimatedCreditsPerVideo ?? 0),
      totalEstimatedCredits:
        typeof data.totalEstimatedCredits === "number" ? data.totalEstimatedCredits : null,
    };
    state.activeTab = "credits";
  }

  syncAutoPoll();
  render();
}

function fileBasename(filePath: string): string {
  const parts = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function normalizeJobPayload(data: Record<string, unknown>): JobItem {
  const outputDir =
    typeof data.projectDir === "string" && data.projectDir.trim()
      ? data.projectDir
      : typeof data.outputDir === "string" && data.outputDir.trim()
      ? data.outputDir
      : null;
  const outputPaths = Array.isArray(data.outputPaths)
    ? data.outputPaths.filter(
        (p): p is string => typeof p === "string" && p.trim().length > 0
      )
    : [];
  return {
    jobId: String(data.jobId),
    kind: String(data.kind ?? "bulk_video"),
    status: String(data.status ?? "queued"),
    phase: String(data.phase ?? "queued"),
    progressPercent: Number(data.progressPercent ?? 0),
    recentLogs: Array.isArray(data.recentLogs) ? (data.recentLogs as string[]) : [],
    outputDir,
    outputPath: typeof data.outputPath === "string" ? data.outputPath : null,
    outputPaths,
    error: typeof data.error === "string" ? data.error : null,
    cancelRequested: Boolean(data.cancelRequested),
  };
}

function upsertJob(next: JobItem): void {
  const idx = state.jobs.findIndex((j) => j.jobId === next.jobId);
  if (idx >= 0) {
    const prev = state.jobs[idx];
    state.jobs[idx] = {
      ...next,
      outputDir: next.outputDir ?? prev.outputDir ?? null,
      outputPaths:
        next.outputPaths && next.outputPaths.length > 0
          ? next.outputPaths
          : prev.outputPaths ?? [],
    };
  } else {
    state.jobs.unshift(next);
  }
}

function tryParseFirstText(content: unknown): Record<string, unknown> | null {
  if (!Array.isArray(content)) return null;
  for (const item of content) {
    if (item && typeof item === "object" && (item as { type?: string }).type === "text") {
      const txt = (item as { text?: string }).text;
      if (typeof txt === "string") {
        try {
          const parsed = JSON.parse(txt);
          if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function hasActiveJobs(): boolean {
  return state.jobs.some((j) => j.status === "queued" || j.status === "running");
}

function syncAutoPoll(): void {
  if (hasActiveJobs() && state.canServerTools) {
    if (pollTimer === null) {
      pollTimer = window.setInterval(() => {
        void refreshStudioSilently();
      }, 2500);
    }
  } else if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function refreshStudioSilently(): Promise<void> {
  if (!state.canServerTools) return;
  try {
    const res = await app.callServerTool({ name: "app_studio_state", arguments: {} });
    const payload = ((res as { structuredContent?: StudioPayload }).structuredContent ??
      tryParseFirstText(res.content)) as StudioPayload | null;
    if (payload) {
      if (Array.isArray(payload.profiles)) state.profiles = payload.profiles;
      if (Array.isArray(payload.jobs)) state.jobs = payload.jobs;
      if (Array.isArray(payload.browserSessions)) state.browserSessions = payload.browserSessions;
      if (Array.isArray(payload.allowedFolders)) state.allowedFolders = payload.allowedFolders;
      if (payload.downloadFolder !== undefined) state.downloadFolder = payload.downloadFolder ?? null;
      syncAutoPoll();
      render();
    }
  } catch {
    // Ignore transient background poll errors; manual refresh surfaces failures.
  }
}

async function handleManualRefresh(): Promise<void> {
  if (!state.canServerTools || state.busyAction) return;
  state.busyAction = true;
  state.errorBanner = "";
  render();
  try {
    const res = await app.callServerTool({ name: "app_studio_state", arguments: {} });
    ingestResult(res);
    state.statusBanner = "Synced live state with Flowpilot.";
  } catch (err) {
    state.errorBanner = `Refresh failed: ${String(err)}`;
  } finally {
    state.busyAction = false;
    render();
  }
}

async function handleCancelJob(jobId: string): Promise<void> {
  if (!state.canServerTools || state.busyAction) return;
  state.busyAction = true;
  state.errorBanner = "";
  render();
  try {
    const res = await app.callServerTool({ name: "job_cancel", arguments: { job_id: jobId } });
    const updated = ((res as { structuredContent?: Record<string, unknown> }).structuredContent ??
      tryParseFirstText(res.content)) as Record<string, unknown> | null;
    if (updated && typeof updated.jobId === "string") {
      upsertJob(normalizeJobPayload(updated));
    }
    state.statusBanner = `Cancellation requested for job ${jobId.slice(0, 8)}.`;
  } catch (err) {
    state.errorBanner = `Cancel failed: ${String(err)}`;
  } finally {
    state.busyAction = false;
    syncAutoPoll();
    render();
  }
}

async function handleCloseSession(sessionId: string): Promise<void> {
  if (!state.canServerTools || state.busyAction) return;
  state.busyAction = true;
  state.errorBanner = "";
  render();
  try {
    await app.callServerTool({ name: "browser_close", arguments: { session_id: sessionId } });
    state.browserSessions = state.browserSessions.filter((s) => s.sessionId !== sessionId);
    state.statusBanner = `Released lease for browser session ${sessionId}.`;
  } catch (err) {
    state.errorBanner = `Close session failed: ${String(err)}`;
  } finally {
    state.busyAction = false;
    render();
  }
}

async function handleOpenOutputFile(outputPath: string): Promise<void> {
  state.errorBanner = "";
  try {
    const uri = toFileUri(outputPath);
    const anyApp = app as unknown as {
      request?: (req: { method: string; params: Record<string, unknown> }, schema?: unknown) => Promise<{ isError?: boolean }>;
    };
    if (typeof anyApp.request === "function") {
      const res = await anyApp.request({
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      });
      if (res && res.isError) {
        await navigator.clipboard.writeText(outputPath);
        state.statusBanner = "Copied output file path to clipboard.";
      } else {
        state.statusBanner = "Opened output file in side pane.";
      }
    } else {
      await navigator.clipboard.writeText(outputPath);
      state.statusBanner = "Copied output file path to clipboard.";
    }
  } catch {
    try {
      await navigator.clipboard.writeText(outputPath);
      state.statusBanner = "Copied output file path to clipboard.";
    } catch {
      state.statusBanner = outputPath;
    }
  }
  render();
}

async function handleAttachSelectedProfiles(): Promise<void> {
  if (!state.canUpdateContext) return;
  const chosen = state.profiles.filter((p) => state.selectedProfileIds.has(p.id));
  try {
    if (chosen.length === 0) {
      await app.updateModelContext({ content: [] });
      state.statusBanner = "Cleared attached Flowpilot profile context.";
    } else {
      const summaryLines = chosen.map(
        (p) => `- service="${p.service}", profile_id="${p.id}", name="${p.name}"`
      );
      const text = `Selected Flowpilot profiles (${chosen.length}):\n${summaryLines.join("\n")}`;
      await app.updateModelContext({
        content: [{ type: "text", text }],
      });
      state.statusBanner = `Attached ${chosen.length} profile(s) to your next message.`;
    }
  } catch (err) {
    state.errorBanner = `Could not attach context: ${String(err)}`;
  }
  render();
}

async function handleSendAgentPrompt(promptText: string): Promise<void> {
  if (!state.canMessage) return;
  try {
    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: promptText }],
    });
    state.statusBanner = "Sent instruction to conversation.";
  } catch (err) {
    state.errorBanner = `Could not send message: ${String(err)}`;
  }
  render();
}

async function handleRecalculateCredits(
  model: string,
  quality: string,
  duration: number,
  videoCount: number
): Promise<void> {
  state.estimate.model = model;
  state.estimate.quality = quality;
  state.estimate.duration = duration;
  state.estimate.videoCount = videoCount;
  if (!state.canServerTools) {
    render();
    return;
  }
  try {
    const res = await app.callServerTool({
      name: "flow_estimate_cost",
      arguments: {
        model,
        quality,
        duration,
        video_count: videoCount,
      },
    });
    const payload = ((res as { structuredContent?: Record<string, unknown> }).structuredContent ??
      tryParseFirstText(res.content)) as Record<string, unknown> | null;
    if (payload && typeof payload.estimatedCreditsPerVideo === "number") {
      state.estimate.estimatedCreditsPerVideo = payload.estimatedCreditsPerVideo;
      state.estimate.totalEstimatedCredits =
        typeof payload.totalEstimatedCredits === "number" ? payload.totalEstimatedCredits : null;
    }
  } catch (err) {
    state.errorBanner = `Estimate failed: ${String(err)}`;
  }
  render();
}

function renderProfilesPanel(): string {
  const counts: Record<string, number> = { all: state.profiles.length };
  for (const svc of SERVICES) counts[svc] = 0;
  for (const p of state.profiles) {
    const k = p.service.toLowerCase();
    counts[k] = (counts[k] ?? 0) + 1;
  }

  const busyKeys = new Set(
    state.browserSessions.map((s) => `${s.service.toLowerCase()}:${s.profileId}`)
  );

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.profiles.filter((p) => {
    if (state.serviceFilter !== "all" && p.service.toLowerCase() !== state.serviceFilter) {
      return false;
    }
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.id.toLowerCase().includes(q) ||
      p.service.toLowerCase().includes(q) ||
      (p.email ?? "").toLowerCase().includes(q)
    );
  });

  const filterChips = [
    `<button type="button" class="chip ${state.serviceFilter === "all" ? "is-active" : ""}" data-svc-filter="all">All (${counts.all})</button>`,
    ...SERVICES.filter((svc) => counts[svc] > 0 || state.serviceFilter === svc).map(
      (svc) =>
        `<button type="button" class="chip ${state.serviceFilter === svc ? "is-active" : ""}" data-svc-filter="${svc}">${escapeHtml(SERVICE_LABELS[svc] ?? svc)} (${counts[svc] ?? 0})</button>`
    ),
  ].join("");

  const contextToolbar = state.canUpdateContext
    ? `<div class="selection-bar">
        <span>${state.selectedProfileIds.size} selected</span>
        <div class="row-actions">
          <button type="button" class="btn btn-primary" id="btn-attach-profiles">
            ${state.selectedProfileIds.size > 0 ? "Attach to Next Prompt" : "Clear Attached"}
          </button>
        </div>
      </div>`
    : "";

  const rows =
    filtered.length === 0
      ? `<div class="empty-box">No profiles match the current filter.</div>`
      : `<div class="profile-list">
          ${filtered
            .map((p) => {
              const checked = state.selectedProfileIds.has(p.id);
              const isBusy = busyKeys.has(`${p.service.toLowerCase()}:${p.id}`);
              const openBtn = state.canMessage
                ? `<button type="button" class="btn btn-ghost" data-open-agent-svc="${escapeHtml(p.service)}" data-open-agent-id="${escapeHtml(p.id)}" data-open-agent-name="${escapeHtml(p.name)}">Open in Agent</button>`
                : "";
              return `<div class="profile-row ${checked ? "is-selected" : ""}">
                <label class="profile-check-label">
                  <input type="checkbox" data-profile-check="${escapeHtml(p.id)}" ${checked ? "checked" : ""} />
                  <span class="profile-meta">
                    <span class="profile-title-line">
                      <strong>${escapeHtml(p.name || p.id)}</strong>
                      <span class="badge">${escapeHtml(SERVICE_LABELS[p.service] ?? p.service)}</span>
                      ${p.favorite ? `<span class="badge badge-accent">Favorite</span>` : ""}
                      ${p.bulkExcluded ? `<span class="badge badge-warn">Bulk Excluded</span>` : ""}
                      ${isBusy ? `<span class="badge badge-warn">Lease Active</span>` : ""}
                    </span>
                    <span class="profile-sub-line">
                      <code>${escapeHtml(p.id)}</code>
                      ${p.email ? `<span>${escapeHtml(p.email)}</span>` : ""}
                    </span>
                  </span>
                </label>
                <div class="row-actions">
                  <button type="button" class="btn btn-ghost" data-copy-id="${escapeHtml(p.id)}">Copy ID</button>
                  ${openBtn}
                </div>
              </div>`;
            })
            .join("")}
        </div>`;

  return `
    <div class="panel-stack">
      <div class="filter-bar">
        <label class="visually-hidden" for="profile-search-input">Search profiles</label>
        <input id="profile-search-input" class="text-input" type="search" placeholder="Filter by name, email, service, or ID..." value="${escapeHtml(state.searchQuery)}" />
      </div>
      <div class="chip-row" role="group" aria-label="Filter by service">${filterChips}</div>
      ${contextToolbar}
      ${rows}
    </div>
  `;
}

function renderJobsPanel(): string {
  if (state.jobs.length === 0) {
    return `<div class="empty-box">No Bulk Video or Motion Control jobs recorded in this session yet.</div>`;
  }
  return `<div class="panel-stack">
    ${state.jobs
      .map((job) => {
        const active = job.status === "queued" || job.status === "running";
        const pct = Math.max(0, Math.min(100, Math.round(job.progressPercent || 0)));
        const badgeClass =
          job.status === "done"
            ? "badge-ok"
            : job.status === "error"
            ? "badge-err"
            : job.status === "running" || job.status === "queued"
            ? "badge-accent"
            : "";
        const rawOutputs =
          Array.isArray(job.outputPaths) && job.outputPaths.length > 0
            ? job.outputPaths
            : job.outputPath
            ? [job.outputPath]
            : [];
        const outputFiles = Array.from(
          new Set(rawOutputs.map((p) => p.trim()).filter((p) => p.length > 0))
        );
        const outputButtons = outputFiles
          .map((outPath) => {
            const label =
              outputFiles.length > 1
                ? `Open Output (${fileBasename(outPath)})`
                : "Open Output";
            return `<button type="button" class="btn btn-primary" data-open-output="${escapeHtml(outPath)}">${escapeHtml(label)}</button>`;
          })
          .join("");
        const captionRight =
          outputFiles.length > 1
            ? `<span>${outputFiles.length} episode files ready</span>`
            : job.outputPath
            ? `<code>${escapeHtml(job.outputPath)}</code>`
            : job.outputDir
            ? `<code>${escapeHtml(job.outputDir)}</code>`
            : "";
        const logsHtml =
          job.recentLogs && job.recentLogs.length > 0
            ? `<pre class="log-box">${escapeHtml(job.recentLogs.slice(-12).join("\n"))}</pre>`
            : "";
        return `<article class="card">
          <div class="card-head">
            <div>
              <div class="profile-title-line">
                <strong>${job.kind === "motion_control" ? "Motion Control" : job.kind === "flow_batch" ? "Flow Batch" : "Bulk Video"}</strong>
                <span class="badge ${badgeClass}">${escapeHtml(job.status)}</span>
                <span class="muted">Phase: ${escapeHtml(job.phase)}</span>
              </div>
              <div class="profile-sub-line">
                <code>${escapeHtml(job.jobId)}</code>
                ${job.outputDir ? `<span>Output dir: <code>${escapeHtml(job.outputDir)}</code></span>` : ""}
              </div>
            </div>
            <div class="row-actions">
              ${
                active
                  ? `<button type="button" class="btn btn-danger" data-cancel-job="${escapeHtml(job.jobId)}" ${state.busyAction ? "disabled" : ""}>Cancel</button>`
                  : ""
              }
              ${outputButtons}
            </div>
          </div>
          <div class="progress-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
            <div class="progress-fill" style="width:${pct}%"></div>
          </div>
          <div class="progress-caption"><span>${pct}% complete</span>${captionRight}</div>
          ${job.error ? `<div class="alert alert-err" role="alert">${escapeHtml(job.error)}</div>` : ""}
          ${logsHtml}
        </article>`;
      })
      .join("")}
  </div>`;
}

function renderSessionsPanel(): string {
  const folderList =
    state.allowedFolders.length > 0
      ? `<div class="card">
          <div class="card-title">Allowed Sandbox Roots</div>
          <ul class="folder-list">
            ${state.allowedFolders.map((f) => `<li><code>${escapeHtml(f)}</code></li>`).join("")}
          </ul>
        </div>`
      : "";

  if (state.browserSessions.length === 0) {
    return `<div class="panel-stack">
      <div class="empty-box">No active MCP browser sessions holding profile leases.</div>
      ${folderList}
    </div>`;
  }

  return `<div class="panel-stack">
    ${state.browserSessions
      .map(
        (s) => `<div class="profile-row">
          <div class="profile-meta">
            <div class="profile-title-line">
              <strong>${escapeHtml(SERVICE_LABELS[s.service] ?? s.service)}</strong>
              <code>${escapeHtml(s.sessionId)}</code>
              <span class="badge badge-warn">Idle ${s.idleSecs}s</span>
            </div>
            <div class="profile-sub-line">Profile ID: <code>${escapeHtml(s.profileId)}</code></div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-danger" data-close-session="${escapeHtml(s.sessionId)}" ${state.busyAction ? "disabled" : ""}>Release Lease</button>
          </div>
        </div>`
      )
      .join("")}
    ${folderList}
  </div>`;
}

function renderCreditsPanel(): string {
  const models = [
    "Veo 3.1 - Lite",
    "Omni 1.2 Flash",
  ];
  const qualities = ["360p", "720p", "1080p"];
  const est = state.estimate;
  const total = est.totalEstimatedCredits ?? est.estimatedCreditsPerVideo * (est.videoCount ?? 1);

  return `<div class="panel-stack">
    <div class="card form-grid">
      <div class="field">
        <label for="calc-model">Google Flow Model</label>
        <select id="calc-model" class="select-input">
          ${models
            .map(
              (m) =>
                `<option value="${escapeHtml(m)}" ${est.model === m ? "selected" : ""}>${escapeHtml(m)}</option>`
            )
            .join("")}
        </select>
      </div>
      <div class="field">
        <label for="calc-quality">Resolution Tier</label>
        <select id="calc-quality" class="select-input">
          ${qualities
            .map(
              (q) =>
                `<option value="${q}" ${est.quality === q ? "selected" : ""}>${q}</option>`
            )
            .join("")}
        </select>
      </div>
      <div class="field">
        <label for="calc-duration">Clip Duration (seconds)</label>
        <input id="calc-duration" class="text-input" type="number" min="3" max="10" value="${est.duration ?? 6}" />
      </div>
      <div class="field">
        <label for="calc-count">Scene Count</label>
        <input id="calc-count" class="text-input" type="number" min="1" max="500" value="${est.videoCount ?? 5}" />
      </div>
    </div>
    <div class="metric-row">
      <div class="metric-card">
        <span class="metric-label">Credits per Clip</span>
        <strong class="metric-value">${est.estimatedCreditsPerVideo}</strong>
      </div>
      <div class="metric-card">
        <span class="metric-label">Total Estimated Credits</span>
        <strong class="metric-value">${total}</strong>
      </div>
    </div>
  </div>`;
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  const activeJobsCount = state.jobs.filter(
    (j) => j.status === "queued" || j.status === "running"
  ).length;

  const tabButtons = TABS.map((t) => {
    let countSuffix = "";
    if (t.id === "profiles") countSuffix = ` (${state.profiles.length})`;
    if (t.id === "jobs" && state.jobs.length > 0) {
      countSuffix = activeJobsCount > 0 ? ` (${activeJobsCount} active)` : ` (${state.jobs.length})`;
    }
    if (t.id === "sessions" && state.browserSessions.length > 0) {
      countSuffix = ` (${state.browserSessions.length})`;
    }
    const selected = state.activeTab === t.id;
    return `<button
      type="button"
      role="tab"
      id="tab-${t.id}"
      aria-selected="${selected}"
      aria-controls="panel-${t.id}"
      tabindex="${selected ? 0 : -1}"
      class="tab-btn ${selected ? "is-active" : ""}"
      data-tab="${t.id}"
    >${escapeHtml(t.label + countSuffix)}</button>`;
  }).join("");

  let panelHtml = "";
  if (state.loading) {
    panelHtml = `<div class="empty-box">Connecting to Flowpilot MCP Gateway...</div>`;
  } else if (state.activeTab === "profiles") {
    panelHtml = renderProfilesPanel();
  } else if (state.activeTab === "jobs") {
    panelHtml = renderJobsPanel();
  } else if (state.activeTab === "sessions") {
    panelHtml = renderSessionsPanel();
  } else {
    panelHtml = renderCreditsPanel();
  }

  root.innerHTML = `
    <header class="top-bar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">F</span>
        <div>
          <h1>Flowpilot Studio</h1>
          <p class="subtitle">v${escapeHtml(state.version)} · Local WebView2 &amp; Media Orchestrator</p>
        </div>
      </div>
      <button type="button" class="btn btn-ghost" id="btn-refresh" ${state.busyAction ? "disabled" : ""}>
        ${state.busyAction ? "Syncing..." : "Refresh"}
      </button>
    </header>

    ${state.errorBanner ? `<div class="alert alert-err" role="alert">${escapeHtml(state.errorBanner)}</div>` : ""}
    ${state.statusBanner ? `<div class="alert alert-ok" role="status">${escapeHtml(state.statusBanner)}</div>` : ""}

    <nav class="tab-bar" role="tablist" aria-label="Flowpilot Studio sections">
      ${tabButtons}
    </nav>

    <main id="panel-${state.activeTab}" role="tabpanel" aria-labelledby="tab-${state.activeTab}">
      ${panelHtml}
    </main>
  `;

  wireEvents();
}

function wireEvents(): void {
  document.getElementById("btn-refresh")?.addEventListener("click", () => {
    void handleManualRefresh();
  });

  const tabBar = document.querySelector(".tab-bar");
  tabBar?.addEventListener("keydown", (ev) => {
    const e = ev as KeyboardEvent;
    const idx = TABS.findIndex((t) => t.id === state.activeTab);
    if (idx < 0) return;
    let next = -1;
    if (e.key === "ArrowRight") next = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next >= 0) {
      e.preventDefault();
      state.activeTab = TABS[next].id;
      render();
      document.getElementById(`tab-${state.activeTab}`)?.focus();
    }
  });

  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab as TabId | undefined;
      if (target) {
        state.activeTab = target;
        state.statusBanner = "";
        render();
      }
    });
  });

  const searchInput = document.getElementById("profile-search-input") as HTMLInputElement | null;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      const pos = searchInput.selectionStart ?? searchInput.value.length;
      state.searchQuery = searchInput.value;
      render();
      const restored = document.getElementById("profile-search-input") as HTMLInputElement | null;
      if (restored) {
        restored.focus();
        restored.setSelectionRange(pos, pos);
      }
    });
  }

  document.querySelectorAll<HTMLButtonElement>("[data-svc-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.serviceFilter = btn.dataset.svcFilter ?? "all";
      render();
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-profile-check]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const id = chk.dataset.profileCheck;
      if (!id) return;
      if (chk.checked) state.selectedProfileIds.add(id);
      else state.selectedProfileIds.delete(id);
      render();
    });
  });

  document.getElementById("btn-attach-profiles")?.addEventListener("click", () => {
    void handleAttachSelectedProfiles();
  });

  document.querySelectorAll<HTMLButtonElement>("[data-copy-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.copyId;
      if (!id) return;
      try {
        await navigator.clipboard.writeText(id);
        state.statusBanner = `Copied profile ID: ${id}`;
      } catch {
        state.statusBanner = `Profile ID: ${id}`;
      }
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-open-agent-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const svc = btn.dataset.openAgentSvc ?? "";
      const id = btn.dataset.openAgentId ?? "";
      const name = btn.dataset.openAgentName ?? id;
      void handleSendAgentPrompt(
        `Open Flowpilot browser session for service "${svc}" using profile "${id}" (${name}) and take a snapshot.`
      );
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-cancel-job]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const jobId = btn.dataset.cancelJob;
      if (jobId) void handleCancelJob(jobId);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-open-output]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const out = btn.dataset.openOutput;
      if (out) void handleOpenOutputFile(out);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-close-session]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sid = btn.dataset.closeSession;
      if (sid) void handleCloseSession(sid);
    });
  });

  const modelEl = document.getElementById("calc-model") as HTMLSelectElement | null;
  const qualEl = document.getElementById("calc-quality") as HTMLSelectElement | null;
  const durEl = document.getElementById("calc-duration") as HTMLInputElement | null;
  const cntEl = document.getElementById("calc-count") as HTMLInputElement | null;
  if (modelEl && qualEl && durEl && cntEl) {
    const triggerCalc = () => {
      const dur = Math.max(1, Math.min(30, Number(durEl.value) || 6));
      const cnt = Math.max(1, Math.min(500, Number(cntEl.value) || 1));
      void handleRecalculateCredits(modelEl.value, qualEl.value, dur, cnt);
    };
    modelEl.addEventListener("change", triggerCalc);
    qualEl.addEventListener("change", triggerCalc);
    durEl.addEventListener("change", triggerCalc);
    cntEl.addEventListener("change", triggerCalc);
  }
}

app.ontoolinput = ({ arguments: args }) => {
  if (args && typeof args === "object") {
    const a = args as Record<string, unknown>;
    if (typeof a.tab === "string" && TABS.some((t) => t.id === a.tab)) {
      state.activeTab = a.tab as TabId;
    }
    if (typeof a.service === "string" && a.service.trim()) {
      state.serviceFilter = a.service.trim().toLowerCase();
    }
  }
  render();
};

app.ontoolresult = (result) => {
  ingestResult(result);
};

app.ontoolcancelled = () => {
  state.loading = false;
  state.statusBanner = "Tool execution was cancelled.";
  render();
};

app.onhostcontextchanged = (ctx) => {
  applyThemeFromContext(ctx as unknown as Record<string, unknown>);
};

async function boot(): Promise<void> {
  render();
  try {
    await app.connect();
    syncCapabilities();
    applyThemeFromContext(app.getHostContext() as unknown as Record<string, unknown>);
    if (state.loading && state.canServerTools) {
      await refreshStudioSilently();
      state.loading = false;
      render();
    }
  } catch (err) {
    state.loading = false;
    state.errorBanner = `MCP App connection error: ${String(err)}`;
    render();
  }
}

void boot();
