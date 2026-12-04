//! Spawns and talks to the `lhm-reader` JSON-lines sidecar (HW-05).

#[cfg(feature = "lhm-measure")]
use super::lhm_measure;
use crate::ipc::lhm_protocol::{parse_response, LhmReadCmd, LhmResponse};
use crate::sensors::source::LhmCpuResponse;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const READ_TIMEOUT: Duration = Duration::from_millis(1000);
/// First read can exceed steady-state budget while LibreHardwareMonitor initializes in the sidecar.
const STARTUP_READ_TIMEOUT: Duration = Duration::from_millis(2500);
const STARTUP_GRACE: Duration = Duration::from_secs(10);
const QUIT_WAIT: Duration = Duration::from_millis(500);
const DEV_BINARY: &str = "binaries/lhm-reader-x86_64-pc-windows-msvc.exe";
const BUNDLED_BINARY: &str = "lhm-reader.exe";

#[cfg(windows)]
fn apply_sidecar_process_priority(child: &Child) {
    #[cfg(test)]
    {
        crate::process_priority::test_hooks::try_set_child_above_normal_test(child);
    }
    #[cfg(not(test))]
    {
        crate::process_priority::try_set_child_above_normal(child);
    }
}

#[derive(Debug, thiserror::Error)]
pub enum LhmClientError {
    #[error("failed to spawn lhm-reader: {0}")]
    Spawn(#[from] io::Error),
    #[error("lhm-reader binary not found at {0}")]
    BinaryNotFound(PathBuf),
    #[error("read timed out after {0:?}")]
    Timeout(Duration),
    #[error("protocol error: {0}")]
    Protocol(#[from] serde_json::Error),
    #[error("sidecar error: {0}")]
    Sidecar(String),
    #[error("empty response from sidecar")]
    EmptyResponse,
    #[error("sidecar pipe configuration error: {0}")]
    Pipe(String),
    #[error("sidecar still starting")]
    Starting,
}

/// Pure resolution: bundled next to the host exe; dev binary only when `allow_dev_fallback`.
/// Never returns a bare filename, so release builds never fall through to a PATH lookup.
pub(crate) fn resolve_binary_in(
    host_exe_dir: Option<&Path>,
    allow_dev_fallback: bool,
) -> Result<PathBuf, LhmClientError> {
    if let Some(dir) = host_exe_dir {
        let bundled = dir.join(BUNDLED_BINARY);
        if bundled.is_file() {
            return Ok(bundled);
        }
        if !allow_dev_fallback {
            return Err(LhmClientError::BinaryNotFound(bundled));
        }
    }
    if allow_dev_fallback {
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(DEV_BINARY))
    } else {
        Err(LhmClientError::BinaryNotFound(PathBuf::from(
            BUNDLED_BINARY,
        )))
    }
}

/// Resolves the sidecar executable: bundled next to the host exe, else dev binary in debug builds only.
pub fn resolve_binary_path() -> Result<PathBuf, LhmClientError> {
    let exe = std::env::current_exe().ok();
    resolve_binary_in(
        exe.as_deref().and_then(Path::parent),
        cfg!(debug_assertions),
    )
}

#[cfg(test)]
pub(crate) fn lhm_fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/ipc/fixtures/lhm_read.json")
}

pub trait LhmReader: Send {
    fn read(&mut self) -> Result<LhmCpuResponse, LhmClientError>;
}

fn parse_cpu_data(resp: &LhmResponse) -> Result<LhmCpuResponse, LhmClientError> {
    if !resp.ok {
        return Err(LhmClientError::Sidecar(
            resp.error.clone().unwrap_or_else(|| "unknown error".into()),
        ));
    }
    resp.cpu.clone().ok_or(LhmClientError::EmptyResponse)
}

/// Parses the `cpu` object from a full JSON-lines response (fixture uses `clockMHz`).
#[cfg(test)]
pub(crate) fn parse_cpu_from_line(line: &str) -> Result<LhmCpuResponse, LhmClientError> {
    let resp = parse_response(line)?;
    parse_cpu_data(&resp)
}

struct StdoutPump {
    rx: mpsc::Receiver<io::Result<String>>,
}

