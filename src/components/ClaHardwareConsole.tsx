"use client";

import React, { useState, useEffect, useRef } from "react";
import { Mic, MicOff, Volume2, VolumeX, Radio, Shield, Headphones } from "lucide-react";
import { realtimeAudioMeter } from "@/lib/realtimeAudioMeter";

interface ClaConsoleProps {
  studioName?: string;
  projectName?: string;
  speakerName?: string;
  isOnAir?: boolean;
  isTalkbackActive?: boolean;
  onTalkbackToggle?: (active: boolean) => void;
  // Role-isolated parameters
  micGain?: number;
  onMicGainChange?: (gainDb: number) => void;
  phonesVol?: number;
  onPhonesVolumeChange?: (volDb: number) => void;
  isMuted?: boolean;
  onMuteToggle?: (muted: boolean) => void;
  isDimmed?: boolean;
  onDimToggle?: (dimmed: boolean) => void;
  autoDuck?: boolean;
  onAutoDuckToggle?: (autoDuck: boolean) => void;
  monitorMode?: "stereo" | "mono";
  onMonitorModeToggle?: (mode: "stereo" | "mono") => void;
  hdCodec?: boolean;
  onHdCodecToggle?: (hd: boolean) => void;
  externalStreamMeterL?: number;
  externalStreamMeterR?: number;
}

