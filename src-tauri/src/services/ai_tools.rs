//! The tools a profile's chat runs in Rust: the webview describes them to the
//! model and shows the calls, the work and the checks happen here.

pub mod file_search;
pub mod files;
pub mod http;
pub mod http_policy;
pub mod permissions;
pub mod run_binding;
pub mod sensitive_files;
pub mod web;

#[cfg(test)]
mod tests;
