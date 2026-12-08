"use strict";

const root = document.querySelector("[data-victim-token]");
if (root) {
  const token = root.dataset.victimToken;
  const path = window.location.pathname;
  const requestPath = `${path}${window.location.search}`;
  const isMailList = path === "/mail" || /\/mail\/?$/.test(path);
  const isMessageList = path === "/messages" || /\/messages\/?$/.test(path);
  const listConfig = isMailList
    ? { selectors: ["#victim-message-list"], count: "#victim-unread-count" }
    : isMessageList
      ? { selectors: [".quickchat-thread-list", ".conversation-list"], count: null }
      : null;
  let lastFingerprint = "";
  let lastListSignature = "";
  let lastStatus = "";
  let pollInFlight = false;
  let failureCount = 0;
  let nextPollAt = 0;

  function notify(message) {
    const toast = document.createElement("div");
    toast.textContent = message;
    toast.className = "victim-toast";
    toast.setAttribute("role", "status");
    document.body.appendChild(toast);
    window.setTimeout(() => toast.remove(), 2600);
  }

  function listTarget() {
    if (!listConfig) return null;
    for (const selector of listConfig.selectors) {
      const target = document.querySelector(selector);
      if (target) return target;
    }
    return null;
  }

  async function refreshList() {
    const target = listTarget();
    if (!target) return;
    const selector = listConfig.selectors.find((item) => document.querySelector(item));
    const response = await fetch(requestPath, {
      cache: "no-store",
      headers: { Accept: "text/html" },
    });
    if (!response.ok) return;
    const parsed = new DOMParser().parseFromString(
      await response.text(),
      "text/html",
    );
    const incoming = parsed.querySelector(selector);
    if (!incoming) return;

    const count = listConfig.count ? parsed.querySelector(listConfig.count) : null;
    const signature = [
      incoming.children.length,
      incoming.textContent,
      count ? count.textContent : "",
    ].join("|");
    if (signature === lastListSignature) return;
    lastListSignature = signature;

    target.replaceChildren(...Array.from(incoming.children));
    if (count) {
      const currentCount = document.querySelector(listConfig.count);
      if (currentCount) currentCount.textContent = count.textContent;
    }
  }

  function delayFor(status) {
    if (status === "ARMED") return 600;
    if (status === "DELIVERED" || status === "ENGAGED") return 1500;
    if (["COMPLETED", "ABANDONED", "EXPIRED", "BLOCKED"].includes(status)) {
      return 5000;
    }
    return 2500;
  }

  function backoff() {
    failureCount += 1;
    nextPollAt = Date.now() + Math.min(30000, 600 * 2 ** failureCount);
  }

  async function poll() {
    if (pollInFlight || document.hidden) return;
    if (Date.now() < nextPollAt) return;
    pollInFlight = true;
    try {
      const response = await fetch(
        `/v/${encodeURIComponent(token)}/status?_=${Date.now()}`,
        {
          cache: "no-store",
          headers: { Accept: "application/json" },
        },
      );
      if (!response.ok) {
        backoff();
        return;
      }
      const payload = await response.json();
      const fingerprint = JSON.stringify({
        status: payload.status,
        state: payload.state,
      });
      const changed = !lastFingerprint || fingerprint !== lastFingerprint;
      lastFingerprint = fingerprint;
      const previousStatus = lastStatus;
      lastStatus = payload.status;
      failureCount = 0;
      nextPollAt = Date.now() + delayFor(payload.status);
      if (!changed) return;

      if (previousStatus === "ARMED" && payload.status === "DELIVERED") {
        notify("New message received");
      }
      await refreshList();
    } catch (_error) {
      backoff();
    } finally {
      pollInFlight = false;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      nextPollAt = 0;
      void poll();
    }
  });
  window.setInterval(poll, 600);
}