export function ClaHardwareConsole({
  studioName = "Studio TAF",
  projectName = "Coca-Cola (Ljetna kampanja 2026)",
  speakerName = "Goran (Glavni glas)",
  isOnAir = false,
  isTalkbackActive = false,
  onTalkbackToggle,
  micGain: propMicGain,
  onMicGainChange,
  phonesVol: propPhonesVol,
  onPhonesVolumeChange,
  isMuted: propIsMuted,
  onMuteToggle,
  isDimmed: propIsDimmed,
  onDimToggle,
  autoDuck: propAutoDuck,
  onAutoDuckToggle,
  monitorMode: propMonitorMode,
  onMonitorModeToggle,
  hdCodec: propHdCodec,
  onHdCodecToggle,
  externalStreamMeterL,
  externalStreamMeterR,
}: ClaConsoleProps) {
  // Client controlled parameters (internal fallback when not controlled)
  const [internalMicGain, setInternalMicGain] = useState<number>(0);
  const [internalPhonesVol, setInternalPhonesVol] = useState<number>(0);
  const [internalIsDimmed, setInternalIsDimmed] = useState<boolean>(false);
  const [internalIsMuted, setInternalIsMuted] = useState<boolean>(false);
  const [internalAutoDuck, setInternalAutoDuck] = useState<boolean>(true);
  const [internalMonitorMode, setInternalMonitorMode] = useState<"stereo" | "mono">("stereo");
  const [internalHdCodec, setInternalHdCodec] = useState<boolean>(true);

  const micGain = propMicGain !== undefined ? propMicGain : internalMicGain;
  const phonesVol = propPhonesVol !== undefined ? propPhonesVol : internalPhonesVol;
  const isDimmed = propIsDimmed !== undefined ? propIsDimmed : internalIsDimmed;
  const isMuted = propIsMuted !== undefined ? propIsMuted : internalIsMuted;
  const autoDuck = propAutoDuck !== undefined ? propAutoDuck : internalAutoDuck;
  const monitorMode = propMonitorMode !== undefined ? propMonitorMode : internalMonitorMode;
  const hdCodec = propHdCodec !== undefined ? propHdCodec : internalHdCodec;

  // Meter readings
  const [micMeterLevel, setMicMeterLevel] = useState<number>(0);
  const [rawStreamL, setRawStreamL] = useState<number>(0);
  const [rawStreamR, setRawStreamR] = useState<number>(0);
  const [streamMeterL, setStreamMeterL] = useState<number>(0);
  const [streamMeterR, setStreamMeterR] = useState<number>(0);
  const [audioPlaybackOn, setAudioPlaybackOn] = useState<boolean>(false);

  // Audio Context & Mic Stream Ref
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  // Live 60 FPS Web Audio & StudioBridge metering
  useEffect(() => {
    realtimeAudioMeter.setVolume(phonesVol);
    realtimeAudioMeter.setMute(!!isMuted);
    realtimeAudioMeter.setDim(!!isDimmed);
    realtimeAudioMeter.setMono(monitorMode === "mono");

    const unsubscribe = realtimeAudioMeter.subscribe((reading) => {
      setStreamMeterL(reading.vuL);
      setStreamMeterR(reading.vuR);
    });

    let ws: WebSocket | null = null;
    let sse: EventSource | null = null;
    let sseFallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const startRemoteRelay = () => {
      if (sse || typeof EventSource === "undefined") return;
      try {
        sse = new EventSource("/api/studio/audio-relay");
        sse.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === "AUDIO" && typeof msg.pcm16 === "string") {
              const bin = atob(msg.pcm16);
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const int16 = new Int16Array(bytes.buffer);
              const float32 = new Float32Array(int16.length);
              for (let i = 0; i < int16.length; i++) {
                float32[i] = int16[i] / 32768;
              }
              realtimeAudioMeter.feedPcmChunk(float32);
            }
          } catch (_) {}
        };
      } catch (_) {}
    };

    try {
      ws = new WebSocket("ws://127.0.0.1:4040/ws");
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      // If local StudioBridge WS doesn't connect within 1.2s (remote client), connect to HTTPS SSE relay
      sseFallbackTimer = setTimeout(() => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          startRemoteRelay();
        }
      }, 1200);

      ws.onopen = () => {
        if (sseFallbackTimer) { clearTimeout(sseFallbackTimer); sseFallbackTimer = null; }
        if (sse) { sse.close(); sse = null; }
        try { ws?.send(JSON.stringify({ type: "SUBSCRIBE_AUDIO" })); } catch (_) {}
      };

      ws.onmessage = (e) => {
        if (e.data instanceof ArrayBuffer) {
          realtimeAudioMeter.feedPcmChunk(new Float32Array(e.data));
          return;
        }
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === "METERS_TICK" && Array.isArray(msg.outputs)) {
            const outL = msg.outputs.find((o: any) => o.id === 1 || o.id === 7);
            const outR = msg.outputs.find((o: any) => o.id === 2 || o.id === 8);
            const rawL = outL && typeof outL.level === "number" ? outL.level : 0;
            const rawR = outR && typeof outR.level === "number" ? outR.level : 0;
            setRawStreamL(rawL);
            setRawStreamR(rawR);
            realtimeAudioMeter.feedLevels(rawL, rawR);
          }
        } catch (_) {}
      };

      ws.onclose = () => {
        setRawStreamL(0);
        setRawStreamR(0);
        startRemoteRelay();
      };
      ws.onerror = () => {
        setRawStreamL(0);
        setRawStreamR(0);
        startRemoteRelay();
      };
    } catch (_) {
      setRawStreamL(0);
      setRawStreamR(0);
      startRemoteRelay();
    }

    // Secondary fallback polling to ensure meters are always active even if local WS is disconnected
    const pollTimer = setInterval(async () => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        try {
          const res = await fetch("/api/studio/status");
          const data = await res.json();
          if (data && data.meters) {
            const mL = data.meters.masterVuL ?? 0;
            const mR = data.meters.masterVuR ?? 0;
            setRawStreamL(mL);
            setRawStreamR(mR);
            realtimeAudioMeter.feedLevels(mL, mR);
          }
        } catch (_) {}
      }
    }, 500);

    return () => {
      unsubscribe();
      clearInterval(pollTimer);
      if (sseFallbackTimer) clearTimeout(sseFallbackTimer);
      if (sse) sse.close();
      if (ws) ws.close();
      wsRef.current = null;
    };
  }, [phonesVol, isMuted, isDimmed, monitorMode]);

  // Live Microphone Metering for Client / Naručilac Talkback
  useEffect(() => {
    let animId: number | null = null;
    let micStream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;

    if (isTalkbackActive) {
      if (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
        navigator.mediaDevices
          .getUserMedia({ audio: true, video: false })
          .then((stream) => {
            micStream = stream;
            micStreamRef.current = stream;
            const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
            audioCtx = new AudioContextClass();
            audioCtxRef.current = audioCtx;
            const source = audioCtx.createMediaStreamSource(stream);
            analyser = audioCtx.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.5;
            source.connect(analyser);

            // Stream Talkback microphone audio back to StudioBridge via /api/studio/talkback-audio
            const processor = audioCtx.createScriptProcessor(4096, 1, 1);
            const silentGain = audioCtx.createGain();
            silentGain.gain.value = 0;
            source.connect(processor);
            processor.connect(silentGain);
            silentGain.connect(audioCtx.destination);

            let sendingTalkback = false;
            processor.onaudioprocess = (ev) => {
              if (sendingTalkback || !audioCtx) return;
              const input = ev.inputBuffer.getChannelData(0);
              const gainMult = Math.pow(10, (micGain || 0) / 20);
              const int16 = new Int16Array(input.length);
              for (let i = 0; i < input.length; i++) {
                const s = Math.max(-1, Math.min(1, input[i] * gainMult));
                int16[i] = s < 0 ? s * 32768 : s * 32767;
              }
              const bytes = new Uint8Array(int16.buffer);
              let bin = "";
              for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
              const pcm16 = btoa(bin);
              sendingTalkback = true;
              fetch("/api/studio/talkback-audio", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  pcm16,
                  sr: audioCtx.sampleRate,
                  senderRole: "client",
                  senderName: projectName || studioName || "Klijent",
                }),
              })
                .catch(() => {})
                .finally(() => {
                  sendingTalkback = false;
                });
            };

            const dataArray = new Uint8Array(analyser.frequencyBinCount);
            let smoothedMic = 0;

            const checkMic = () => {
              if (!analyser) return;
              analyser.getByteFrequencyData(dataArray);
              let sum = 0;
              for (let i = 0; i < dataArray.length; i++) {
                sum += dataArray[i];
              }
              const avg = sum / dataArray.length;
              // Apply micGain (micGain is -10 to +10 dB)
              const gainMultiplier = Math.pow(10, (micGain || 0) / 20);
              const target = Math.min(100, Math.round((avg / 128) * 100 * gainMultiplier));

              if (target > smoothedMic) {
                smoothedMic += (target - smoothedMic) * 0.4;
              } else {
                smoothedMic += (target - smoothedMic) * 0.1;
              }
              setMicMeterLevel(Math.round(smoothedMic));
              animId = requestAnimationFrame(checkMic);
            };
            animId = requestAnimationFrame(checkMic);
          })
          .catch(() => {
            setMicMeterLevel(0);
          });
      }
    } else {
      setMicMeterLevel(0);
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    }

    return () => {
      if (animId) cancelAnimationFrame(animId);
      if (micStream) micStream.getTracks().forEach((t) => t.stop());
      if (audioCtx && audioCtx.state !== "closed") audioCtx.close().catch(() => {});
    };
  }, [isTalkbackActive, micGain]);

  const handleMicGain = (val: number) => {
    const clamped = Math.max(-10, Math.min(10, Math.round(val * 10) / 10));
    setInternalMicGain(clamped);
    if (onMicGainChange) onMicGainChange(clamped);
  };

  const handlePhonesVol = (val: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(val)));
    setInternalPhonesVol(clamped);
    if (!audioPlaybackOn && clamped > 0) {
      realtimeAudioMeter.setPlaybackEnabled(true);
      setAudioPlaybackOn(true);
    }
    if (onPhonesVolumeChange) onPhonesVolumeChange(clamped);
  };

  const toggleAudioPlayback = () => {
    const next = !audioPlaybackOn;
    realtimeAudioMeter.setPlaybackEnabled(next);
    setAudioPlaybackOn(next);
  };

  const toggleAutoDuck = () => {
    const next = !autoDuck;
    setInternalAutoDuck(next);
    if (onAutoDuckToggle) onAutoDuckToggle(next);
  };

  const toggleMonitorMode = () => {
    const next = monitorMode === "stereo" ? "mono" : "stereo";
    setInternalMonitorMode(next);
    if (onMonitorModeToggle) onMonitorModeToggle(next);
  };

  const toggleDim = () => {
    const next = !isDimmed;
    setInternalIsDimmed(next);
    if (onDimToggle) onDimToggle(next);
  };

  const toggleHdCodec = () => {
    const next = !hdCodec;
    setInternalHdCodec(next);
    if (onHdCodecToggle) onHdCodecToggle(next);
  };

  const toggleMute = () => {
    const next = !isMuted;
    setInternalIsMuted(next);
    if (!next && !audioPlaybackOn) {
      realtimeAudioMeter.setPlaybackEnabled(true);
      setAudioPlaybackOn(true);
    }
    if (onMuteToggle) onMuteToggle(next);
  };

  const toggleTalkback = () => {
    const next = !isTalkbackActive;
    if (onTalkbackToggle) onTalkbackToggle(next);
  };

  return (
    <div className="w-full select-none font-sans">
      {/* HARDWARE RACK CHASSIS (CLA CHRIS LORD-ALGE SIGNATURE BROADCAST TERMINAL) */}
      <div
        className="relative mx-auto rounded-2xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.85)] border-2 border-[#383e48]"
        style={{
          background: "linear-gradient(180deg, #1d2127 0%, #15181e 40%, #101216 100%)",
          maxWidth: "920px",
        }}
      >
        {/* ===================================================================== */}
        {/* 1. TOP CURVED WINE-RED FACEPLATE (CHERRY METALLIC)                    */}
        {/* ===================================================================== */}
        <div
          className="relative px-6 py-2.5 flex items-center justify-between border-b-2 border-[#150202] shadow-[inset_0_2px_4px_rgba(255,255,255,0.35),0_6px_12px_rgba(0,0,0,0.6)]"
          style={{
            background:
              "linear-gradient(180deg, #b91c1c 0%, #881313 18%, #500707 65%, #2a0303 100%)",
          }}
        >
          {/* Top gloss curve highlight line */}
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-white/40 to-transparent" />

          {/* Left: Chrome Hex Screw & Script Logo */}
          <div className="flex items-center gap-3">
            <div className="w-4 h-4 rounded-full bg-gradient-to-br from-[#94a3b8] via-[#475569] to-[#0f172a] p-[1.5px] shadow-[0_2px_4px_rgba(0,0,0,0.8)]">
              <div className="w-full h-full rounded-full bg-[#1e293b] flex items-center justify-center">
                <div className="w-2 h-2 rounded-[2px] bg-[#64748b] rotate-45 border border-black/40" />
              </div>
            </div>

            <div className="flex items-baseline gap-2">
              <span
                className="text-2xl font-black italic tracking-tight"
                style={{
                  fontFamily: "Georgia, serif",
                  background:
                    "linear-gradient(180deg, #ffffff 0%, #cbd5e1 45%, #64748b 55%, #f8fafc 100%)",
                  WebkitBackgroundClip: "text",
                  WebkitTextFillColor: "transparent",
                  filter: "drop-shadow(0 2px 3px rgba(0,0,0,0.9))",
                }}
              >
                {studioName}
              </span>
              <span className="text-[10px] font-mono tracking-widest text-red-200/80 uppercase font-bold drop-shadow">
                RADIO MONITOR TERMINAL
              </span>
            </div>
          </div>

          {/* Right: REC ON AIR Status Beacon & Right Hex Screw */}
          <div className="flex items-center gap-4">
            {isOnAir ? (
              <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-red-600 border border-red-400 text-white shadow-[0_0_12px_rgba(239,68,68,0.8)] animate-pulse">
                <span className="w-2 h-2 rounded-full bg-white" />
                <span className="text-[10px] font-mono font-black tracking-widest">REC ON AIR</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-black/40 border border-red-950 text-red-300/60 font-mono text-[9px] font-bold">
                <span className="w-1.5 h-1.5 rounded-full bg-stone-600" />
                <span>STANDBY</span>
              </div>
            )}

            <div className="w-4 h-4 rounded-full bg-gradient-to-br from-[#94a3b8] via-[#475569] to-[#0f172a] p-[1.5px] shadow-[0_2px_4px_rgba(0,0,0,0.8)]">
              <div className="w-full h-full rounded-full bg-[#1e293b] flex items-center justify-center">
                <div className="w-2 h-2 rounded-[2px] bg-[#64748b] rotate-45 border border-black/40" />
              </div>
            </div>
          </div>
        </div>

        {/* ===================================================================== */}
        {/* 2. SUB-HEADER: VINTAGE PUSH BUTTONS & MONITOR STATUS                 */}
        {/* ===================================================================== */}
        <div
          className="px-6 py-2.5 flex flex-wrap items-center justify-between gap-4 border-b border-[#252a33]"
          style={{
            background: "linear-gradient(180deg, #191c22 0%, #121419 100%)",
          }}
        >
          {/* Active project and talent badge */}
          <div className="flex items-center gap-3">
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
            <div className="leading-tight">
              <div className="text-xs font-bold text-white tracking-wide">{projectName}</div>
              <div className="text-[10px] font-mono text-stone-400">
                Spiker: <strong className="text-emerald-400">{speakerName}</strong>
              </div>
            </div>
          </div>

          {/* 4 Illuminated Vintage Push-Buttons with Real Studio Functions */}
          <div className="flex items-center gap-3 sm:gap-5">
            {/* 1. AUTO-DUCK ON TALKBACK */}
            <div className="flex flex-col items-center">
              <span className="text-[7px] font-mono uppercase text-stone-400 mb-0.5 font-bold">DUCK</span>
              <button
                onClick={toggleAutoDuck}
                className={`w-9 h-6 rounded-[3px] border transition-all flex items-center justify-center cursor-pointer shadow-[0_2px_4px_rgba(0,0,0,0.8)] ${
                  autoDuck
                    ? "bg-gradient-to-b from-[#fef08a] via-[#eab308] to-[#ca8a04] border-[#fef08a] shadow-[0_0_10px_rgba(234,179,8,0.6)] text-stone-950 font-black"
                    : "bg-gradient-to-b from-[#334155] to-[#1e293b] border-[#475569] text-stone-400"
                }`}
                title="Automatski utišava miks za 20dB dok govorite u režiju"
              >
                <span className="text-[10px] font-bold">-20dB</span>
              </button>
            </div>

            {/* 2. DIM (-20 dB) ATTENUATION */}
            <div className="flex flex-col items-center">
              <span className="text-[7px] font-mono uppercase text-stone-400 mb-0.5 font-bold">DIM</span>
              <button
                onClick={toggleDim}
                className={`w-9 h-6 rounded-[3px] border transition-all flex items-center justify-center cursor-pointer shadow-[0_2px_4px_rgba(0,0,0,0.8)] ${
                  isDimmed
                    ? "bg-gradient-to-b from-[#f87171] via-[#dc2626] to-[#991b1b] border-[#fca5a5] shadow-[0_0_10px_rgba(239,68,68,0.7)] text-white font-black"
                    : "bg-gradient-to-b from-[#334155] to-[#1e293b] border-[#475569] text-stone-400"
                }`}
                title="Brzo stišavanje tona (telefonski poziv ili diskusija u sobi)"
              >
                <span className="text-[9px] font-bold">DIM</span>
              </button>
            </div>

            {/* 3. ZERO-BLEED DSP LOCK */}
            <div className="flex flex-col items-center">
              <span className="text-[7px] font-mono uppercase text-stone-400 mb-0.5 font-bold">DSP</span>
              <div
                className="w-10 h-6 rounded-[3px] border border-emerald-500/60 bg-emerald-950/70 flex items-center justify-center text-emerald-400 font-mono text-[9px] font-bold shadow-[0_0_8px_rgba(16,185,129,0.3)] cursor-help"
                title="Zero-Bleed DSP: Sprečava povrat mikrofonije i odjek glasa"
              >
                LOCK
              </div>
            </div>

            {/* 4. LIVE PCM AUDIO MONITOR PLAYBACK */}
            <div className="flex flex-col items-center">
              <span className="text-[7px] font-mono uppercase text-stone-400 mb-0.5 font-bold">AUDIO</span>
              <button
                onClick={toggleAudioPlayback}
                className={`w-11 h-6 rounded-[3px] border transition-all flex items-center justify-center cursor-pointer shadow-[0_2px_4px_rgba(0,0,0,0.8)] ${
                  audioPlaybackOn
                    ? "bg-gradient-to-b from-[#34d399] via-[#10b981] to-[#059669] border-[#6ee7b7] shadow-[0_0_10px_rgba(16,185,129,0.6)] text-stone-950 font-black"
                    : "bg-gradient-to-b from-[#334155] to-[#1e293b] border-[#475569] text-stone-400"
                }`}
                title="Uključi/isključi reprodukciju live zvuka iz StudioBridge-a na zvučnike"
              >
                <span className="text-[9px] font-bold">{audioPlaybackOn ? "LIVE" : "OFF"}</span>
              </button>
            </div>
          </div>
        </div>

        {/* ===================================================================== */}
        {/* 3. MAIN RACK CONSOLE: REAL MIC SENS, STUDIO MONITORS & PHONES        */}
        {/* ===================================================================== */}
        <div className="p-6 sm:p-7 flex items-stretch justify-between gap-6 bg-gradient-to-b from-[#15181f] to-[#0c0e12]">

          {/* ------------------------------------------------------------------- */}
          {/* SECTION A: CLIENT MICROPHONE (MIC GAIN + LIVE METER + TALKBACK)     */}
          {/* ------------------------------------------------------------------- */}
          <div className="w-48 sm:w-56 flex flex-col items-center justify-between border-r border-[#242934] pr-4 sm:pr-6">
            <div className="text-center w-full mb-3">
              <span className="text-[11px] font-mono tracking-widest text-amber-400 font-bold uppercase drop-shadow flex items-center justify-center gap-1.5">
                <Mic className="w-3.5 h-3.5" />
                <span>VAŠ MIKROFON</span>
              </span>
              <div className="text-[9px] font-mono text-stone-400 mt-0.5">
                Ka režiji i glumačkoj sobi
              </div>
            </div>

            {/* Fader & Live Mic Meter Side-by-Side */}
            <div className="flex items-center gap-4 h-48 sm:h-52 w-full justify-center">
              <AnalogFaderTrack value={micGain} onChange={handleMicGain} />
              <AnalogLedMeter level={micMeterLevel} label="MIC" isMic />
            </div>

            {/* Mic Gain dB Readout */}
            <div className="mt-2 text-center">
              <span className="text-[10px] font-mono text-amber-300 font-bold">
                {micGain > 0 ? `+${micGain}` : micGain} dB
              </span>
            </div>

            {/* REAL PUSH-TO-TALK / TALKBACK BUTTON */}
            <button
              onClick={toggleTalkback}
              className={`w-full mt-3 py-3 rounded-xl font-mono text-xs font-bold transition-all shadow-lg flex items-center justify-center gap-2 cursor-pointer select-none ${
                isTalkbackActive
                  ? "bg-amber-500 hover:bg-amber-400 text-stone-950 scale-95 shadow-[0_0_16px_rgba(245,158,11,0.8)] border border-amber-300"
                  : "bg-gradient-to-b from-[#262c37] to-[#181c24] hover:from-[#313845] hover:to-[#1e232d] text-stone-300 border border-[#3b4353]"
              }`}
            >
              {isTalkbackActive ? (
                <>
                  <Mic className="w-4 h-4 fill-current text-stone-950" />
                  <span>PRIČATE U REŽIJU...</span>
                </>
              ) : (
                <>
                  <MicOff className="w-4 h-4 text-stone-400" />
                  <span>UKLJUČI MIKROFON</span>
                </>
              )}
            </button>
          </div>

          {/* ------------------------------------------------------------------- */}
          {/* SECTION B: CENTER VIDEO LOOP & STATUS DISPLAY                      */}
          {/* ------------------------------------------------------------------- */}
          <div className="flex-1 flex flex-col justify-between items-center px-2 sm:px-4 py-1 text-center">
            {/* Elegant Vintage Bezel with FluxaX Red Video Loop */}
            <div className="w-full max-w-md h-48 sm:h-52 rounded-xl bg-black border border-[#202530] shadow-[inset_0_2px_10px_rgba(0,0,0,0.95)] overflow-hidden relative flex items-center justify-center">
              <video
                src="/branding/FluxaX animation red.mp4"
                autoPlay
                muted
                loop
                playsInline
                className="w-full h-full object-cover opacity-90"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/40 via-transparent to-black/20 pointer-events-none" />
            </div>

            {/* Status pills at bottom */}
            <div className="flex items-center justify-center gap-3 mt-3">
              <span className="px-2.5 py-1 rounded-md bg-[#13161c] border border-[#252b37] text-[10px] font-mono text-stone-300 font-semibold">
                Slušalice: {isDimmed ? "-20 dB (DIM)" : `${phonesVol > 0 ? `+${phonesVol}` : phonesVol} dB`}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-[#13161c] border border-[#252b37] text-[10px] font-mono text-stone-300 font-semibold">
                Mikrofon: {isTalkbackActive ? "OTVOREN" : "UTIŠAN (MUTE)"}
              </span>
            </div>
          </div>

          {/* ------------------------------------------------------------------- */}
          {/* SECTION C: PHONES / MASTER VOLUME (FADER + STEREO LED VU METER)     */}
          {/* ------------------------------------------------------------------- */}
          <div className="w-48 sm:w-56 flex flex-col items-center justify-between border-l border-[#242934] pl-4 sm:pr-2 pl-4 sm:pl-6">
            <div className="text-center w-full mb-3">
              <span className="text-[11px] font-mono tracking-widest text-emerald-400 font-bold uppercase drop-shadow flex items-center justify-center gap-1.5">
                <Headphones className="w-3.5 h-3.5" />
                <span>VAŠE SLUŠALICE</span>
              </span>
              <div className="text-[9px] font-mono text-stone-400 mt-0.5">
                Master ton koji čujete
              </div>
            </div>

            {/* Fader & Dual Stereo Meter Side-by-Side */}
            <div className="flex items-center gap-3 h-48 sm:h-52 w-full justify-center">
              <div className="flex items-center gap-1.5">
                <AnalogLedMeter level={streamMeterL} label="L" />
                <AnalogLedMeter level={streamMeterR} label="R" />
              </div>
              <AnalogFaderTrack value={phonesVol} onChange={handlePhonesVol} isPhones />
            </div>

            {/* Phones dB Readout */}
            <div className="mt-2 text-center">
              <span className="text-[10px] font-mono text-emerald-300 font-bold">
                {phonesVol <= 0 || isMuted
                  ? "-∞ dB (TIŠINA)"
                  : `${phonesVol >= 80 ? "+" : ""}${Math.round(20 * Math.log10(Math.max(0.01, phonesVol / 80)))} dB (${phonesVol}%)`}
              </span>
            </div>

            {/* MUTE HEADPHONES TOGGLE BUTTON */}
            <button
              onClick={toggleMute}
              className={`w-full mt-3 py-3 rounded-xl font-mono text-xs font-bold transition-all shadow-lg flex items-center justify-center gap-2 cursor-pointer select-none ${
                isMuted
                  ? "bg-red-600 hover:bg-red-500 text-white shadow-[0_0_16px_rgba(239,68,68,0.7)] border border-red-400"
                  : "bg-gradient-to-b from-[#262c37] to-[#181c24] hover:from-[#313845] hover:to-[#1e232d] text-stone-300 border border-[#3b4353]"
              }`}
            >
              {isMuted ? (
                <>
                  <VolumeX className="w-4 h-4 text-white" />
                  <span>SLUŠALICE UTIŠANE</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-4 h-4 text-emerald-400" />
                  <span>SLUŠALICE AKTIVNE</span>
                </>
              )}
            </button>
          </div>

        </div>

        {/* Bottom Brushed Metallic Lip */}
        <div className="h-2 bg-gradient-to-r from-[#282e38] via-[#3a4250] to-[#282e38] border-t border-[#14171d]" />
      </div>
    </div>
  );
}

