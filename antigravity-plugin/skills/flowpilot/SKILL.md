---
name: flowpilot
description: >-
  Orchestrate Flowpilot desktop WebView2 profiles, Google Flow Single-Video and
  Multi-Episode Short Drama Bulk Video pipelines, surgical clip revisions,
  Motion Control jobs, ChatGPT and Claude prompt sessions, interactive
  authenticated browser automation across 10 services, and the Flowpilot Studio
  MCP App. Use when automating Flow video generation, managing multi-account
  sessions, or driving authenticated web apps in Flowpilot.
---

# Flowpilot MCP & Studio Guide

Flowpilot exposes an authenticated Windows WebView2 multi-profile runtime and media pipeline at `http://127.0.0.1:48190/mcp`, paired with the **Flowpilot Studio** MCP App (`ui://flowpilot/studio.html`).

## Supported Services (No Default Service)

Flowpilot treats all 14 services as peers and has **no default service**:
- Creative: `flow` (`https://flow.google.com/`), `chatgpt` (`https://chatgpt.com/`), `claude` (`https://claude.ai/`), `gemini` (`https://gemini.google.com/app`), `aistudio` (`https://aistudio.google.com/`), `dola` (`https://www.dola.com/`), `leonardo` (`https://app.leonardo.ai/`), `migoo` (`https://migoo.ai/home`), `suno` (`https://suno.com/`)
- Social & Commerce: `youtube` (`https://studio.youtube.com/`), `pinterest` (`https://www.pinterest.com/`), `threads` (`https://www.threads.com/`), `facebook` (`https://www.facebook.com/`), `shopee` (`https://shopee.co.id/`), `tiktok` (`https://www.tiktok.com/tiktokstudio`)

## Workflow Playbooks

### 1. Discovery & Interactive Dashboard
1. Call `service_list_profiles` first to retrieve real profile IDs (`id`, `name`, `service`, `email`, `flowSessionId`, plus `bulkExcluded` on `flow` profiles). Never invent profile IDs.
2. Call `files_list` (`{}`) before passing any local path to `flow_run_bulk`, `flow_run_motion`, or `browser_screenshot` so you stay within `allowed_folders` or the default Download Folder.
3. Call `flowpilot_studio` (`{}` or `{"tab": "jobs"}`) to open the interactive **Flowpilot Studio** UI in the side pane, allowing the user to filter profiles, see `Bulk Excluded` badges, attach profile IDs to their next prompt, monitor live `outputDir` and per-episode `outputPaths`, cancel jobs, release stuck browser leases, or calculate credits.

### 2. Google Flow Bulk Video & Multi-Episode Short Drama (`flow_run_bulk`)
1. Estimate credits first with `flow_estimate_cost` (`model`, `quality`, `duration`, `video_count`).
2. Read the matching template resource before constructing an inline `project`:
   - **Single Video (`videos[]`)**: read `flowpilot://templates/bulk-project.json`. Merges clips into `<output_dir>/<project_name>/<project_name>.mp4`.
   - **Multi-Episode Short Drama (`episodes[]`)**: read `flowpilot://templates/bulk-drama.json`. Each episode item (`{ "episode": 1, "title": "...", "videos": [...] }`) merges incrementally into `<output_dir>/<project_name>/Episode 01 - <Title>.mp4` (or `Episode 01.mp4` when untitled) and stores raw scene clips under `temp/videos/ep-01/`. Do not pass both root `videos` and root `episodes` in the same project.
   - Declare upstream `assets` before any downstream asset or scene that references them. Only assets transitively required by the targeted clips are generated.
   - Use `@<stem>` inside `prompt` for inline Flow mention chips, and list `["<stem>"]` inside `assets` to attach generated or local images (`<output_dir>/<project_name>/temp/image/`) as ingredients.
   - Leave `"duration": null` unless per-clip duration (3-10s) is needed; custom clip durations require `Omni 1.2 Flash` (`Veo 3.1` models use fixed clip duration).
3. **Episode Range & Surgical Clip Revision**:
   - Pass `start_episode` and/or `end_episode` (1-based) to run a contiguous range of episodes; already-completed episodes on disk are skipped automatically at 0 credits unless `force_regenerate` is `true`.
   - Pass `selected_clips` as `"<episode>:<scene>"` strings (for example `["3:2"]` or `["1:4", "3:2"]`) with `force_regenerate: true` to overwrite and regenerate only those specific clips on disk while preserving every other clip and episode, then re-merge the affected episode MP4. For single-video projects, episode is `1` (for example `["1:2"]`).
4. **Profile Exclusions & Early Episode Stop**:
   - Call `bulk_set_excluded_profiles` (`{"profile_ids": [...]}`, `mode` `"add"` by default or `"remove"`) to add Flow profiles (by ID or exact display name) to, or take them off, the persistent list skipped during Bulk Video, Flow Generation and Motion Control runs and credit failover. Other entries stay on the list; pass `[]` to just read it. For a one-off run, pass `exclude_profile_ids` directly on `flow_run_bulk`.
   - While a Multi-Episode Short Drama job is running, call `bulk_set_stop_episode` (`{"stop_after_episode": 2}`, or `null` to clear) to finish that episode cleanly, write the merged episode MP4, and save resume metadata without cancelling mid-clip.
