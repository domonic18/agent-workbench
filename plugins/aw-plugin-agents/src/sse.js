export function formatSse(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  "x-accel-buffering": "no",
};

function lastSeqOf(snapshot) {
  if (typeof snapshot?.lastSeq === "number") return snapshot.lastSeq;
  const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
  const last = events[events.length - 1];
  return typeof last?.seq === "number" ? last.seq : 0;
}

// SSE 帧：订阅与快照之间缓冲，先发 snapshot 再补发缓冲里 seq 更新的实时事件。
export function createEventStream({ snapshot, subscribe, heartbeatMs = 15000, signal }) {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      if (signal?.aborted) {
        controller.close();
        return;
      }
      let closed = false;
      let live = false;
      let lastSeq = 0;
      const buffered = [];
      const send = (chunk) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const push = (payload) => {
        if (closed) return;
        if (payload?.kind === "event" && typeof payload.seq === "number" && payload.seq <= lastSeq) return;
        send(formatSse(payload));
      };
      const unsubscribe = subscribe((payload) => {
        if (!live) {
          buffered.push(payload);
          return;
        }
        push(payload);
      });
      let snap;
      try {
        snap = snapshot();
      } catch {
        snap = { error: "快照读取失败" };
      }
      lastSeq = lastSeqOf(snap);
      push({ kind: "snapshot", ...snap });
      live = true;
      for (const payload of buffered) push(payload);
      const heartbeat = setInterval(() => send(": ping\n\n"), heartbeatMs);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        try {
          unsubscribe();
        } catch {
          /* ignore */
        }
        try {
          signal?.removeEventListener("abort", onAbort);
        } catch {
          /* ignore */
        }
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      const onAbort = () => cleanup();
      if (signal !== undefined) signal.addEventListener("abort", onAbort, { once: true });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}
