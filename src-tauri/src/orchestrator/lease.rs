use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::Duration,
};

use tauri::AppHandle;
use tokio::sync::{oneshot, Mutex as AsyncMutex, OwnedMutexGuard};

const PRELOAD_CANCEL_TIMEOUT_SECS: u64 = 15;
const LEASE_WAIT_POLL: Duration = Duration::from_secs(2);
pub(crate) const LEASE_WAIT_CANCELLED: &str = "Cancelled while waiting for profile leases.";

/// Serializes `(service, profile_id)` access and cancels pending main-thread UI preloads
/// before opening any automation WebView session.
#[derive(Default)]
pub(crate) struct ProfileLeaseManager {
    locks: Mutex<HashMap<(String, String), Arc<AsyncMutex<()>>>>,
}

#[derive(Debug)]
pub(crate) struct ProfileLeaseGuard {
    _guard: OwnedMutexGuard<()>,
    service: String,
    profile_id: String,
}

impl ProfileLeaseGuard {
    #[allow(dead_code)]
    pub(crate) fn service(&self) -> &str {
        &self.service
    }

    #[allow(dead_code)]
    pub(crate) fn profile_id(&self) -> &str {
        &self.profile_id
    }
}

#[allow(dead_code)]
impl ProfileLeaseManager {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    fn normalize_key(service: &str, profile_id: &str) -> Result<(String, String), String> {
        let service = service.trim().to_ascii_lowercase();
        let profile_id = profile_id.trim().to_string();
        if service.is_empty() {
            return Err("Service name is required to acquire a profile lease.".into());
        }
        if profile_id.is_empty() {
            return Err("Profile ID is required to acquire a profile lease.".into());
        }
        Ok((service, profile_id))
    }

    fn mutex_for(&self, key: &(String, String)) -> Result<Arc<AsyncMutex<()>>, String> {
        let mut map = self
            .locks
            .lock()
            .map_err(|_| "Profile lease registry lock is unavailable.".to_string())?;
        Ok(map
            .entry(key.clone())
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone())
    }

    pub(crate) fn try_acquire_lock(
        &self,
        service: &str,
        profile_id: &str,
    ) -> Result<ProfileLeaseGuard, String> {
        let key = Self::normalize_key(service, profile_id)?;
        let mutex = self.mutex_for(&key)?;
        let guard = mutex.try_lock_owned().map_err(|_| {
            format!(
                "Profile '{profile_id}' for service '{service}' is already busy with another automation task."
            )
        })?;
        Ok(ProfileLeaseGuard {
            _guard: guard,
            service: key.0,
            profile_id: key.1,
        })
    }

    pub(crate) async fn acquire_lock(
        &self,
        service: &str,
        profile_id: &str,
    ) -> Result<ProfileLeaseGuard, String> {
        let key = Self::normalize_key(service, profile_id)?;
        let mutex = self.mutex_for(&key)?;
        let guard = mutex.lock_owned().await;
        Ok(ProfileLeaseGuard {
            _guard: guard,
            service: key.0,
            profile_id: key.1,
        })
    }

    pub(crate) fn acquire_lock_blocking(
        &self,
        service: &str,
        profile_id: &str,
    ) -> Result<ProfileLeaseGuard, String> {
        let key = Self::normalize_key(service, profile_id)?;
        let mutex = self.mutex_for(&key)?;
        let guard = mutex.blocking_lock_owned();
        Ok(ProfileLeaseGuard {
            _guard: guard,
            service: key.0,
            profile_id: key.1,
        })
    }

    /// Cancels any queued workspace preloads on the Tauri main thread so an
    /// automation WebView never races a preload-per-side creation.
    pub(crate) async fn cancel_preloads_async(app: &AppHandle) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        let worker_app = app.clone();
        app.run_on_main_thread(move || {
            if tx.is_closed() {
                return;
            }
            let _ = tx.send(crate::webview_manager::cancel_all_preloads(&worker_app));
        })
        .map_err(|err| format!("Failed to dispatch preload cancellation to main thread: {err}"))?;

