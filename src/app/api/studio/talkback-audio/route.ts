import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

interface TalkbackChunk {
  seq: number;
  pcm16: string;
  sr: number;
  senderRole: string;
  senderName: string;
  ts: number;
}

const g = globalThis as unknown as {
  __fluxaTalkbackQueue?: TalkbackChunk[];
  __fluxaTalkbackSeq?: number;
};

function getQueue() {
  if (!g.__fluxaTalkbackQueue) g.__fluxaTalkbackQueue = [];
  if (typeof g.__fluxaTalkbackSeq !== "number") g.__fluxaTalkbackSeq = 0;
  return g.__fluxaTalkbackQueue;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body || typeof body.pcm16 !== "string") {
      return NextResponse.json({ ok: false, error: "Missing pcm16" }, { status: 400 });
    }

    const queue = getQueue();
    g.__fluxaTalkbackSeq = (g.__fluxaTalkbackSeq || 0) + 1;
    const item: TalkbackChunk = {
      seq: g.__fluxaTalkbackSeq,
      pcm16: body.pcm16,
      sr: Number(body.sr) || 48000,
      senderRole: String(body.senderRole || "guest_participant"),
      senderName: String(body.senderName || "Klijent"),
      ts: Date.now(),
    };

    queue.push(item);
    if (queue.length > 25) {
      queue.splice(0, queue.length - 25);
    }

    return NextResponse.json({ ok: true, seq: item.seq });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Talkback error" }, { status: 400 });
  }
}

export async function GET(req: NextRequest) {
  const sinceParam = req.nextUrl.searchParams.get("since");
  const since = sinceParam ? parseInt(sinceParam, 10) || 0 : 0;
  const now = Date.now();
  const queue = getQueue();

  // Drop stale chunks older than 4 seconds
  while (queue.length > 0 && now - queue[0].ts > 4000) {
    queue.shift();
  }

  const chunks = queue.filter((c) => c.seq > since);
  const latestSeq = g.__fluxaTalkbackSeq || 0;

  return NextResponse.json({
    ok: true,
    latestSeq,
    chunks,
  });
}