impl StdoutPump {
    fn spawn(stdout: impl io::Read + Send + 'static) -> Self {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) => {
                        let _ = tx.send(Err(io::Error::new(
                            io::ErrorKind::UnexpectedEof,
                            "stdout closed",
                        )));
                        break;
                    }
                    Ok(_) => {
                        if tx.send(Ok(line)).is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err));
                        break;
                    }
                }
            }
        });
        Self { rx }
    }

    #[cfg(not(feature = "lhm-measure"))]
    fn drain_stale(&self) {
        while self.rx.try_recv().is_ok() {}
    }

    #[cfg(feature = "lhm-measure")]
    fn drain_stale_count(&self) -> u32 {
        let mut drained = 0u32;
        while self.rx.try_recv().is_ok() {
            drained = drained.saturating_add(1);
        }
        drained
    }

    #[cfg(test)]
    fn from_receiver(rx: mpsc::Receiver<io::Result<String>>) -> Self {
        Self { rx }
    }

    #[cfg(not(feature = "lhm-measure"))]
    fn recv_line(
        &self,
        timeout: Duration,
        broken: &mut bool,
        ready: bool,
        spawned_at: Instant,
        drain_stale: bool,
    ) -> Result<String, LhmClientError> {
        if drain_stale {
            self.drain_stale();
        }
        match self.rx.recv_timeout(timeout) {
            Ok(Ok(line)) => Ok(line),
            Ok(Err(err)) => {
                *broken = true;
                Err(LhmClientError::Spawn(err))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if ready || spawned_at.elapsed() >= STARTUP_GRACE {
                    *broken = true;
                    Err(LhmClientError::Timeout(timeout))
                } else {
                    Err(LhmClientError::Starting)
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                *broken = true;
                Err(LhmClientError::EmptyResponse)
            }
        }
    }

    #[cfg(feature = "lhm-measure")]
    fn recv_line(
        &self,
        timeout: Duration,
        broken: &mut bool,
        ready: bool,
        spawned_at: Instant,
        drain_stale: bool,
        drained: &mut u32,
    ) -> Result<String, LhmClientError> {
        if drain_stale {
            *drained = drained.saturating_add(self.drain_stale_count());
        }
        let recv_start = Instant::now();
        let result = match self.rx.recv_timeout(timeout) {
            Ok(Ok(line)) => Ok(line),
            Ok(Err(err)) => {
                *broken = true;
                Err(LhmClientError::Spawn(err))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if ready || spawned_at.elapsed() >= STARTUP_GRACE {
                    *broken = true;
                    Err(LhmClientError::Timeout(timeout))
                } else {
                    Err(LhmClientError::Starting)
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                *broken = true;
                Err(LhmClientError::EmptyResponse)
            }
        };
        let recv_ms = recv_start.elapsed().as_millis();
        log::debug!(
            target: "lhm_measure",
            "lhm_recv_line latency_ms={recv_ms} drained_total={}",
            *drained
        );
        result
    }
}

pub(crate) struct LhmChild {
    child: Child,
    stdin: ChildStdin,
    stdout_pump: StdoutPump,
    broken: bool,
    ready: bool,
    /// After a startup-phase timeout, drop any late reply before the next read.
    discard_stale_after_startup_timeout: bool,
    spawned_at: Instant,
    #[cfg(windows)]
    job_handle: JobHandle,
    #[cfg(not(windows))]
    _job_placeholder: (),
}

#[cfg(windows)]
struct JobHandle(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for JobHandle {}

impl LhmChild {
    pub(crate) fn spawn(binary: &Path) -> Result<Self, LhmClientError> {
        if !binary.is_file() {
            return Err(LhmClientError::BinaryNotFound(binary.to_path_buf()));
        }
        let mut cmd = Command::new(binary);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        Self::spawn_command(cmd)
    }

    pub(crate) fn spawn_command(mut cmd: Command) -> Result<Self, LhmClientError> {
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(LhmClientError::Spawn)?;
        #[cfg(windows)]
        apply_sidecar_process_priority(&child);
        let spawned_at = Instant::now();
        #[cfg(windows)]
        let job_handle = match assign_kill_on_job_close(&child) {
            Ok(handle) => JobHandle(handle),
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(err);
            }
        };
        #[cfg(not(windows))]
        let _job_placeholder = ();

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| LhmClientError::Pipe("stdin not piped".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| LhmClientError::Pipe("stdout not piped".into()))?;
        let stdout_pump = StdoutPump::spawn(stdout);

        Ok(Self {
            child,
            stdin,
            stdout_pump,
            broken: false,
            ready: false,
            discard_stale_after_startup_timeout: false,
            spawned_at,
            #[cfg(windows)]
            job_handle,
            #[cfg(not(windows))]
            _job_placeholder,
        })
    }

    #[cfg(not(feature = "lhm-measure"))]
    fn request_read(&mut self) -> Result<LhmCpuResponse, LhmClientError> {
        if self.broken || self.child.try_wait().ok().flatten().is_some() {
            self.broken = true;
            return Err(LhmClientError::EmptyResponse);
        }
        if self.ready || self.discard_stale_after_startup_timeout {
            self.stdout_pump.drain_stale();
        }
        if self.discard_stale_after_startup_timeout {
            self.discard_stale_after_startup_timeout = false;
        }
        self.stdin
            .write_all(LhmReadCmd::read_line().as_bytes())
            .map_err(LhmClientError::Spawn)?;
        self.stdin.flush().map_err(LhmClientError::Spawn)?;
        let timeout = if self.ready {
            READ_TIMEOUT
        } else {
            STARTUP_READ_TIMEOUT
        };
        let line = match self.stdout_pump.recv_line(
            timeout,
            &mut self.broken,
            self.ready,
            self.spawned_at,
            self.ready,
        ) {
            Ok(line) => line,
            Err(err @ LhmClientError::Starting) => {
                self.discard_stale_after_startup_timeout = true;
                return Err(err);
            }
            Err(err) => return Err(err),
        };
        self.ready = true;
        let resp = parse_response(&line)?;
        parse_cpu_data(&resp)
    }

    #[cfg(feature = "lhm-measure")]
    fn request_read(&mut self) -> Result<LhmCpuResponse, LhmClientError> {
        let poll_start = Instant::now();
        let ready_at_start = self.ready;
        let mut drained: u32 = 0;
        let timeout = if self.ready {
            READ_TIMEOUT
        } else {
            STARTUP_READ_TIMEOUT
        };
        let timeout_budget_ms = timeout.as_millis();

        let result = self.request_read_inner(&mut drained, timeout);

        let latency_ms = poll_start.elapsed().as_millis();
        match &result {
            Ok(_) => Self::log_poll(
                true,
                latency_ms,
                timeout_budget_ms,
                ready_at_start,
                drained,
                "none",
            ),
            Err(err) => Self::log_poll(
                false,
                latency_ms,
                timeout_budget_ms,
                ready_at_start,
                drained,
                Self::poll_err_label(err),
            ),
        }
        result
    }

    #[cfg(feature = "lhm-measure")]
    fn request_read_inner(
        &mut self,
        drained: &mut u32,
        timeout: Duration,
    ) -> Result<LhmCpuResponse, LhmClientError> {
        if self.broken || self.child.try_wait().ok().flatten().is_some() {
            self.broken = true;
            return Err(LhmClientError::EmptyResponse);
        }
        if self.ready || self.discard_stale_after_startup_timeout {
            *drained = drained.saturating_add(self.stdout_pump.drain_stale_count());
        }
        if self.discard_stale_after_startup_timeout {
            self.discard_stale_after_startup_timeout = false;
        }
        self.stdin
            .write_all(LhmReadCmd::read_line().as_bytes())
            .map_err(LhmClientError::Spawn)?;
        self.stdin.flush().map_err(LhmClientError::Spawn)?;
        let line = match self.stdout_pump.recv_line(
            timeout,
            &mut self.broken,
            self.ready,
            self.spawned_at,
            self.ready,
            drained,
        ) {
            Ok(line) => line,
            Err(err @ LhmClientError::Starting) => {
                self.discard_stale_after_startup_timeout = true;
                return Err(err);
            }
            Err(err) => return Err(err),
        };
        self.ready = true;
        let resp = parse_response(&line)?;
        parse_cpu_data(&resp)
    }

    fn send_quit(&mut self) {
        let _ = self.stdin.write_all(LhmReadCmd::quit_line().as_bytes());
        let _ = self.stdin.flush();
        let deadline = Instant::now() + QUIT_WAIT;
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = self.child.kill();
                        let _ = self.child.wait();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(_) => {
                    let _ = self.child.kill();
                    let _ = self.child.wait();
                    return;
                }
            }
        }
    }

    fn kill_and_wait(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        self.broken = true;
    }

    fn needs_respawn(&mut self) -> bool {
        self.broken || self.child.try_wait().ok().flatten().is_some()
    }

    #[cfg(feature = "lhm-measure")]
    fn poll_err_label(err: &LhmClientError) -> &'static str {
        match err {
            LhmClientError::Timeout(_) => "timeout",
            LhmClientError::Starting => "starting",
            LhmClientError::EmptyResponse => "broken",
            LhmClientError::Spawn(_)
            | LhmClientError::BinaryNotFound(_)
            | LhmClientError::Protocol(_)
            | LhmClientError::Sidecar(_)
            | LhmClientError::Pipe(_) => "other",
        }
    }

    #[cfg(feature = "lhm-measure")]
    fn log_poll(
        ok: bool,
        latency_ms: u128,
        timeout_budget_ms: u128,
        ready: bool,
        drained: u32,
        err: &str,
    ) {
        lhm_measure::write(&format!(
            "lhm_poll ok={ok} latency_ms={latency_ms} timeout_budget_ms={timeout_budget_ms} ready={ready} drained={drained} err={err}"
        ));
    }
}

