const WS_URL = "ws://127.0.0.1:47891";
let ws = null;
let syncTimer = null;
const previewCache = new Map(); // tabId -> dataUrl

function detectBrowserName() {
  const ua = navigator.userAgent || "";
  if (ua.includes("coc_coc_browser")) return "Cốc Cốc";
  if (ua.includes("Edg/")) return "Edge";
  if (ua.includes("Brave")) return "Brave";
  if (ua.includes("OPR/")) return "Opera";
  return "Chrome";
}

function colorForUrl(url) {
  const u = (url || "").toLowerCase();
  if (u.includes("youtube.com")) return "#ef4444";
  if (u.includes("github.com")) return "#64748b";
  if (u.includes("google.com") || u.includes("maps.google")) return "#22c55e";
  if (u.includes("facebook.com") || u.includes("zalo")) return "#3b82f6";
  if (u.includes("spotify.com")) return "#10b981";
  if (u.includes("laravel.com")) return "#fb7185";
  if (u.includes("localhost") || u.includes("127.0.0.1")) return "#f59e0b";
  return "#6366f1";
}

function sendJson(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {
      // ignore
    }
  }
}

async function captureActivePreview(windowId, tabId) {
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
      format: "jpeg",
      quality: 42,
    });
    if (dataUrl) {
      previewCache.set(tabId, dataUrl);
      // Keep cache bounded to 40 tabs
      if (previewCache.size > 40) {
        const firstKey = previewCache.keys().next().value;
        previewCache.delete(firstKey);
      }
      sendJson({ type: "preview", tabId, dataUrl });
    }
  } catch {
    // chrome:// or restricted pages cannot be captured — ignore gracefully
  }
}

async function pushAllTabs() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    // Query ALL windows of this browser (e.g. YouTube window + Work window)
    const tabs = await chrome.tabs.query({});
    const browserName = detectBrowserName();
    const mapped = tabs.map((t) => ({
      id: t.id,
      windowId: t.windowId,
      title: t.title || "Tab mới",
      url: (t.url || "").replace(/^https?:\/\//, ""),
      favIconUrl: t.favIconUrl || null,
      active: Boolean(t.active),
      browser: browserName,
      color: colorForUrl(t.url),
      previewDataUrl: previewCache.get(t.id) || null,
    }));
    sendJson({
      type: "tabs",
      browser: browserName,
      tabs: mapped,
    });
  } catch {
    // ignore
  }
}

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    void pushAllTabs();
  }, 120);
}

async function handleCommand(msg) {
  if (!msg || !msg.cmd) return;
  try {
    if (msg.cmd === "sync") {
      await pushAllTabs();
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (activeTab && activeTab.id && activeTab.windowId) {
        await captureActivePreview(activeTab.windowId, activeTab.id);
      }
    } else if (msg.cmd === "capture" && typeof msg.tabId === "number" && typeof msg.windowId === "number") {
      await captureActivePreview(msg.windowId, msg.tabId);
    } else if (msg.cmd === "activate" && typeof msg.tabId === "number") {
      await chrome.tabs.update(msg.tabId, { active: true });
      if (typeof msg.windowId === "number") {
        await chrome.windows.update(msg.windowId, { focused: true });
      }
    } else if (msg.cmd === "close" && typeof msg.tabId === "number") {
      await chrome.tabs.remove(msg.tabId);
      previewCache.delete(msg.tabId);
    } else if (msg.cmd === "move" && typeof msg.tabId === "number" && typeof msg.index === "number") {
      await chrome.tabs.move(msg.tabId, { index: msg.index });
    }
  } catch {
    // ignore closed tab errors
  }
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    ws = new WebSocket(WS_URL);
    ws.onopen = async () => {
      await pushAllTabs();
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (activeTab && activeTab.id && activeTab.windowId) {
          await captureActivePreview(activeTab.windowId, activeTab.id);
        }
      } catch {
        // ignore
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        void handleCommand(msg);
      } catch {
        // ignore
      }
    };
    ws.onclose = () => {
      ws = null;
      setTimeout(connect, 3000);
    };
    ws.onerror = () => {
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  } catch {
    setTimeout(connect, 3000);
  }
}

// Keep MV3 service worker alive & connected
chrome.alarms.create("antisky-keepalive", { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "antisky-keepalive") {
    connect();
  }
});

chrome.tabs.onCreated.addListener(scheduleSync);
chrome.tabs.onRemoved.addListener((tabId) => {
  previewCache.delete(tabId);
  scheduleSync();
});
chrome.tabs.onMoved.addListener(scheduleSync);
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.active && tab.windowId) {
    void captureActivePreview(tab.windowId, tabId);
  }
  if (changeInfo.title || changeInfo.url || changeInfo.favIconUrl || changeInfo.status === "complete") {
    scheduleSync();
  }
});
chrome.tabs.onActivated.addListener((activeInfo) => {
  scheduleSync();
  setTimeout(() => {
    void captureActivePreview(activeInfo.windowId, activeInfo.tabId);
  }, 180);
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    scheduleSync();
  }
});

connect();
