import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import type { SessionItem } from "@/app/api/studio/status/route";

export const dynamic = "force-dynamic";

function escapeIcsText(val: string): string {
  return String(val || "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function toIcsDateTime(dateStr: string, timeStr: string): { start: string; end: string } {
  const cleanDate = (dateStr || new Date().toISOString().split("T")[0]).replace(/-/g, "");
  const [hhRaw, mmRaw] = (timeStr || "12:00").split(":");
  const hh = Math.min(23, Math.max(0, parseInt(hhRaw || "12", 10) || 12));
  const mm = Math.min(59, Math.max(0, parseInt(mmRaw || "0", 10) || 0));
  const endHh = (hh + 1) % 24;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    start: `${cleanDate}T${pad(hh)}${pad(mm)}00`,
    end: `${cleanDate}T${pad(endHh)}${pad(mm)}00`,
  };
}

export async function GET(req: Request) {
  let sessions: SessionItem[] = [];
  let studioName = "Studio TAF";

  try {
    const stateFile = path.join(process.cwd(), "data", "studio-hub-state.json");
    if (fs.existsSync(stateFile)) {
      const parsed = JSON.parse(fs.readFileSync(stateFile, "utf-8"));
      if (Array.isArray(parsed.sessionsList)) sessions = parsed.sessionsList;
      if (parsed.bridgeStatus?.studioName) studioName = parsed.bridgeStatus.studioName;
    }
  } catch (_) {}

  const origin = new URL(req.url).origin;
  const nowStamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";

  const events = sessions.map((s) => {
    const { start, end } = toIcsDateTime(s.date, s.time);
    const summary = escapeIcsText(`${s.projectName} (${s.clientName})`);
    const desc = escapeIcsText(
      `Studio: ${studioName}\\nSpiker: ${s.speakerName}\\nNaručilac: ${s.clientName}\\nLink: ${origin}/?session=${s.id}`
    );
    return [
      "BEGIN:VEVENT",
      `UID:${s.id}@fluxa-clienthub`,
      `DTSTAMP:${nowStamp}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${summary}`,
      `DESCRIPTION:${desc}`,
      `LOCATION:${escapeIcsText(studioName)}`,
      "END:VEVENT",
    ].join("\r\n");
  });

  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//FluxaX//ClientHUB Studio Calendar//BS",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(studioName)} - Sesije`,
    ...events,
    "END:VCALENDAR",
    "",
  ].join("\r\n");

  return new NextResponse(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="studio-sessions.ics"',
      "Cache-Control": "no-cache",
    },
  });
}
