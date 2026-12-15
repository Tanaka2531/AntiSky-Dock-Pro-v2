use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::sync::atomic::{AtomicI8, Ordering};
use sysinfo::System;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStats {
    pub cpu: u32,
    pub ram: u32,
    pub gpu: Option<u32>,
    pub temp: Option<u32>,
}

// -1 = unchecked, 0 = unavailable, 1 = available
static NVIDIA_SMI_STATE: AtomicI8 = AtomicI8::new(-1);

fn query_nvidia_gpu() -> (Option<u32>, Option<u32>) {
    if NVIDIA_SMI_STATE.load(Ordering::Relaxed) == 0 {
        return (None, None);
    }
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("nvidia-smi")
        .args([
            "--query-gpu=utilization.gpu,temperature.gpu",
            "--format=csv,noheader,nounits",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let Ok(output) = out else {
        NVIDIA_SMI_STATE.store(0, Ordering::Relaxed);
        return (None, None);
    };
    if !output.status.success() {
        NVIDIA_SMI_STATE.store(0, Ordering::Relaxed);
        return (None, None);
    }
    NVIDIA_SMI_STATE.store(1, Ordering::Relaxed);

    let line = String::from_utf8_lossy(&output.stdout);
    let first = line.lines().next().unwrap_or("");
    let mut parts = first.split(',').map(|s| s.trim().parse::<u32>().ok());
    let gpu = parts.next().flatten();
    let temp = parts.next().flatten();
    (gpu, temp)
}

pub struct SysMonitor {
    sys: System,
}

impl SysMonitor {
    pub fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        Self { sys }
    }

    pub fn sample(&mut self) -> SystemStats {
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();

        let cpu = self.sys.global_cpu_usage().round().clamp(0.0, 100.0) as u32;
        let total_mem = self.sys.total_memory().max(1);
        let used_mem = self.sys.used_memory();
        let ram = ((used_mem as f64 / total_mem as f64) * 100.0)
            .round()
            .clamp(0.0, 100.0) as u32;
        let (gpu, temp) = query_nvidia_gpu();

        SystemStats { cpu, ram, gpu, temp }
    }
}
