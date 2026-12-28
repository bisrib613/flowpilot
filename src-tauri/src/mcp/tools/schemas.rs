use serde_json::json;

use super::{inline_app_meta, ToolDefinition, STUDIO_APP_URI};

pub(super) fn list_core_tools() -> Vec<ToolDefinition> {
    let bulk_video_item_schema = json!({
        "type": "object",
        "properties": {
            "scene_number": {
                "type": "integer",
                "minimum": 1,
                "description": "Optional 1-based scene number within the video or episode (defaults to array position)."
            },
            "scene": {
                "type": "integer",
                "minimum": 1,
                "description": "Optional alias for scene_number."
            },
            "clip": {
                "type": "integer",
                "minimum": 1,
                "description": "Optional alias for scene_number."
            },
            "duration": {
                "type": "integer",
                "minimum": 3,
                "maximum": 10,
                "description": "Optional clip duration in seconds for Omni 1.2 Flash (3-10s). Omit or pass null for model default (ignored by Veo 3.1)."
            },
            "assets": {
                "type": "array",
                "items": { "type": "string" },
                "description": "Asset stems to attach to Flow's Ingredients bar without requiring '@<stem>' text in prompt (or alongside inline '@<stem>' mentions)."
            },
            "prompt": {
                "type": "string",
                "description": "Scene video prompt. Write '@<stem>' inline where Flow should insert an ingredient mention token, or list stems in 'assets'."
            }
        },
        "required": ["prompt"]
    });

    vec![
        ToolDefinition {
            name: "flowpilot_studio",
            description: "Open the interactive Flowpilot Studio MCP App dashboard in the side pane or sidebar (service profile explorer, live Bulk Video and Motion Control job progress monitor with Cancel, active browser lease manager, and Google Flow credit calculator).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tab": {
                        "type": "string",
                        "enum": ["profiles", "jobs", "sessions", "credits"],
                        "description": "Optional initial Studio tab to display (default: 'profiles')."
                    },
                    "service": {
                        "type": "string",
                        "enum": crate::webview_manager::SUPPORTED_SERVICES,
                        "description": "Optional initial service filter when opening the 'profiles' tab."
                    }
                },
                "additionalProperties": false
            }),
            meta: Some(json!({
                "ui": {
                    "resourceUri": STUDIO_APP_URI,
                    "visibility": ["model", "app"]
                },
                "com.google.antigravity/ui": {
                    "entrypoints": [
                        { "type": "aux_pane", "title": "Flowpilot Studio" },
                        { "type": "global", "title": "Flowpilot Studio" }
                    ]
                }
            })),
        },
        ToolDefinition {
            name: "app_studio_state",
            description: "Internal app-only state snapshot endpoint for Flowpilot Studio live polling.",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            meta: Some(json!({
                "ui": {
                    "visibility": ["app"]
                }
            })),
        },
        ToolDefinition {
            name: "service_list_profiles",
            description: "List configured Flowpilot profiles from local storage (id, name, service, email, favorite, flowSessionId, plus bulkExcluded on flow profiles), optionally filtered by service. Call this first to discover valid profile IDs.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "service": {
                        "type": "string",
                        "enum": crate::webview_manager::SUPPORTED_SERVICES,
                        "description": "Optional service filter. Omit to list profiles across all services."
                    }
                },
                "additionalProperties": false
            }),
            meta: Some(inline_app_meta()),
        },
        ToolDefinition {
            name: "job_status",
            description: "Query status ('queued', 'running', 'done', 'error', 'cancelled'), phase, progressPercent, recent logs, outputDir, outputPath, outputPaths, and error for an async Bulk Video, Motion Control, or Flow Batch job.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "job_id": {
                        "type": "string",
                        "description": "UUID job ID returned by flow_run_bulk, flow_run_motion, or flow_run_batch."
                    }
                },
                "required": ["job_id"],
                "additionalProperties": false
            }),
            meta: Some(inline_app_meta()),
        },
        ToolDefinition {
            name: "job_cancel",
            description: "Request safe cancellation for a running or queued Bulk Video or Motion Control job.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "job_id": {
                        "type": "string",
                        "description": "UUID job ID to cancel."
                    }
                },
                "required": ["job_id"],
                "additionalProperties": false
            }),
            meta: Some(json!({ "ui": { "visibility": ["model", "app"] } })),
        },
        ToolDefinition {
            name: "flow_estimate_cost",
            description: "Estimate Google Flow credit cost per clip and total project credits before starting a Bulk Video or Motion Control job.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "model": {
                        "type": "string",
                        "enum": ["Veo 3.1 - Lite", "Omni 1.2 Flash"],
                        "description": "Google Flow generation model."
                    },
                    "quality": {
                        "type": "string",
                        "enum": ["360p", "720p", "1080p"],
                        "description": "Output resolution tier (1080p uses the 720p generation credit tier with Flow download upscale)."
                    },
                    "duration": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 30,
                        "description": "Optional clip duration in seconds. Omni 1.2 Flash bills per second over 3-15s (above 10s needs a Pro account); Veo 3.1 uses fixed per-clip pricing and ignores duration."
                    },
                    "video_count": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Optional number of clips to compute totalEstimatedCredits."
                    }
                },
                "required": ["model", "quality"],
                "additionalProperties": false
            }),
            meta: Some(inline_app_meta()),
        },
        ToolDefinition {
            name: "flow_run_bulk",
            description: "Validate a Single-Video or Multi-Episode Short Drama Bulk Video project (inline JSON object or sandboxed JSON file path), estimate credits, and start an async background job on Google Flow. Supports episode ranges, surgical clip revisions, and Flow profile exclusions. Returns jobId immediately; poll job_status until status is 'done', 'error', or 'cancelled'. Only one Bulk Video job can run at a time.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "project": {
                        "type": "object",
                        "description": "Inline Bulk Video project JSON object (mutually exclusive with project_json_path). Provide either 'videos' for a single video or 'episodes' for a multi-episode Short Drama.",
                        "properties": {
                            "project_name": {
                                "type": "string",
                                "description": "Output subfolder and merged MP4 base filename inside output_dir."
                            },
                            "assets": {
                                "type": "array",
                                "description": "Optional reference images to generate on Flow before videos. Declare any upstream asset BEFORE a downstream asset that references it.",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "filename": {
                                            "type": "string",
                                            "description": "Canonical asset stem or filename (e.g. 'grog' or 'grog.png'). Referenced in prompts as '@grog' or in assets arrays as 'grog'."
                                        },
                                        "assets": {
                                            "type": "array",
                                            "items": { "type": "string" },
                                            "description": "Optional stems of earlier generated assets or pre-existing local images in <output_dir>/<project_name>/temp/image/ to attach as ingredients."
                                        },
                                        "prompt": {
                                            "type": "string",
                                            "description": "Image generation prompt. May include inline '@<stem>' mentions of earlier assets."
                                        }
                                    },
                                    "required": ["filename", "prompt"]
                                }
                            },
                            "videos": {
                                "type": "array",
                                "minItems": 1,
                                "description": "Ordered scene clips for a single-video project (mutually exclusive with 'episodes').",
                                "items": bulk_video_item_schema.clone()
                            },
                            "episodes": {
                                "type": "array",
                                "minItems": 1,
                                "description": "Ordered episodes for a multi-episode Short Drama project (mutually exclusive with root 'videos'). Each episode merges into 'Episode XX - Title.mp4'.",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "episode": {
                                            "type": "integer",
                                            "minimum": 1,
                                            "description": "Optional 1-based episode number (defaults to array position)."
                                        },
                                        "title": {
                                            "type": "string",
                                            "description": "Optional episode title included in the merged episode MP4 filename."
                                        },
                                        "videos": {
                                            "type": "array",
                                            "minItems": 1,
                                            "description": "Ordered scene clips for this episode (at least 1 required).",
                                            "items": bulk_video_item_schema
                                        }
                                    },
                                    "required": ["videos"]
                                }
                            }
                        }
                    },
                    "project_json_path": {
                        "type": "string",
                        "description": "Absolute path to an existing Bulk Video project .json file inside Download Folder or allowed_folders (mutually exclusive with project)."
                    },
                    "output_dir": {
                        "type": "string",
                        "description": "Optional absolute path to an existing output directory inside Bulk Output Folder, Download Folder, or allowed_folders (discoverable via files_list). Defaults to Bulk Video's configured Output folder, or Flowpilot's Download Folder if unset."
                    },
                    "profile_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "minItems": 1,
                        "description": "Optional ordered list of Google Flow profile IDs from service_list_profiles (first is primary; rest are credit-failover backups). Defaults to all non-excluded Flow profiles."
                    },
                    "exclude_profile_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional Flow profile IDs or display names to exclude from generation and credit failover for this run."
                    },
                    "model": {
                        "type": "string",
                        "enum": ["Veo 3.1 - Lite", "Omni 1.2 Flash"],
                        "description": "Flow video model (default: 'Veo 3.1 - Lite'). Use Omni 1.2 Flash when per-scene custom duration (3-10s) is needed."
                    },
                    "quality": {
                        "type": "string",
                        "enum": ["360p", "720p", "1080p"],
                        "description": "Video resolution tier (default: '720p')."
                    },
                    "aspect_ratio": {
                        "type": "string",
                        "enum": ["16:9", "9:16"],
                        "description": "Video aspect ratio (default: '16:9')."
                    },
                    "output_mode": {
                        "type": "string",
                        "enum": ["merge", "separate"],
                        "description": "'merge' concatenates episode or project scenes into MP4 with FFmpeg (default); 'separate' keeps individual scene MP4 files."
                    },
                    "start_episode": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Optional 1-based first episode number to generate (inclusive)."
                    },
                    "end_episode": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Optional 1-based last episode number to generate (inclusive)."
                    },
                    "selected_clips": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional '<episode>:<scene>' strings (e.g. ['3:2']) for single-clip or multi-clip surgical revision."
                    },
                    "force_regenerate": {
                        "type": "boolean",
                        "description": "When true, overwrites targeted clips on disk while preserving all other clips and episodes (default: false)."
                    }
                },
                "additionalProperties": false
            }),
            meta: Some(inline_app_meta()),
        },
        ToolDefinition {
            name: "bulk_set_excluded_profiles",
            description: "Add Google Flow profiles to, or remove them from, the persistent exclusion list used by Bulk Video, Flow Generation and Motion Control runs and credit failover. Other entries on the list are kept. Returns the full list after the change; pass profile_ids [] to just read it.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "profile_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Flow profile IDs or exact display names to add or remove."
                    },
                    "mode": {
                        "type": "string",
                        "enum": ["add", "remove"],
                        "default": "add",
                        "description": "add: exclude these profiles (default). remove: take these profiles off the exclusion list."
                    }
                },
                "required": ["profile_ids"],
                "additionalProperties": false
            }),
            meta: Some(json!({ "ui": { "visibility": ["model", "app"] } })),
        },
        ToolDefinition {
            name: "bulk_set_stop_episode",
            description: "Set or clear a live stop-after-episode boundary for the active Bulk Video Short Drama run so Flowpilot finishes that episode cleanly and saves resume metadata.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "stop_after_episode": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Optional 1-based episode number after which to stop cleanly. Omit to clear the early episode stop."
                    }
                },
                "additionalProperties": false
            }),
            meta: Some(json!({ "ui": { "visibility": ["model", "app"] } })),
        },
        ToolDefinition {
            name: "flow_run_motion",
            description: "Start an async Motion Control job (consumes Google Flow credits; NEVER invoke for unrequested testing) that transfers motion from a reference video onto a character image across segmented Google Flow Omni clips and reassembles the final MP4. Returns jobId immediately; poll job_status until status is 'done', 'error', or 'cancelled'.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "image_path": {
                        "type": "string",
                        "description": "Absolute path to an existing character reference image (.png, .jpg, .jpeg, .webp) inside Download Folder or allowed_folders."
                    },
                    "video_path": {
                        "type": "string",
                        "description": "Absolute path to an existing motion reference video (.mp4, .mov, .webm) inside Download Folder or allowed_folders."
                    },
                    "output_dir": {
                        "type": "string",
                        "description": "Optional absolute path to an existing output directory inside allowed_folders (discoverable via files_list). Defaults to motion_output_dir, then the configured Workspace folder, or Browser Download Folder as last-resort fallback."
                    },
                    "profile_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "minItems": 1,
                        "description": "Optional ordered list of Google Flow profile IDs from service_list_profiles for generation and credit failover. Defaults to all configured Flow profiles."
                    },
                    "prompt": {
                        "type": "string",
                        "description": "Optional scene/style instructions. In 'append' mode (default) appended to Flowpilot's default prompt; in 'override' mode replaces it completely. Inline @video / @image mentions are strictly OPTIONAL: if omitted, references are still attached cleanly via the Ingredients bar without injecting @ tokens."
                    },
                    "prompt_mode": {
                        "type": "string",
                        "enum": ["append", "override"],
                        "description": "How 'prompt' is applied: 'append' (default, adds to built-in Motion Control prompt) or 'override' (replaces built-in prompt)."
                    },
                    "model": {
                        "type": "string",
                        "enum": ["Omni 1.2 Flash"],
                        "description": "Omni reference-to-video model: 'Omni 1.2 Flash' (default, flexible 3-10s segments)."
                    },
                    "aspect_ratio": {
                        "type": "string",
                        "enum": ["9:16", "16:9"],
                        "description": "Output video aspect ratio (default: '9:16')."
                    },
                    "quality": {
                        "type": "string",
                        "enum": ["360p", "720p", "1080p"],
                        "description": "Output video resolution (default: '720p')."
                    },
                    "preserve_audio": {
                        "type": "boolean",
                        "description": "Mux the original motion reference video's audio track onto the rendered output (default: true)."
                    },
                    "smart_compress": {
                        "type": "boolean",
                        "description": "Optional speed-fit compression up to 1.5x to reduce segment count (e.g. <=15s fits in 1 segment), restored back to original speed with synced audio on finish (default: false)."
                    }
                },
                "required": ["image_path", "video_path"],
                "additionalProperties": false
            }),
            meta: Some(inline_app_meta()),
        },
        ToolDefinition {
            name: "flow",
            description: "Direct Google Flow Studio action tool for single-shot generation or cookie consent without creating Bulk temp folders. Supports 'generate_image' (text-to-image / image-to-image), 'generate_video' (text-to-video / image-to-video / ingredients), and 'accept_cookies'. IMPORTANT: 'generate_image' and 'generate_video' consume real Google Flow credits — NEVER invoke them just to test unless the user explicitly asks to generate. '@mention' tokens in prompt are OPTIONAL: if you provide reference_images[] without writing @filename in prompt, Flowpilot attaches them automatically via the '+' Ingredients bar; if you write @filename inline in prompt, its exact inline position is preserved. Pass the returned project_url into subsequent calls to keep generating in the same project and reuse canvas assets.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["generate_image", "generate_video", "accept_cookies"],
                        "description": "Action to perform on Google Flow."
                    },
                    "prompt": {
                        "type": "string",
                        "description": "Generation prompt (required for generate_image and generate_video). Optional @filename inline mentions are preserved in-place; omitting @ is valid and still attaches all reference_images[] via Ingredients."
                    },
                    "reference_images": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional list of absolute local image paths (png/jpg/jpeg/webp, max 30 MB each; any folder, allowed_folders not required). Checked by filename on the Flow canvas (reused if already present in project_url, uploaded otherwise)."
                    },
                    "project_url": {
                        "type": "string",
                        "description": "Optional https://flow.google.com/project/... URL from a previous call. Omit to create a new Flow project; pass it to continue generating in the same project."
                    },
                    "output_dir": {
                        "type": "string",
                        "description": "Optional absolute destination folder inside allowed_folders (no temp subfolder is created). Defaults to Workspace / Download Folder."
                    },
                    "filename": {
                        "type": "string",
                        "description": "Optional output filename stem without extension (e.g. 'hero' or 'shot1'); the media extension is added automatically and any extension given is dropped. Defaults to a generated timestamped name."
                    },
                    "profile_id": {
                        "type": "string",
                        "description": "Optional Google Flow profile ID from service_list_profiles. Defaults to the first configured Flow profile."
                    },
                    "aspect_ratio": {
                        "type": "string",
                        "enum": ["9:16", "16:9", "3:4", "4:5", "1:1"],
                        "description": "Output aspect ratio (default: '9:16'). generate_image accepts all five; generate_video only '9:16' or '16:9'."
                    },
                    "model": {
                        "type": "string",
                        "enum": [
                            "Nano Banana 3",
                            "Nano Banana 2.1",
                            "Nano Banana 2 Lite",
                            "Veo 3.1 - Lite",
                            "Omni 1.2 Flash"
                        ],
                        "description": "Model to select. For generate_image: 'Nano Banana 3', 'Nano Banana 2.1', or 'Nano Banana 2 Lite' (omit to keep Flow's default image model). For generate_video: 'Veo 3.1 - Lite' (default) or 'Omni 1.2 Flash'."
                    },
                    "quality": {
                        "type": "string",
                        "enum": ["360p", "720p", "1080p"],
                        "description": "Video resolution for generate_video (default: '720p')."
                    },
                    "duration": {
                        "type": "integer",
                        "minimum": 3,
                        "maximum": 15,
                        "description": "Optional clip duration in seconds for Omni video models: 3-10 on every account, up to 15 on Pro accounts (ignored for Veo 3.1 and generate_image)."
                    },
                    "min_credits": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Optional minimum Flow credits required on the active profile before submitting (checked before generation; fails with InsufficientCredits if below this threshold)."
                    }
                },
                "required": ["action"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "flow_run_batch",
            description: "Generate many images on Google Flow in one background job. One browser and one Flow project are reused across items (a new project only after 40 generations), items run in order, references shared by several items are uploaded once per project, and profiles fail over automatically when credits run out. Returns jobId immediately: poll job_status (live outputPaths, recent_logs, progress) and stop with job_cancel. IMPORTANT: consumes real Google Flow credits (one per item) — never call just to test. Write @name inline in a prompt (name = reference file name without extension) to place that reference at that position; references not mentioned are still attached via Ingredients.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "items": {
                        "type": "array",
                        "description": "Images to generate, in order (1-200). Each item becomes one image.",
                        "minItems": 1,
                        "maxItems": 200,
                        "items": {
                            "type": "object",
                            "properties": {
                                "prompt": { "type": "string", "description": "Image prompt. Optional @name mentions of this item's reference_images." },
                                "reference_images": {
                                    "type": "array",
                                    "maxItems": 10,
                                    "items": { "type": "string" },
                                    "description": "Absolute local image paths (png/jpg/jpeg/webp, max 30 MB; any folder). Different files must not share a file name."
                                },
                                "filename": { "type": "string", "description": "Output file name without extension (e.g. 'pin1'). Omit to keep Flow's download name." }
                            },
                            "required": ["prompt"],
                            "additionalProperties": false
                        }
                    },
                    "profile_id": { "type": "string", "description": "Flow profile to start with (from service_list_profiles). Defaults to the first Flow profile; others are used on credit failover unless bulk-excluded." },
                    "aspect_ratio": { "type": "string", "enum": ["9:16", "16:9", "3:4", "4:5", "1:1"], "description": "Image aspect ratio for every item (default '9:16')." },
                    "model": { "type": "string", "enum": ["Nano Banana 3", "Nano Banana 2.1", "Nano Banana 2 Lite"], "description": "Image model (default 'Nano Banana 3')." },
                    "output_dir": { "type": "string", "description": "Destination folder inside allowed_folders; images go to its 'image' subfolder. Defaults to Workspace / Download Folder." },
                    "skip_existing": { "type": "boolean", "description": "Skip items whose filename already exists in the output folder (default false; otherwise a numbered copy is written)." }
                },
                "required": ["items"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "chatgpt_prompt",
            description: "Send a prompt to an authenticated ChatGPT WebView profile and wait synchronously for the assistant's Markdown reply and extracted code_blocks. Prefer this over browser_* tools for standard ChatGPT Q&A or code generation.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "prompt": {
                        "type": "string",
                        "description": "Non-empty prompt text to send to ChatGPT."
                    },
                    "profile_id": {
                        "type": "string",
                        "description": "Optional ChatGPT profile ID from service_list_profiles. Defaults to the first configured ChatGPT profile."
                    },
                    "conversation_url": {
                        "type": "string",
                        "description": "Optional https://chatgpt.com/c/... URL to continue an existing thread (ignored when new_chat is true)."
                    },
                    "new_chat": {
                        "type": "boolean",
                        "description": "Open a fresh ChatGPT thread before sending (default: false)."
                    },
                    "auto_failover": {
                        "type": "boolean",
                        "description": "Automatically retry on the next configured ChatGPT profile if rate-limited (default: true)."
                    },
                    "timeout_secs": {
                        "type": "integer",
                        "minimum": 10,
                        "maximum": 900,
                        "description": "Maximum seconds to wait for ChatGPT's response to finish streaming (default: 240)."
                    }
                },
                "required": ["prompt"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "claude_prompt",
            description: "Send a prompt to an authenticated Claude WebView profile and wait synchronously for the assistant's Markdown reply and extracted code_blocks. Prefer this over browser_* tools for standard Claude Q&A or code generation.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "prompt": {
                        "type": "string",
                        "description": "Non-empty prompt text to send to Claude."
                    },
                    "profile_id": {
                        "type": "string",
                        "description": "Optional Claude profile ID from service_list_profiles. Defaults to the first configured Claude profile."
                    },
                    "conversation_url": {
                        "type": "string",
                        "description": "Optional https://claude.ai/chat/... URL to continue an existing thread (ignored when new_chat is true)."
                    },
                    "new_chat": {
                        "type": "boolean",
                        "description": "Open a fresh Claude chat before sending (default: false)."
                    },
                    "auto_failover": {
                        "type": "boolean",
                        "description": "Automatically retry on the next configured Claude profile if rate-limited (default: true)."
                    },
                    "timeout_secs": {
                        "type": "integer",
                        "minimum": 10,
                        "maximum": 900,
                        "description": "Maximum seconds to wait for Claude's response to finish streaming (default: 240)."
                    }
                },
                "required": ["prompt"],
                "additionalProperties": false
            }),
            meta: None,
        },
    ]
}