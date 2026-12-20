//! Affiliate menu (docs/rencana-affiliate.md): settings and projects on disk.
//!
//! Layout under the app's local data folder:
//!   affiliate/settings.json          the Pengaturan tab
//!   affiliate/projects/<id>.json     one project (inputs, progress, results, posts)
//! A file is written only when its content changes (fewer SSD writes); writes are atomic.

pub(crate) mod api;
pub(crate) mod browser;
pub(crate) mod keys;
pub(crate) mod media;
pub(crate) mod nexabot;
pub(crate) mod projects;
pub(crate) mod render;
pub(crate) mod threads;
