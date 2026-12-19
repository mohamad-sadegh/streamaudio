/**
 * Minimal WHEP client for MediaMTX.
 * Defaults to audio-only; pass recvVideo / recvAudio to customize.
 */
export async function startWhep({
  whepUrl,
  authorization,
  onTrack,
  onConnectionState,
  recvAudio = true,
  recvVideo = false,
}) {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  });

  if (recvAudio) {
    pc.addTransceiver("audio", { direction: "recvonly" });
  }
  if (recvVideo) {
    const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
    preferHardwareVideoCodecs(transceiver);
  }

  pc.ontrack = (ev) => {
    if (recvVideo) applyLowLatencyPlayback(pc);
    if (onTrack) onTrack(ev.streams[0] || new MediaStream([ev.track]), ev.track);
  };

  pc.onconnectionstatechange = () => {
    if (onConnectionState) onConnectionState(pc.connectionState);
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  await waitForIceGathering(pc);

  const res = await fetch(whepUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/sdp",
      Authorization: authorization,
    },
    body: pc.localDescription.sdp,
  });

  if (!res.ok) {
    pc.close();
    const text = await res.text();
    throw new Error(`اتصال WHEP ناموفق بود (${res.status}): ${text || res.statusText}`);
  }

  const answer = await res.text();
  const location = res.headers.get("Location");
  await pc.setRemoteDescription({ type: "answer", sdp: answer });
  if (recvVideo) applyLowLatencyPlayback(pc);

  return {
    pc,
    resourceUrl: location
      ? new URL(location, whepUrl).toString()
      : null,
    async stop() {
      if (location) {
        try {
          await fetch(new URL(location, whepUrl).toString(), {
            method: "DELETE",
            headers: { Authorization: authorization },
          });
        } catch {
          /* ignore */
        }
      }
      pc.close();
    },
  };
}

function preferHardwareVideoCodecs(transceiver) {
  if (!transceiver?.setCodecPreferences || typeof RTCRtpReceiver === "undefined") return;
  const caps = RTCRtpReceiver.getCapabilities?.("video");
  if (!caps?.codecs?.length) return;
  const score = (codec) => {
    const mime = String(codec.mimeType || "").toLowerCase();
    if (mime === "video/h264") return 0;
    if (mime === "video/vp8") return 1;
    if (mime === "video/vp9") return 2;
    return 3;
  };
  try {
    transceiver.setCodecPreferences([...caps.codecs].sort((a, b) => score(a) - score(b)));
  } catch {
    /* Browser kept its default codec order. */
  }
}

function applyLowLatencyPlayback(pc) {
  for (const receiver of pc.getReceivers()) {
    if (receiver.track && receiver.track.kind !== "video") continue;
    try {
      if ("playoutDelayHint" in receiver) receiver.playoutDelayHint = 0;
      if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
    } catch {
      /* Older browsers ignore live playback hints. */
    }
  }
}

function waitForIceGathering(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (pc.iceGatheringState === "complete") {
        pc.removeEventListener("icegatheringstatechange", check);
        resolve();
      }
    };
    pc.addEventListener("icegatheringstatechange", check);
    setTimeout(() => {
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    }, 2000);
  });
}