impl Drop for LhmChild {
    fn drop(&mut self) {
        self.send_quit();
        #[cfg(windows)]
        {
            if !self.job_handle.0.is_null() {
                unsafe {
                    windows_sys::Win32::Foundation::CloseHandle(self.job_handle.0);
                }
            }
        }
    }
}

#[cfg(windows)]
fn assign_kill_on_job_close(
    child: &Child,
) -> Result<windows_sys::Win32::Foundation::HANDLE, LhmClientError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let job: HANDLE = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(LhmClientError::Spawn(io::Error::last_os_error()));
        }

        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            let err = io::Error::last_os_error();
            CloseHandle(job);
            return Err(LhmClientError::Spawn(err));
        }

        let process: HANDLE = child.as_raw_handle() as HANDLE;
        if AssignProcessToJobObject(job, process) == 0 {
            let err = io::Error::last_os_error();
            CloseHandle(job);
            return Err(LhmClientError::Spawn(err));
        }
        Ok(job)
    }
}

pub struct LhmClient {
    binary: PathBuf,
    child: Option<LhmChild>,
}

impl LhmClient {
    pub fn try_spawn() -> Option<Self> {
        let path = match resolve_binary_path() {
            Ok(path) => path,
            Err(LhmClientError::BinaryNotFound(path)) => {
                log::info!("lhm-reader not found at {}", path.display());
                return None;
            }
            Err(err) => {
                log::warn!("failed to resolve lhm-reader path: {err}");
                return None;
            }
        };
        if !path.is_file() {
            log::info!("lhm-reader not found at {}", path.display());
            return None;
        }
        match LhmChild::spawn(&path) {
            Ok(child) => Some(Self {
                binary: path,
                child: Some(child),
            }),
            Err(err) => {
                log::warn!("failed to spawn lhm-reader: {err}");
                None
            }
        }
    }

