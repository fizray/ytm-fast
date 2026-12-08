import { app, type BrowserWindow } from 'electron';

const INITIAL_PURGE_DELAY_MS = 15_000;
const POST_CDP_TRIM_DELAY_MS = 1_500;
const CDP_COOLDOWN_MS = 5 * 60_000;
const PERIODIC_RETRIM_INTERVAL_MS = 3 * 60_000;

const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TRIM_ACCESS = PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION;

interface Win32TrimApi {
  openProcess: (
    desiredAccess: number,
    inheritHandle: number,
    pid: number,
  ) => unknown;
  closeHandle: (handle: unknown) => number;
  emptyWorkingSet: (handle: unknown) => number;
}

let cachedWin32Api: Win32TrimApi | null | undefined;

async function getWin32TrimApi(): Promise<Win32TrimApi | null> {
  if (process.platform !== 'win32') return null;
  if (cachedWin32Api !== undefined) return cachedWin32Api;

  try {
    const { default: koffi } = await import('koffi');
    const kernel32 = koffi.load('kernel32.dll');
    cachedWin32Api = {
      openProcess: kernel32.func(
        'void* __stdcall OpenProcess(uint32, int, uint32)',
      ) as Win32TrimApi['openProcess'],
      closeHandle: kernel32.func(
        'int __stdcall CloseHandle(void*)',
      ) as Win32TrimApi['closeHandle'],
      emptyWorkingSet: kernel32.func(
        'int __stdcall K32EmptyWorkingSet(void*)',
      ) as Win32TrimApi['emptyWorkingSet'],
    };
  } catch {
    cachedWin32Api = null;
  }

  return cachedWin32Api;
}

function isWindowBackgrounded(win: BrowserWindow): boolean {
  return !win.isDestroyed() && (!win.isVisible() || win.isMinimized());
}

function shouldTrimProcess(metric: Electron.ProcessMetric): boolean {
  const serviceName = metric.serviceName?.toLowerCase() ?? '';
  const name = metric.name?.toLowerCase() ?? '';
  if (serviceName.includes('audio') || name.includes('audio')) {
    return false;
  }
  return true;
}

async function runCdpMemoryPurge(win: BrowserWindow): Promise<void> {
  if (!isWindowBackgrounded(win)) return;
  const wc = win.webContents;
  if (wc.isDestroyed() || wc.isDevToolsOpened() || wc.debugger.isAttached()) {
    return;
  }

  try {
    wc.debugger.attach('1.3');
  } catch {
    return;
  }

  try {
    try {
      await wc.debugger.sendCommand('Memory.simulatePressureNotification', {
        level: 'critical',
      });
      await wc.debugger.sendCommand('Memory.forciblyPurgeJavaScriptMemory');
    } finally {
      if (!wc.isDestroyed() && wc.debugger.isAttached()) {
        await wc.debugger
          .sendCommand('Memory.simulatePressureNotification', {
            level: 'none',
          })
          .catch(() => {});
      }
    }
  } catch {
    // Ignore transient CDP errors during page navigation or shutdown
  } finally {
    if (!wc.isDestroyed() && wc.debugger.isAttached()) {
      try {
        wc.debugger.detach();
      } catch {}
    }
  }
}

async function trimProcessWorkingSets(): Promise<number> {
  const api = await getWin32TrimApi();
  if (!api) return 0;

  const pids = new Set<number>();
  for (const metric of app.getAppMetrics()) {
    if (metric.pid > 0 && shouldTrimProcess(metric)) {
      pids.add(metric.pid);
    }
  }

  let trimmedCount = 0;
  for (const pid of pids) {
    const handle = api.openProcess(TRIM_ACCESS, 0, pid);
    if (!handle) continue;
    try {
      if (api.emptyWorkingSet(handle) !== 0) {
        trimmedCount++;
      }
    } finally {
      api.closeHandle(handle);
    }
  }

  return trimmedCount;
}

export function setupMemoryOptimizer(win: BrowserWindow): void {
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let postCdpTimer: ReturnType<typeof setTimeout> | null = null;
  let postCdpResolve: (() => void) | null = null;
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let isRunning = false;
  let generation = 0;
  let lastCdpPurgeAt = 0;

  const cancelPending = () => {
    generation++;
    lastCdpPurgeAt = 0;
    if (initialTimer !== null) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (postCdpTimer !== null) {
      clearTimeout(postCdpTimer);
      postCdpTimer = null;
    }
    if (postCdpResolve !== null) {
      const resolve = postCdpResolve;
      postCdpResolve = null;
      resolve();
    }
    if (periodicTimer !== null) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }
  };

  const runOptimizationPass = async (expectedGen: number): Promise<void> => {
    if (isRunning || expectedGen !== generation || !isWindowBackgrounded(win)) {
      return;
    }

    isRunning = true;
    try {
      const now = Date.now();
      if (now - lastCdpPurgeAt >= CDP_COOLDOWN_MS) {
        lastCdpPurgeAt = now;
        await runCdpMemoryPurge(win);

        if (expectedGen !== generation || !isWindowBackgrounded(win)) {
          return;
        }

        await new Promise<void>((resolve) => {
          postCdpResolve = resolve;
          postCdpTimer = setTimeout(() => {
            postCdpTimer = null;
            postCdpResolve = null;
            resolve();
          }, POST_CDP_TRIM_DELAY_MS);
        });

        if (expectedGen !== generation || !isWindowBackgrounded(win)) {
          return;
        }
      }

      await trimProcessWorkingSets();
    } finally {
      isRunning = false;
    }
  };

  const scheduleBackgroundOptimization = (forceReschedule = false) => {
    if (!isWindowBackgrounded(win)) return;
    if (initialTimer !== null) return;
    if (!forceReschedule && periodicTimer !== null) return;

    if (periodicTimer !== null) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }

    const expectedGen = generation;
    initialTimer = setTimeout(() => {
      initialTimer = null;
      runOptimizationPass(expectedGen)
        .then(() => {
          if (expectedGen !== generation || !isWindowBackgrounded(win)) {
            return;
          }
          periodicTimer = setInterval(() => {
            runOptimizationPass(expectedGen).catch(() => {});
          }, PERIODIC_RETRIM_INTERVAL_MS);
        })
        .catch(() => {});
    }, INITIAL_PURGE_DELAY_MS);
  };

  win.on('minimize', () => scheduleBackgroundOptimization(false));
  win.on('hide', () => scheduleBackgroundOptimization(true));
  win.on('restore', cancelPending);
  win.on('show', cancelPending);
  win.on('focus', cancelPending);
  win.on('closed', cancelPending);
}
