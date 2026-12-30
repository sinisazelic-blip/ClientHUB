import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

type Subscriber = {
  id: string;
  controller: ReadableStreamDefaultController<Uint8Array>;
};

const g = globalThis as unknown as {
  __fluxaAudioSubscribers?: Map<string, Subscriber>;
};

function getSubscribers() {
  if (!g.__fluxaAudioSubscribers) {
    g.__fluxaAudioSubscribers = new Map();
  }
  return g.__fluxaAudioSubscribers;
}

const encoder = new TextEncoder();

export async function GET(req: NextRequest) {
  const subs = getSubscribers();
  const id = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      subs.set(id, { id, controller });
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "CONNECTED", id })}\n\n`));

      const keepAlive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: keepalive\n\n`));
        } catch {
          clearInterval(keepAlive);
          subs.delete(id);
        }
      }, 15000);

      req.signal.addEventListener("abort", () => {
        clearInterval(keepAlive);
        subs.delete(id);
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      subs.delete(id);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function POST(req: NextRequest) {
  try {
    const subs = getSubscribers();
    if (subs.size === 0) {
      return Response.json({ ok: true, delivered: 0 });
    }

    const body = await req.json();
    if (!body || typeof body.pcm16 !== "string") {
      return Response.json({ ok: false, error: "Missing pcm16" }, { status: 400 });
    }

    const payload = encoder.encode(
      `data: ${JSON.stringify({
        type: "AUDIO",
        pcm16: body.pcm16,
        sr: body.sr || 48000,
        ch: body.ch || 2,
      })}\n\n`
    );

    let delivered = 0;
    for (const [subId, sub] of subs.entries()) {
      try {
        sub.controller.enqueue(payload);
        delivered += 1;
      } catch {
        subs.delete(subId);
      }
    }

    return Response.json({ ok: true, delivered });
  } catch (err: any) {
    return Response.json({ ok: false, error: err?.message || "Relay error" }, { status: 400 });
  }
}