    fn respawn_if_needed(&mut self) {
        let needs = self
            .child
            .as_mut()
            .map(|c| c.needs_respawn())
            .unwrap_or(true);
        if !needs {
            return;
        }
        if let Some(mut old) = self.child.take() {
            old.kill_and_wait();
        }
        if self.binary.is_file() {
            match LhmChild::spawn(&self.binary) {
                Ok(child) => self.child = Some(child),
                Err(err) => {
                    log::warn!("lhm-reader respawn failed: {err}");
                    self.child = None;
                }
            }
        } else {
            self.child = None;
        }
    }
}

impl LhmReader for LhmClient {
    fn read(&mut self) -> Result<LhmCpuResponse, LhmClientError> {
        self.respawn_if_needed();
        let Some(child) = self.child.as_mut() else {
            return Err(LhmClientError::BinaryNotFound(self.binary.clone()));
        };
        child.request_read()
    }
}

impl Drop for LhmClient {
    fn drop(&mut self) {
        let _ = self.child.take();
    }
}

#[cfg(test)]
pub struct MockLhmClient {
    data: Option<LhmCpuResponse>,
}

#[cfg(test)]
impl MockLhmClient {
    pub fn with_data(data: LhmCpuResponse) -> Self {
        Self { data: Some(data) }
    }

    pub fn from_fixture() -> Self {
        let raw = std::fs::read_to_string(lhm_fixture_path()).expect("fixture");
        Self {
            data: Some(parse_cpu_from_line(&raw).expect("parse fixture")),
        }
    }
}

#[cfg(test)]
impl Default for MockLhmClient {
    fn default() -> Self {
        Self::from_fixture()
    }
}

