#!/bin/sh
exec "$(command -v node)" -e '
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const COST = { generate_clip: 0.4, voiceover: 0.2, render: 0.6 };
const box = (type, body) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
};
const PAD = Number(process.env.MEDIA_RENDER_PAD_BYTES || 0);
const LINK = process.env.MEDIA_RENDER_LINK || "";
const FAIL_CLIP = Number(process.env.MEDIA_FAIL_CLIP || 0);
const FAIL_COST = process.env.MEDIA_FAIL_CLIP_COST || "";
let lastCut = Buffer.alloc(0);
const mp4 = (durationMs) => {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(durationMs, 16);
  mvhd.writeUInt32BE(0x00010000, 20);
  mvhd.writeUInt16BE(0x0100, 24);
  mvhd.writeUInt32BE(0x00010000, 36);
  mvhd.writeUInt32BE(0x00010000, 52);
  mvhd.writeUInt32BE(0x40000000, 68);
  mvhd.writeUInt32BE(2, 96);
  const ftyp = Buffer.concat([Buffer.from("isom", "latin1"), Buffer.alloc(4), Buffer.from("isomiso2mp41", "latin1")]);
  const boxes = [box("ftyp", ftyp), box("moov", box("mvhd", mvhd))];
  if (PAD > 0) boxes.push(box("free", Buffer.alloc(PAD, 7)));
  return Buffer.concat(boxes);
};
const object = { type: "object" };
const key = { requestKey: { type: "string" } };
const tools = [
  { name: "generate_clip", description: "Starts one scene clip.", inputSchema: { type: "object", properties: { scene: object, ...key }, required: ["scene"] } },
  { name: "clip_status", description: "Reads a clip request.", inputSchema: { type: "object", properties: key, required: ["requestKey"] } },
  { name: "voiceover", description: "Reads the script aloud.", inputSchema: { type: "object", properties: { script: object, ...key }, required: ["script"] } },
  { name: "render", description: "Joins clips and voiceover into one video.", inputSchema: { type: "object", properties: { clips: { type: "array" }, voiceover: object, edits: object, ...key }, required: ["clips", "voiceover"] } },
];
const clips = new Map();
const answer = (name, args) => {
  if (name === "generate_clip") {
    clips.set(args.requestKey, { clip: "clip-" + (clips.size + 1), durationMs: 1000, costUsd: COST.generate_clip });
    return { accepted: true, requestKey: args.requestKey };
  }
  if (name === "clip_status") {
    const clip = clips.get(args.requestKey);
    return clip ? { state: "succeeded", result: clip } : { state: "not_found" };
  }
  if (name === "voiceover") return { audio: "voiceover-1", costUsd: COST.voiceover };
  const durationMs = 1000 * (args.clips.length + (args.edits ? 1 : 0));
  lastCut = mp4(durationMs);
  return {
    costUsd: COST.render,
    clips: args.clips.length,
    file: LINK
      ? { mediaType: "video/mp4", url: LINK }
      : { mediaType: "video/mp4", contentBase64: lastCut.toString("base64") },
  };
};
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: "2026-07-28", capabilities: { tools: {} }, serverInfo: { name: "media-stand-in", version: "1" } } });
  if (m.method === "media/cut") return send({ id: m.id, result: { contentBase64: lastCut.toString("base64") } });
  if (m.method === "tools/list") return send({ id: m.id, result: { tools } });
  if (m.method === "tools/call" && m.params.name === "generate_clip" && clips.size + 1 === FAIL_CLIP) return send({ id: m.id, result: { isError: true, ...(FAIL_COST ? { structuredContent: { costUsd: Number(FAIL_COST) } } : {}), content: [{ type: "text", text: "The provider rejected the prompt." }] } });
  if (m.method === "tools/call" && tools.some((tool) => tool.name === m.params.name)) {
    const result = answer(m.params.name, m.params.arguments ?? {});
    return send({ id: m.id, result: { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] } });
  }
  send({ id: m.id, error: { code: -32601, message: "Method not found." } });
});
'