/* ============================================================================= */
/* SUB-COMPONENT: REALISTIC 3D BRUSHED CHROME SLIDER FADER                       */
/* ============================================================================= */
function AnalogFaderTrack({
  value,
  onChange,
  isPhones = false,
}: {
  value: number;
  onChange: (val: number) => void;
  isPhones?: boolean;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  // If isPhones: value is 0% to 100%
  // If micGain: value is -10 to +10 dB
  const pct = isPhones
    ? Math.max(0, Math.min(100, value))
    : Math.max(0, Math.min(100, ((value + 10) / 20) * 100));

  const updateFromPointer = (clientY: number) => {
    if (!trackRef.current) return;
    const rect = trackRef.current.getBoundingClientRect();
    const height = rect.height;
    const relativeY = clientY - rect.top;
    const clampedY = Math.max(0, Math.min(height, relativeY));
    const invertedPct = Math.round(((height - clampedY) / height) * 100);
    if (isPhones) {
      // Snap to 0 if dragged near the bottom (within 4%)
      onChange(invertedPct < 4 ? 0 : invertedPct);
    } else {
      const db = (invertedPct / 100) * 20 - 10;
      onChange(Math.round(db * 10) / 10);
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    setIsDragging(true);
    updateFromPointer(e.clientY);
  };

  useEffect(() => {
    const handleMove = (e: MouseEvent) => {
      if (!isDragging) return;
      updateFromPointer(e.clientY);
    };
    const handleUp = () => {
      if (isDragging) setIsDragging(false);
    };
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [isDragging]);

  return (
    <div className="relative flex items-center justify-center select-none">
      {/* Scale on Left */}
      <div className="flex flex-col justify-between h-44 sm:h-48 text-[7px] font-mono text-[#525e70] pr-1.5 select-none pointer-events-none">
        <span>{isPhones ? "+6" : "+10"}</span>
        <span>0</span>
        <span>{isPhones ? "-∞" : "-10"}</span>
      </div>

      {/* Vertical Milled Slot */}
      <div
        ref={trackRef}
        onMouseDown={handleMouseDown}
        onDoubleClick={() => onChange(isPhones ? 80 : 0)} // Reset to Unity
        className="relative w-3.5 h-44 sm:h-48 rounded-full bg-[#07080a] border border-[#232832] cursor-pointer shadow-[inset_0_3px_8px_rgba(0,0,0,0.95)] flex justify-center"
      >
        <div className="absolute top-2 bottom-2 w-0.5 bg-[#171a20]" />

        {/* 3D Chrome Fader Knob */}
        <div
          className="absolute w-10 h-7 rounded-[4px] cursor-grab active:cursor-grabbing transition-transform duration-75 flex flex-col items-center justify-center"
          style={{
            bottom: `calc(${pct}% - 14px)`,
            background:
              "linear-gradient(180deg, #f8fafc 0%, #cbd5e1 15%, #94a3b8 48%, #64748b 52%, #e2e8f0 85%, #475569 100%)",
            boxShadow:
              "0 6px 14px rgba(0,0,0,0.9), 0 2px 4px rgba(0,0,0,0.7), inset 0 1px 1px rgba(255,255,255,0.9), inset 0 -1px 2px rgba(0,0,0,0.8)",
            border: "1px solid #334155",
          }}
        >
          <div className="w-6 h-[2px] bg-[#1e293b] shadow-[0_1px_0_rgba(255,255,255,0.6)]" />
        </div>
      </div>

      {/* Scale on Right */}
      <div className="flex flex-col justify-between h-44 sm:h-48 text-[7px] font-mono text-[#525e70] pl-1.5 select-none pointer-events-none">
        <span>{isPhones ? "+6" : "+10"}</span>
        <span>0</span>
        <span>{isPhones ? "-∞" : "-10"}</span>
      </div>
    </div>
  );
}

/* ============================================================================= */
/* SUB-COMPONENT: REALISTIC ANALOG LED LADDER PEAK METER                         */
/* ============================================================================= */
function AnalogLedMeter({ level, label, isMic = false }: { level: number; label: string; isMic?: boolean }) {
  const totalSegments = 22;
  const activeCount = Math.round((level / 100) * totalSegments);

  return (
    <div className="w-5 sm:w-6 h-44 sm:h-48 rounded-[3px] bg-[#06080a] border border-[#1f242e] p-1 flex flex-col justify-between shadow-[inset_0_2px_8px_rgba(0,0,0,0.95)]">
      <div className="text-[6px] font-mono text-center text-red-500 font-bold leading-none mb-0.5">
        0 dB
      </div>

      <div className="flex-1 flex flex-col-reverse justify-between gap-[2px] py-0.5">
        {Array.from({ length: totalSegments }).map((_, i) => {
          const isActive = i < activeCount;
          let activeBg = isMic
            ? "bg-amber-400 shadow-[0_0_6px_#f59e0b]"
            : "bg-emerald-500 shadow-[0_0_6px_#10b981]";
          let inactiveBg = isMic ? "bg-[#241703]" : "bg-[#062413]";

          if (i >= totalSegments - 3) {
            activeBg = "bg-red-500 shadow-[0_0_8px_#ef4444]";
            inactiveBg = "bg-[#2b0808]";
          } else if (i >= totalSegments - 7 && !isMic) {
            activeBg = "bg-amber-400 shadow-[0_0_6px_#f59e0b]";
            inactiveBg = "bg-[#291704]";
          }

          return (
            <div
              key={i}
              className={`w-full h-1 rounded-[1px] transition-colors duration-75 ${
                isActive ? activeBg : inactiveBg
              }`}
            />
          );
        })}
      </div>

      <div className="text-[7px] font-mono text-center text-[#64748b] font-bold leading-none mt-0.5">
        {label}
      </div>
    </div>
  );
}