        tokio::time::timeout(Duration::from_secs(PRELOAD_CANCEL_TIMEOUT_SECS), rx)
            .await
            .map_err(|_| "Timed out waiting for main-thread preload cancellation.".to_string())?
            .map_err(|_| "Main-thread preload cancellation did not complete.".to_string())?
    }

    pub(crate) fn cancel_preloads_blocking(app: &AppHandle) -> Result<(), String> {
        let (tx, rx) = mpsc::sync_channel(1);
        let abandoned = Arc::new(AtomicBool::new(false));
        let abandoned_flag = abandoned.clone();
        let worker_app = app.clone();
        app.run_on_main_thread(move || {
            if abandoned_flag.load(Ordering::Acquire) {
                return;
            }
            let _ = tx.send(crate::webview_manager::cancel_all_preloads(&worker_app));
        })
        .map_err(|err| format!("Failed to dispatch preload cancellation to main thread: {err}"))?;

        rx.recv_timeout(Duration::from_secs(PRELOAD_CANCEL_TIMEOUT_SECS))
            .map_err(|err| {
                abandoned.store(true, Ordering::Release);
                format!("Timed out waiting for main-thread preload cancellation: {err}")
            })?
    }

    pub(crate) async fn acquire(
        &self,
        app: &AppHandle,
        service: &str,
        profile_id: &str,
    ) -> Result<ProfileLeaseGuard, String> {
        let guard = self.acquire_lock(service, profile_id).await?;
        Self::cancel_preloads_async(app).await?;
        Ok(guard)
    }

    pub(crate) async fn try_acquire_async(
        &self,
        app: &AppHandle,
        service: &str,
        profile_id: &str,
    ) -> Result<ProfileLeaseGuard, String> {
        let guard = self.try_acquire_lock(service, profile_id)?;
        Self::cancel_preloads_async(app).await?;
        Ok(guard)
    }

    pub(crate) fn try_acquire(
        &self,
        app: &AppHandle,
        service: &str,
        profile_id: &str,
    ) -> Result<ProfileLeaseGuard, String> {
        let guard = self.try_acquire_lock(service, profile_id)?;
        Self::cancel_preloads_blocking(app)?;
        Ok(guard)
    }

    pub(crate) fn acquire_blocking(
        &self,
        app: &AppHandle,
        service: &str,
        profile_id: &str,
    ) -> Result<ProfileLeaseGuard, String> {
        let guard = self.acquire_lock_blocking(service, profile_id)?;
        Self::cancel_preloads_blocking(app)?;
        Ok(guard)
    }

    /// Like [`Self::acquire_many`], but while waiting it periodically closes idle
    /// MCP browser sessions (releasing their leases) and gives up with
    /// [`LEASE_WAIT_CANCELLED`] as soon as `is_cancelled` returns true.
    pub(crate) async fn acquire_many_cancellable(
        &self,
        app: &AppHandle,
        service: &str,
        profile_ids: &[String],
        is_cancelled: impl Fn() -> bool,
    ) -> Result<Vec<ProfileLeaseGuard>, String> {
        let unique_sorted: BTreeSet<String> = profile_ids
            .iter()
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty())
            .collect();
        if unique_sorted.is_empty() {
            return Err("At least one profile ID is required.".into());
        }
        let mut guards = Vec::with_capacity(unique_sorted.len());
        for pid in unique_sorted {
            loop {
                if is_cancelled() {
                    return Err(LEASE_WAIT_CANCELLED.into());
                }
                // Tokio's lock future is cancel-safe, so timing out and retrying is fine.
                match tokio::time::timeout(LEASE_WAIT_POLL, self.acquire_lock(service, &pid)).await {
                    Ok(guard) => {
                        guards.push(guard?);
                        break;
                    }
                    Err(_) => {
                        // Idle browser sessions only expire when swept; sweep so an
                        // abandoned browser_open cannot hold this lease forever.
                        let _ = tauri::async_runtime::spawn_blocking(
                            crate::mcp::browser_tools::evict_idle_sessions_now,
                        )
                        .await;
                    }
                }
            }
        }
        if is_cancelled() {
            return Err(LEASE_WAIT_CANCELLED.into());
        }
        Self::cancel_preloads_async(app).await?;
        Ok(guards)
    }

    /// Acquires leases for multiple profiles of the same service in deterministic
    /// sorted order to prevent deadlocks, then cancels UI preloads once.
    pub(crate) async fn acquire_many(
        &self,
        app: &AppHandle,
        service: &str,
        profile_ids: &[String],
    ) -> Result<Vec<ProfileLeaseGuard>, String> {
        let unique_sorted: BTreeSet<String> = profile_ids
            .iter()
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty())
            .collect();
        if unique_sorted.is_empty() {
            return Err("At least one profile ID is required.".into());
        }
        let mut guards = Vec::with_capacity(unique_sorted.len());
        for pid in unique_sorted {
            guards.push(self.acquire_lock(service, &pid).await?);
        }
        Self::cancel_preloads_async(app).await?;
        Ok(guards)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn try_acquire_lock_serializes_same_profile_and_allows_distinct_profiles() {
        let manager = ProfileLeaseManager::new();

        let guard1 = manager.try_acquire_lock("chatgpt", "prof-1").unwrap();
        assert_eq!(guard1.service(), "chatgpt");
        assert_eq!(guard1.profile_id(), "prof-1");

        // Same (service, profile_id) including case variant is blocked
        assert!(manager.try_acquire_lock("ChatGPT", "prof-1").is_err());

        // Different service or different profile_id succeeds concurrently
        let guard_other_service = manager.try_acquire_lock("claude", "prof-1").unwrap();
        let guard_other_profile = manager.try_acquire_lock("chatgpt", "prof-2").unwrap();

        drop(guard1);
        // Re-acquiring after drop succeeds
        let guard_reacquired = manager.try_acquire_lock("chatgpt", "prof-1").unwrap();
        drop((guard_other_service, guard_other_profile, guard_reacquired));
    }

    #[test]
    fn rejects_empty_service_or_profile_id() {
        let manager = ProfileLeaseManager::new();
        assert!(manager.try_acquire_lock("", "p1").is_err());
        assert!(manager.try_acquire_lock("flow", "   ").is_err());
    }

    #[test]
    fn async_acquire_waits_for_prior_guard_release() {
        let manager = Arc::new(ProfileLeaseManager::new());
        tauri::async_runtime::block_on(async {
            let guard = manager.acquire_lock("flow", "acc-1").await.unwrap();
            let manager_clone = manager.clone();
            let waiter = tauri::async_runtime::spawn(async move {
                let second = manager_clone.acquire_lock("flow", "acc-1").await.unwrap();
                second.profile_id().to_string()
            });

            // Yield briefly, ensure lock is still held
            tokio::time::sleep(Duration::from_millis(20)).await;
            assert!(manager.try_acquire_lock("flow", "acc-1").is_err());

            drop(guard);
            let acquired_id = waiter.await.unwrap();
            assert_eq!(acquired_id, "acc-1");
        });
    }
}