5. **Live Job Outputs**:
   - `flow_run_bulk` returns `jobId`, `episodeCount` (`0` for single-video, episode count for Short Drama), `outputDir`, and `projectDir` immediately.
   - Poll `job_status` (`job_id`) until `status` is `done`, `error`, or `cancelled`. Even while `status` is `queued` or `running`, `job_status` exposes `outputDir` and appends each finished episode MP4 to `outputPaths` in real time.

### 3. Single-Shot Flow Studio (`flow`) & Motion Control (`flow_run_motion`)
1. **Direct single-shot Flow (`flow`)**: Use `flow` (`action: "generate_image"`, `"generate_video"`, or `"accept_cookies"`) for one-off generation without creating Bulk temp folders. Pass `reference_images[]` as absolute local image paths (any folder; `allowed_folders` is only required for `output_dir`). Flowpilot checks the canvas by filename and reuses existing assets. Image `aspect_ratio` can be `9:16`, `16:9`, `3:4`, `4:5`, or `1:1` (video: `9:16`/`16:9` only); `filename` is a stem without extension. Pass the returned `project_url` into follow-up calls to chain image-to-video in the same project.
   - **Many images (`flow_run_batch`)**: For two or more images, prefer one `flow_run_batch` call over repeated `flow` calls. Each item has `prompt`, optional `reference_images[]`, and optional `filename` stem; one browser and project are reused, shared references upload once, and profiles fail over on credits. Choose `model` (`Nano Banana 3` default, `Nano Banana 2.1`, `Nano Banana 2 Lite`) and `aspect_ratio`. It returns `jobId`; poll `job_status` (saved images appear in `outputPaths`) and use `job_cancel` to stop. Two different reference files must not share a file name, because `@name` is the file name without extension.
2. **`@mention` is OPTIONAL**: Neither `flow`, `flow_run_bulk`, nor `flow_run_motion` (`override` mode) requires `@` tokens in the prompt. If omitted, references are automatically attached via the `+` Ingredients bar; if written inline in a sentence, their exact inline position is preserved.
3. **Never test-spend credits**: `flow` (`generate_image`/`generate_video`), `flow_run_bulk`, and `flow_run_motion` consume real Google Flow credits — never invoke them merely to "test" unless explicitly instructed by the user.
4. **Motion Control (`flow_run_motion`)**: Verify both `image_path` (.png/.jpg/.webp) and `video_path` (.mp4/.mov/.webm) reside inside an allowed sandbox folder via `files_list`. Supports `quality` (`360p`/`720p`/`1080p`) and `smart_compress` (fit up to `1.5x` to reduce segments). Poll `job_status` (`job_id`) until `status` reaches `done`, `error`, or `cancelled`.

### 4. Chat Sessions vs Interactive Browser Sessions
- **Standard Q&A / Code Generation**: Prefer `chatgpt_prompt` and `claude_prompt` over `browser_*`. Both wait synchronously for streaming completion, support `conversation_url` thread continuation and rate-limit `auto_failover`, and return clean Markdown plus `code_blocks`.
- **Interactive UI Automation**:
  1. Call `browser_open` with an explicit `service` (required) and optional `profile_id`.
  2. Call `browser_snapshot` after opening or navigating to get fresh element refs (`e1`, `e2`, ...).
  3. Drive interactions with `browser_click`, `browser_type`, `browser_press_key`, `browser_scroll`, `browser_wait`, `browser_eval`, and `browser_screenshot`.
     - Sign-in popups (e.g. "Continue with Google"): when a click opens a popup, `window` becomes `"popup"` and every browser tool acts on the popup until it closes, then returns to the main window. Use `browser_navigate` with `action: "close_popup"` to close a stuck popup.
     - Google sign-in buttons and One Tap live in cross-origin iframes listed under `frames` in `browser_snapshot`; they have no refs, so take `browser_screenshot` and click by `x`/`y`.
  4. **Always call `browser_close`** as soon as the browser workflow finishes so the exclusive `(service, profile_id)` lease is released for Bulk Video, Motion Control, or chat tools.

### 5. Facebook Page Posts (`facebook_post`)
1. Call `facebook_pages` to list connected Pages (`profile_id`, `pages[].id`, `pages[].name`, `expiresAt`). If none is connected, tell the user to open Facebook > Add account in Flowpilot, choose Token and paste a Page or user access token; never ask for the token in chat.
2. Call `facebook_post` with `page` (id or exact name), `message`, and either `link`, `photos` (1-10 local paths inside `allowed_folders`) or one `video`. Pass `schedule_at` (RFC 3339 with zone, e.g. `2026-12-20T19:00:00+07:00`, at least 10 minutes ahead) to schedule instead of publishing now.
3. Posts are public: confirm the final text, media and Page with the user before calling `facebook_post`. It uses the Graph API and takes no browser lease. Personal timelines and Groups are not supported by the API; use `browser_open` with service `facebook` only when the user asks for those.
4. To explore a Page: `facebook_posts` lists recent posts (or scheduled ones with `scheduled: true`); `facebook_post_update` edits text, publishes a scheduled post now or reschedules it; `facebook_post_delete` deletes permanently. Confirm edits and deletions with the user first. Each post has a `url` the user can open.
