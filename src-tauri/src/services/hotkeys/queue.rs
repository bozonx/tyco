//! Runs hotkey presses and releases off the thread that reports them, in the
//! order they came. The global shortcut handler runs on the main thread on
//! macOS and Windows, where an activation would block the interface, and the
//! portal reports presses and releases on separate signal streams.
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::Instant;

use tauri::{AppHandle, Manager};

use super::{voice_gesture, HotkeyTarget};
use crate::errors::AppError;
use crate::locks::MutexExt;
use crate::services::background::{BackgroundServices, StoppableService};
use crate::state::AppState;

pub(crate) enum HotkeyEvent {
    Pressed(HotkeyTarget),
    /// The hotkey id, as in `HotkeyTarget::id`
    Released(String),
}

#[derive(Default)]
struct QueueState {
    is_stopping: bool,
    sender: Option<Sender<HotkeyEvent>>,
}

impl QueueState {
    fn send_or_return(&self, event: HotkeyEvent) -> Option<HotkeyEvent> {
        if self.is_stopping {
            return None;
        }
        match &self.sender {
            Some(sender) => sender.send(event).err().map(|error| error.0),
            None => Some(event),
        }
    }
}

#[derive(Default)]
pub(crate) struct HotkeyQueue(Mutex<QueueState>);

impl StoppableService for HotkeyQueue {
    fn stop(&self) {
        let mut state = self.0.locked();
        state.is_stopping = true;
        drop(state.sender.take());
    }

    fn wait_until(&self, _deadline: Instant) -> bool {
        true
    }
}

pub(super) fn start(app: &AppHandle) -> Result<(), AppError> {
    let (sender, receiver) = channel::<HotkeyEvent>();
    let handle = app.clone();
    app.state::<BackgroundServices>()
        .spawn_thread("hotkey-events", move |stop| {
            for event in receiver {
                if stop.is_stopped() {
                    break;
                }
                handle_event(&handle, event);
            }
        })?;
    let queue = app.state::<HotkeyQueue>();
    let mut state = queue.0.locked();
    if !state.is_stopping {
        state.sender = Some(sender);
    }
    Ok(())
}

/// Queues a hotkey event; without a running queue it is handled at once, unless stopping.
pub(crate) fn dispatch(app: &AppHandle, event: HotkeyEvent) {
    if app
        .try_state::<AppState>()
        .is_some_and(|state| state.is_quitting())
    {
        return;
    }
    let event = {
        let queue = app.state::<HotkeyQueue>();
        let event = queue.0.locked().send_or_return(event);
        event
    };
    if let Some(event) = event {
        handle_event(app, event);
    }
}

fn handle_event(app: &AppHandle, event: HotkeyEvent) {
    match event {
        HotkeyEvent::Pressed(target) => {
            if let Err(error) = voice_gesture::pressed(app, &target, &target.id()) {
                log::error!("Hotkey activation failed: {error}");
            }
        }
        HotkeyEvent::Released(id) => voice_gesture::released(app, &id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivers_events_in_order_and_disconnects_on_shutdown() {
        let (sender, receiver) = channel();
        let queue = HotkeyQueue(Mutex::new(QueueState {
            sender: Some(sender),
            ..QueueState::default()
        }));
        for id in ["first", "second"] {
            assert!(queue
                .0
                .locked()
                .send_or_return(HotkeyEvent::Released(id.into()))
                .is_none());
        }
        queue.stop();
        assert!(queue
            .0
            .locked()
            .send_or_return(HotkeyEvent::Released("late".into()))
            .is_none());
        let received: Vec<_> = receiver
            .into_iter()
            .map(|event| match event {
                HotkeyEvent::Released(id) => id,
                HotkeyEvent::Pressed(_) => panic!("Unexpected press"),
            })
            .collect();
        assert_eq!(received, ["first", "second"]);
    }

    #[test]
    fn hands_the_event_back_when_the_worker_is_gone() {
        let (sender, receiver) = channel();
        drop(receiver);
        let state = QueueState {
            sender: Some(sender),
            ..QueueState::default()
        };
        assert!(matches!(
            state.send_or_return(HotkeyEvent::Released("voice".into())),
            Some(HotkeyEvent::Released(id)) if id == "voice"
        ));
    }
}
