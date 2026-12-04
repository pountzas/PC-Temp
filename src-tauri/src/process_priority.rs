//! Windows process priority (`ABOVE_NORMAL` only). Non-Windows: no-op.

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::process::Child;
#[cfg(windows)]
use windows_sys::Win32::Foundation::HANDLE;
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{SetPriorityClass, ABOVE_NORMAL_PRIORITY_CLASS};

/// Applies `ABOVE_NORMAL_PRIORITY_CLASS` to a raw process handle.
#[cfg(windows)]
pub trait ProcessPrioritySetter: Send + Sync {
    fn set_above_normal(&self, process: HANDLE) -> Result<(), std::io::Error>;
}

#[cfg(windows)]
pub struct Win32PrioritySetter;

#[cfg(windows)]
impl ProcessPrioritySetter for Win32PrioritySetter {
    fn set_above_normal(&self, process: HANDLE) -> Result<(), std::io::Error> {
        let ok = unsafe { SetPriorityClass(process, ABOVE_NORMAL_PRIORITY_CLASS) };
        if ok == 0 {
            Err(std::io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}

#[cfg(windows)]
fn apply_above_normal_with<S: ProcessPrioritySetter + ?Sized>(
    setter: &S,
    handle: HANDLE,
    label: &str,
) {
    if let Err(err) = setter.set_above_normal(handle) {
        log::warn!("SetPriorityClass(ABOVE_NORMAL) failed for {label}: {err}");
    }
}

#[cfg(windows)]
pub(crate) fn try_set_current_process_above_normal() {
    let handle = unsafe { windows_sys::Win32::System::Threading::GetCurrentProcess() };
    apply_above_normal_with(&Win32PrioritySetter, handle, "pc-temp");
}

#[cfg(windows)]
pub(crate) fn try_set_child_above_normal(child: &Child) {
    let handle = child.as_raw_handle() as HANDLE;
    apply_above_normal_with(&Win32PrioritySetter, handle, "child process");
}

#[cfg(not(windows))]
pub(crate) fn try_set_current_process_above_normal() {}

#[cfg(not(windows))]
pub(crate) fn try_set_child_above_normal(_child: &std::process::Child) {}

#[cfg(all(windows, test))]
pub(crate) mod test_hooks {
    use super::*;
    use std::sync::{Arc, Mutex};

    pub struct RecordingSetter {
        /// Process handles recorded as `usize` so the recorder stays `Send + Sync`.
        calls: Mutex<Vec<usize>>,
        pub fail: bool,
    }

    impl RecordingSetter {
        pub fn new() -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                fail: false,
            }
        }

        pub fn call_count(&self) -> usize {
            self.calls.lock().expect("lock").len()
        }
    }

    impl ProcessPrioritySetter for RecordingSetter {
        fn set_above_normal(&self, process: HANDLE) -> Result<(), std::io::Error> {
            self.calls.lock().expect("lock").push(process as usize);
            if self.fail {
                Err(std::io::Error::from_raw_os_error(5))
            } else {
                Ok(())
            }
        }
    }

    static ACTIVE_SETTER: Mutex<Option<Arc<RecordingSetter>>> = Mutex::new(None);

    pub fn install(setter: Arc<RecordingSetter>) -> PriorityHookGuard {
        let mut g = ACTIVE_SETTER.lock().expect("lock");
        *g = Some(setter);
        PriorityHookGuard
    }

    pub struct PriorityHookGuard;

    impl Drop for PriorityHookGuard {
        fn drop(&mut self) {
            let mut g = ACTIVE_SETTER.lock().expect("lock");
            *g = None;
        }
    }

    pub fn active_recorder() -> Arc<RecordingSetter> {
        ACTIVE_SETTER
            .lock()
            .expect("lock")
            .clone()
            .expect("priority test hook not installed")
    }

    pub(crate) fn try_set_child_above_normal_test(child: &Child) {
        let g = ACTIVE_SETTER.lock().expect("lock");
        match g.as_ref() {
            Some(rec) => apply_above_normal_with(
                rec.as_ref(),
                child.as_raw_handle() as HANDLE,
                "child process",
            ),
            None => try_set_child_above_normal(child),
        }
    }
}

#[cfg(all(windows, test))]
mod tests {
    use super::test_hooks::{active_recorder, install, RecordingSetter};
    use super::*;
    use std::process::Command;
    use std::sync::Arc;

    #[test]
    fn win32_setter_requests_above_normal_on_child() {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "exit 0"]);
        let mut child = cmd.spawn().expect("spawn");
        let recorder = Arc::new(RecordingSetter::new());
        let _guard = install(Arc::clone(&recorder));
        test_hooks::try_set_child_above_normal_test(&child);
        assert_eq!(recorder.call_count(), 1);
        let _ = child.wait();
    }

    #[test]
    fn priority_failure_on_spawn_is_non_fatal() {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "exit 0"]);
        let mut child = cmd.spawn().expect("spawn");
        let mut recorder = RecordingSetter::new();
        recorder.fail = true;
        let recorder = Arc::new(recorder);
        let _guard = install(Arc::clone(&recorder));
        test_hooks::try_set_child_above_normal_test(&child);
        assert_eq!(active_recorder().call_count(), 1);
        let status = child.wait().expect("wait");
        assert!(status.success());
    }
}
