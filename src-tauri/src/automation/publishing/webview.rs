use std::time::Duration;

use serde_json::{json, Value};
use tauri::AppHandle;

use super::{
    PinPublishMode, PinRequest, PinterestPublisher, PublishedPost, ThreadRequest, ThreadsPublisher,
};
use crate::automation::{
    browser::{failed, local_file, Browser},
    AutomationError,
};

pub(crate) struct SocialPublisher<'a>(pub(crate) &'a AppHandle);

const PINTEREST: &[&str] = &["id.pinterest.com", "www.pinterest.com", "pinterest.com"];
const PINTEREST_CREATE_URL: &str = "https://id.pinterest.com/pin-creation-tool/";
const PINTEREST_WARMUP_URL: &str = "https://id.pinterest.com/business/hub/";
const THREADS: &[&str] = &["www.threads.com", "threads.com"];

fn script(action: &str, data: Value) -> String {
    let script = include_str!("social.js");
    let action = json!(action);
    format!("({script})({action}, {data})")
}

fn step(browser: &Browser, action: &str, data: Value) -> Result<(), AutomationError> {
    browser.wait(&script(action, data), 25).map(|_| ())
}

fn publish(
    browser: &Browser,
    platform: &str,
    action: &str,
    mut data: Value,
) -> Result<PublishedPost, AutomationError> {
    let previous = browser.eval(&script("links", json!({"platform": platform})))?;
    if browser
        .eval(&script(action, data.clone()))
        .map_err(|_| AutomationError::SubmissionUnconfirmed)?
        != Value::Bool(true)
    {
        return Err(failed(
            "Publish button was disabled or the destination was not selected",
        ));
    }
    data["previous"] = previous;
    let receipt = browser
        .wait(&script("receipt", data), 120)
        .map_err(|_| AutomationError::SubmissionUnconfirmed)?;
    let permalink = receipt
        .as_str()
        .ok_or(AutomationError::SubmissionUnconfirmed)?;
    Ok(PublishedPost {
        permalink: permalink.into(),
    })
}

impl PinterestPublisher for SocialPublisher<'_> {
    fn publish_pin(&mut self, request: PinRequest<'_>) -> Result<PublishedPost, AutomationError> {
        if request.title.trim().is_empty() || request.board.trim().is_empty() {
            return Err(AutomationError::InvalidInput(
                "A title and board are required",
            ));
        }
        if let Some(link) = request.destination_url {
            let url = tauri::Url::parse(link).map_err(failed)?;
            if !matches!(url.scheme(), "http" | "https") || url.host().is_none() {
                return Err(AutomationError::InvalidInput(
                    "Destination must be a web URL",
                ));
            }
        }
        if request.mode == PinPublishMode::Schedule && request.schedule_at_ms.is_none() {
            return Err(AutomationError::InvalidInput(
                "schedule_at is required when mode is 'schedule'",
            ));
        }
        let media = local_file(request.media)?;
        let browser = Browser::open(
            self.0,
            "pinterest",
            request.profile_id,
            PINTEREST_CREATE_URL,
            PINTEREST,
        )?;
        // Warm-up guard: cold-opening /pin-creation-tool/ can stall blank for >20s.
        // If selectors are missing after 20s (and not a login wall), visit /business/hub/ for 3.5s and return once.
        if browser.wait(&script("pinReady", Value::Null), 20).is_err() {
            if browser.eval(&script("pinLoginWall", Value::Null)).unwrap_or(Value::Bool(false))
                == Value::Bool(true)
            {
                return Err(failed("Pinterest login required for this profile"));
            }
            browser.eval(&format!(
                "location.assign({}); return true;",
                json!(PINTEREST_WARMUP_URL)
            ))?;
            std::thread::sleep(Duration::from_millis(3500));
            browser.eval(&format!(
                "location.assign({}); return true;",
                json!(PINTEREST_CREATE_URL)
            ))?;
            browser.wait(&script("pinReady", Value::Null), 30)?;
        }
        if browser.eval(&script("pinLoginWall", Value::Null)).unwrap_or(Value::Bool(false))
            == Value::Bool(true)
        {
            return Err(failed("Pinterest login required for this profile"));
        }
        browser.upload(
            "#storyboard-upload-input, input[type=\"file\"][data-test-id=\"storyboard-upload-input\"], input[type=\"file\"]",
            &media,
        )?;
        step(
            &browser,
            "pinFields",
            json!({
                "title": request.title, "description": request.description, "url": request.destination_url
            }),
        )?;
        if let Some(alt) = request.alt_text.map(str::trim).filter(|s| !s.is_empty()) {
            step(&browser, "pinAltText", json!({ "altText": alt }))?;
        }
        for topic in request.topics.iter().take(10) {
            let trimmed = topic.trim();
            if trimmed.is_empty() {
                continue;
            }
            if step(&browser, "pinTopicInput", json!({ "topic": trimmed })).is_ok() {
                std::thread::sleep(Duration::from_millis(600));
                let _ = browser.wait(&script("pinTopicPick", json!({ "topic": trimmed })), 5);
            }
        }
        step(&browser, "pinBoard", Value::Null)?;
        step(&browser, "selectBoard", json!({"board": request.board}))?;
        browser.wait(&script("pinPublishReady", Value::Null), 90)?;
        if request.mode == PinPublishMode::Draft {
            return Ok(PublishedPost {
                permalink: String::new(),
            });
        }
        if request.mode == PinPublishMode::Schedule {
            let at_ms = request.schedule_at_ms.unwrap_or(0);
            step(&browser, "pinScheduleOpen", Value::Null)?;
            step(&browser, "pinScheduleSet", json!({ "scheduleAtMs": at_ms }))?;
        }
        publish(
            &browser,
            "pinterest",
            "pinSubmit",
            json!({"platform": "pinterest", "board": request.board}),
        )
    }
}

impl ThreadsPublisher for SocialPublisher<'_> {
    fn publish_thread(
        &mut self,
        request: ThreadRequest<'_>,
    ) -> Result<PublishedPost, AutomationError> {
        if request.parts.is_empty()
            || request
                .parts
                .iter()
                .any(|part| part.trim().is_empty() || part.chars().count() > 500)
        {
            return Err(AutomationError::InvalidInput(
                "Each thread part must contain 1–500 characters",
            ));
        }
        let media = request.root_media.map(local_file).transpose()?;
        let browser = Browser::open(
            self.0,
            "threads",
            request.profile_id,
            "https://www.threads.com/",
            THREADS,
        )?;
        step(&browser, "threadOpen", Value::Null)?;
        step(&browser, "threadReady", Value::Null)?;
        if let Some(topic) = request.topic {
            step(&browser, "threadTopicOpen", Value::Null)?;
            step(&browser, "threadTopicFill", json!({"topic": topic}))?;
            step(&browser, "threadTopicSelect", json!({"topic": topic}))?;
        }
        for (index, part) in request.parts.iter().enumerate() {
            if index > 0 {
                step(&browser, "threadAdd", Value::Null)?;
            }
            step(
                &browser,
                "threadText",
                json!({"index": index, "text": part}),
            )?;
            if let Some(path) = media.as_ref().filter(|_| index == 0) {
                browser.intercept_file_chooser()?;
                step(&browser, "threadAttach", Value::Null)?;
                browser.upload("[role=dialog] input[type=file]", path)?;
                step(&browser, "threadPreview", Value::Null)?;
            }
        }
        publish(
            &browser,
            "threads",
            "threadSubmit",
            json!({"platform": "threads"}),
        )
    }
}