#[cfg(test)]
impl LhmReader for MockLhmClient {
    fn read(&mut self) -> Result<LhmCpuResponse, LhmClientError> {
        self.data.clone().ok_or(LhmClientError::EmptyResponse)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn fixture_path_resolves_and_parses() {
        let path = lhm_fixture_path();
        assert!(path.is_file(), "expected fixture at {}", path.display());
        let raw = fs::read_to_string(&path).expect("read fixture");
        let resp = parse_response(&raw).expect("parse fixture");
        assert!(resp.ok);
        let cpu = parse_cpu_from_line(&raw).expect("cpu block");
        assert_eq!(cpu.name, "Intel Core i7-3770K");
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pc_temp_lhm_{tag}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        dir
    }

    #[test]
    fn release_missing_bundle_is_binary_not_found_never_bare_name() {
        let dir = temp_dir("missing");
        match resolve_binary_in(Some(&dir), false) {
            Err(LhmClientError::BinaryNotFound(p)) => assert_eq!(p, dir.join(BUNDLED_BINARY)),
            other => panic!("expected BinaryNotFound, got {other:?}"),
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn release_without_exe_dir_is_binary_not_found() {
        assert!(matches!(
            resolve_binary_in(None, false),
            Err(LhmClientError::BinaryNotFound(_))
        ));
    }

    #[test]
    fn bundled_sidecar_wins_in_both_modes() {
        let dir = temp_dir("bundled");
        fs::write(dir.join(BUNDLED_BINARY), b"").expect("touch");
        for dev in [false, true] {
            assert_eq!(
                resolve_binary_in(Some(&dir), dev).expect("ok"),
                dir.join(BUNDLED_BINARY)
            );
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn debug_missing_bundle_falls_back_to_dev_binary() {
        let dir = temp_dir("dev");
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        assert_eq!(
            resolve_binary_in(Some(&dir), true).expect("ok"),
            manifest.join(DEV_BINARY)
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mock_lhm_returns_fixture_values() {
        let mut client = MockLhmClient::from_fixture();
        let cpu = client.read().expect("mock read");
        assert_eq!(cpu.name, "Intel Core i7-3770K");
        assert_eq!(cpu.package_temp_c, Some(62.0));
        assert_eq!(cpu.package_power_w, Some(37.260616302490234));
        assert_eq!(cpu.cores.len(), 4);
        assert_eq!(cpu.cores[0].clock_mhz, Some(3710.9052734375));
    }

    #[test]
    fn pawnio_unavailable_response_is_sidecar_error_not_cpu() {
        let raw = r#"{"ok":false,"error":"PawnIO driver unavailable"}"#;
        let resp = parse_response(raw).expect("parse");
        match parse_cpu_data(&resp) {
            Err(LhmClientError::Sidecar(msg)) => {
                assert_eq!(msg, "PawnIO driver unavailable");
            }
            other => panic!("expected Sidecar error, got {other:?}"),
        }
    }

    #[test]
    fn quit_line_matches_protocol() {
        assert_eq!(LhmReadCmd::quit_line(), "{\"cmd\":\"quit\"}\n");
        assert_eq!(LhmReadCmd::read_line(), "{\"cmd\":\"read\"}\n");
    }

    #[test]
    fn recv_keeps_queued_line_while_not_ready() {
        let (tx, rx) = mpsc::channel();
        let pump = StdoutPump::from_receiver(rx);
        tx.send(Ok("first-line\n".into())).expect("send");
        let mut broken = false;
        let line = pump
            .recv_line(
                READ_TIMEOUT,
                &mut broken,
                false,
                Instant::now() - STARTUP_GRACE,
                false,
            )
            .expect("first line");
        assert_eq!(line, "first-line\n");
        assert!(!broken);
    }

    #[test]
    fn recv_drains_stale_lines_when_ready() {
        let (tx, rx) = mpsc::channel();
        let pump = StdoutPump::from_receiver(rx);
        tx.send(Ok("stale-from-prior-request\n".into()))
            .expect("send stale");
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            let _ = tx.send(Ok("current-request\n".into()));
        });
        let mut broken = false;
        let line = pump
            .recv_line(READ_TIMEOUT, &mut broken, true, Instant::now(), true)
            .expect("current line");
        assert_eq!(line, "current-request\n");
        assert!(!broken);
    }

    #[test]
    fn recv_drains_late_reply_after_prior_startup_timeout() {
        let (tx, rx) = mpsc::channel();
        let pump = StdoutPump::from_receiver(rx);
        let spawned = Instant::now();
        let mut broken = false;

        let first = pump.recv_line(
            Duration::from_millis(30),
            &mut broken,
            false,
            spawned,
            false,
        );
        assert!(matches!(first, Err(LhmClientError::Starting)));
        assert!(!broken);

        tx.send(Ok("late-from-first-request\n".into()))
            .expect("late reply");

        let tx2 = tx;
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            let _ = tx2.send(Ok("current-request\n".into()));
        });

        let line = pump
            .recv_line(
                Duration::from_millis(200),
                &mut broken,
                false,
                spawned,
                true,
            )
            .expect("second line");
        assert_eq!(line, "current-request\n");
        assert!(!broken);
    }

    #[cfg(windows)]
    mod fake_child {
        use super::*;
        use std::fs;
        use std::sync::Mutex;

        static PS_TEST_LOCK: Mutex<()> = Mutex::new(());

        fn ps_test_lock() -> std::sync::MutexGuard<'static, ()> {
            PS_TEST_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
        }

        fn is_ci() -> bool {
            std::env::var("GITHUB_ACTIONS").is_ok() || std::env::var("CI").is_ok()
        }

        fn fake_child_startup_delay() -> Duration {
            if is_ci() {
                Duration::from_millis(2500)
            } else {
                Duration::from_millis(300)
            }
        }

        fn spawn_fake_child_ready() -> LhmChild {
            let mut last_err: Option<LhmClientError> = None;
            let attempts = if is_ci() { 5 } else { 2 };
            for _ in 0..attempts {
                let mut child = LhmChild::spawn_command(fake_sidecar_command()).expect("spawn");
                std::thread::sleep(fake_child_startup_delay());
                match child.request_read() {
                    Ok(_) => return child,
                    Err(err @ LhmClientError::Timeout(_))
                    | Err(err @ LhmClientError::EmptyResponse)
                    | Err(err @ LhmClientError::Starting) => {
                        last_err = Some(err);
                        drop(child);
                        std::thread::sleep(Duration::from_millis(200));
                    }
                    Err(err) => panic!("{err}"),
                }
            }
            panic!("fake child never became ready: {:?}", last_err);
        }

        fn powershell_exe() -> PathBuf {
            std::env::var_os("SystemRoot")
                .map(|root| {
                    PathBuf::from(root)
                        .join("System32")
                        .join("WindowsPowerShell")
                        .join("v1.0")
                        .join("powershell.exe")
                })
                .filter(|p| p.is_file())
                .unwrap_or_else(|| PathBuf::from("powershell.exe"))
        }

        fn fake_sidecar_command() -> Command {
            use std::sync::atomic::{AtomicU32, Ordering};
            static SEQ: AtomicU32 = AtomicU32::new(0);
            let fixture_json = fs::read_to_string(lhm_fixture_path()).expect("fixture");
            let json_escaped = fixture_json.trim().replace('\'', "''");
            let script_path = std::env::temp_dir().join(format!(
                "pc_temp_lhm_fake_{}_{}.ps1",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            let script = format!(
                "$json = '{json_escaped}'\n\
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput())\n\
$writer = [Console]::Out\n\
while ($null -ne ($line = $reader.ReadLine())) {{\n\
  if ($line -match 'quit') {{ break }}\n\
  if ($line -match 'read') {{ $writer.WriteLine($json); $writer.Flush() }}\n\
}}\n"
            );
            fs::write(&script_path, script).expect("write fake sidecar script");
            let mut cmd = Command::new(powershell_exe());
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                script_path.to_str().expect("script path utf-8"),
            ]);
            cmd
        }

        fn slow_sidecar_file_command(delay_ms: u64) -> Command {
            use std::sync::atomic::{AtomicU32, Ordering};
            static SEQ: AtomicU32 = AtomicU32::new(0);
            let fixture_json = fs::read_to_string(lhm_fixture_path()).expect("fixture");
            let json_escaped = fixture_json.trim().replace('\'', "''");
            let script_path = std::env::temp_dir().join(format!(
                "pc_temp_lhm_slow_{}_{}.ps1",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            let script = format!(
                "$json = '{json_escaped}'\n\
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput())\n\
$writer = [Console]::Out\n\
while ($null -ne ($line = $reader.ReadLine())) {{\n\
  if ($line -match 'quit') {{ break }}\n\
  if ($line -match 'read') {{ Start-Sleep -Milliseconds {delay_ms}; $writer.WriteLine($json); $writer.Flush() }}\n\
}}\n"
            );
            fs::write(&script_path, script).expect("write slow sidecar script");
            let mut cmd = Command::new(powershell_exe());
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                script_path.to_str().expect("script path utf-8"),
            ]);
            cmd
        }

        /// First `read` sleeps past `STARTUP_READ_TIMEOUT` and returns a distinct stale JSON line.
        fn stale_late_first_read_sidecar_command(first_delay_ms: u64) -> Command {
            use std::sync::atomic::{AtomicU32, Ordering};
            static SEQ: AtomicU32 = AtomicU32::new(0);
            let fixture_json = fs::read_to_string(lhm_fixture_path()).expect("fixture");
            let json_escaped = fixture_json.trim().replace('\'', "''");
            let stale = "{\"ok\":false,\"error\":\"stale-late-reply\"}";
            let script_path = std::env::temp_dir().join(format!(
                "pc_temp_lhm_stale_late_{}_{}.ps1",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            let script = format!(
                "$json = '{json_escaped}'\n\
$stale = '{stale}'\n\
$count = 0\n\
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput())\n\
$writer = [Console]::Out\n\
while ($null -ne ($line = $reader.ReadLine())) {{\n\
  if ($line -match 'quit') {{ break }}\n\
  if ($line -match 'read') {{\n\
    $count++\n\
    if ($count -eq 1) {{\n\
      Start-Sleep -Milliseconds {first_delay_ms}\n\
      $writer.WriteLine($stale)\n\
    }} else {{\n\
      $writer.WriteLine($json)\n\
    }}\n\
    $writer.Flush()\n\
  }}\n\
}}\n"
            );
            fs::write(&script_path, script).expect("write stale-late sidecar script");
            let mut cmd = Command::new(powershell_exe());
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                script_path.to_str().expect("script path utf-8"),
            ]);
            cmd
        }

        #[test]
        fn steady_state_read_650ms_succeeds_within_1000ms_budget() {
            let _lock = ps_test_lock();
            let mut child = LhmChild::spawn_command(slow_sidecar_file_command(650)).expect("spawn");
            std::thread::sleep(fake_child_startup_delay());
            child.request_read().expect("startup read sets ready");
            assert!(child.ready);
            let cpu = child
                .request_read()
                .expect("650ms steady read must succeed under 1000ms budget");
            assert_eq!(cpu.name, "Intel Core i7-3770K");
            child.send_quit();
        }

        #[test]
        fn steady_state_read_900ms_succeeds_within_1000ms_budget() {
            let _lock = ps_test_lock();
            let mut child = LhmChild::spawn_command(slow_sidecar_file_command(900)).expect("spawn");
            std::thread::sleep(fake_child_startup_delay());
            child.request_read().expect("startup read sets ready");
            assert!(child.ready);
            let cpu = child
                .request_read()
                .expect("900ms steady read must succeed under 1000ms budget");
            assert_eq!(cpu.name, "Intel Core i7-3770K");
            child.send_quit();
        }

        #[cfg(windows)]
        #[test]
        fn sidecar_spawn_sets_above_normal_priority() {
            use crate::process_priority::test_hooks::{install, RecordingSetter};
            use std::sync::Arc;

            let _lock = ps_test_lock();
            let recorder = Arc::new(RecordingSetter::new());
            let _hook = install(Arc::clone(&recorder));
            let child = LhmChild::spawn_command(fake_sidecar_command()).expect("spawn");
            assert_eq!(
                recorder.call_count(),
                1,
                "spawn must request ABOVE_NORMAL once"
            );
            drop(child);
        }

        #[cfg(windows)]
        #[test]
        fn sidecar_respawn_sets_above_normal_priority() {
            use crate::process_priority::test_hooks::{install, RecordingSetter};
            use std::sync::Arc;

            let _lock = ps_test_lock();
            let recorder = Arc::new(RecordingSetter::new());
            let _hook = install(Arc::clone(&recorder));
            let mut child = LhmChild::spawn_command(fake_sidecar_command()).expect("spawn");
            assert_eq!(recorder.call_count(), 1);
            child.kill_and_wait();
            assert!(child.needs_respawn());
            let replacement = LhmChild::spawn_command(fake_sidecar_command()).expect("respawn");
            assert_eq!(
                recorder.call_count(),
                2,
                "respawn must request ABOVE_NORMAL again"
            );
            drop(replacement);
        }

        #[cfg(windows)]
        #[test]
        fn sidecar_spawn_survives_priority_set_failure() {
            use crate::process_priority::test_hooks::{install, RecordingSetter};
            use std::sync::Arc;

            let _lock = ps_test_lock();
            let mut recorder = RecordingSetter::new();
            recorder.fail = true;
            let recorder = Arc::new(recorder);
            let _hook = install(Arc::clone(&recorder));
            let child = LhmChild::spawn_command(fake_sidecar_command())
                .expect("spawn despite priority failure");
            assert_eq!(recorder.call_count(), 1);
            drop(child);
        }

        #[test]
        fn first_read_760ms_succeeds_and_sets_ready() {
            let _lock = ps_test_lock();
            let mut child = LhmChild::spawn_command(slow_sidecar_file_command(760)).expect("spawn");
            std::thread::sleep(fake_child_startup_delay());
            let cpu = child.request_read().expect("760ms first read");
            assert_eq!(cpu.name, "Intel Core i7-3770K");
            assert!(child.ready, "successful read must mark sidecar ready");
            assert!(!child.broken);
            child.send_quit();
        }

        #[test]
        fn slow_startup_within_grace_succeeds_without_broken() {
            let _lock = ps_test_lock();
            let mut child =
                LhmChild::spawn_command(slow_sidecar_file_command(1000)).expect("spawn");
            std::thread::sleep(fake_child_startup_delay());
            let cpu = child
                .request_read()
                .expect("slow first read within startup timeout");
            assert_eq!(cpu.name, "Intel Core i7-3770K");
            assert!(
                !child.broken,
                "slow startup must not mark broken before grace expires"
            );
            assert!(child.ready);
            child.send_quit();
        }

        #[test]
        fn second_request_while_not_ready_discards_late_startup_reply() {
            let _lock = ps_test_lock();
            let mut child = LhmChild::spawn_command(stale_late_first_read_sidecar_command(3200))
                .expect("spawn");
            assert!(!child.ready);
            assert!(matches!(
                child.request_read(),
                Err(LhmClientError::Starting)
            ));
            assert!(!child.ready);
            std::thread::sleep(Duration::from_millis(1500));
            let cpu = child
                .request_read()
                .expect("second read must ignore stale late line");
            assert_eq!(cpu.name, "Intel Core i7-3770K");
            assert!(child.ready);
            assert!(!child.broken);
            child.send_quit();
        }

        #[test]
        fn fake_child_fixture_round_trip_quit_and_respawn() {
            let _lock = ps_test_lock();
            let mut child = spawn_fake_child_ready();
            let cpu = child.request_read().expect("read");
            assert_eq!(cpu.name, "Intel Core i7-3770K");
            child.send_quit();
            assert!(child.needs_respawn());
            drop(child);
            std::thread::sleep(Duration::from_millis(100));
            let mut replacement = spawn_fake_child_ready();
            let cpu2 = replacement.request_read().expect("read after respawn");
            assert_eq!(cpu2.package_temp_c, Some(62.0));
            replacement.send_quit();
        }

        #[test]
        fn timeout_marks_broken_then_respawns_without_panic() {
            let _lock = ps_test_lock();
            let script = "while ($null -ne ([Console]::In.ReadLine())) { Start-Sleep -Seconds 30 }";
            let mut cmd = Command::new(powershell_exe());
            cmd.args(["-NoProfile", "-NonInteractive", "-Command", script]);

            let mut client = LhmClient {
                binary: powershell_exe(),
                child: Some(LhmChild::spawn_command(cmd).expect("spawn")),
            };
            let mut err = None;
            for _ in 0..30 {
                match client.read() {
                    Err(e @ LhmClientError::Timeout(_)) => {
                        err = Some(e);
                        break;
                    }
                    Err(LhmClientError::Starting) => {}
                    other => panic!("unexpected {:?}", other),
                }
            }
            assert!(matches!(err, Some(LhmClientError::Timeout(_))));
            let _ = client.read();
        }

        #[test]
        fn kill_on_job_close_terminates_child() {
            let _lock = ps_test_lock();
            let script = "Start-Sleep -Seconds 600";
            let mut cmd = Command::new("powershell");
            cmd.args(["-NoProfile", "-NonInteractive", "-Command", script]);
            let child = LhmChild::spawn_command(cmd).expect("spawn");
            let pid = child.child.id();
            drop(child);
            std::thread::sleep(Duration::from_millis(200));
            let mut open = true;
            for _ in 0..20 {
                if is_process_gone(pid) {
                    open = false;
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            assert!(!open, "expected child pid {pid} to exit when job closed");
        }

        #[cfg(windows)]
        fn is_process_gone(pid: u32) -> bool {
            use std::process::Command;
            let filter = format!("ProcessId = {pid}");
            let output = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    &format!("if (Get-CimInstance Win32_Process -Filter '{filter}') {{ exit 1 }} else {{ exit 0 }}"),
                ])
                .output()
                .expect("query process");
            output.status.success()
        }
    }
}
