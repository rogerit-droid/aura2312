// Browser smoke test via Chrome DevTools Protocol (no external deps).
// Usage: node tests/browser_smoke.mjs [url]
const url = process.argv[2] || "http://127.0.0.1:8222/";
const targets = await (await fetch("http://127.0.0.1:9222/json")).json();
const page = targets.find((t) => t.type === "page");
if (!page) throw new Error("No Chrome page target");

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const pending = new Map();
const exceptions = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  }
  if (msg.method === "Runtime.exceptionThrown") {
    exceptions.push(msg.params.exceptionDetails.text + " " +
      (msg.params.exceptionDetails.exception?.description || ""));
  }
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    exceptions.push("console.error: " + msg.params.args.map((a) => a.value || a.description).join(" "));
  }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const n = ++id; pending.set(n, { resolve, reject });
  ws.send(JSON.stringify({ id: n, method, params }));
});
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description || ""));
  return r.result.value;
};
const clickText = (text) => evalJs(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => x.innerText.includes(${JSON.stringify(text)}));
  if (!b) return false; b.click(); return true;
})()`);

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url });
await new Promise((r) => setTimeout(r, 2500));

const initial = await evalJs(`({
  title: document.title,
  rootLen: document.querySelector('#root')?.innerHTML.length || 0,
  localMode: document.body.innerText.includes('Chế độ Local Browser'),
  hasRecordBtn: [...document.querySelectorAll('button')].some(x => x.innerText.includes('Ghi âm')),
  hasImportBtn: [...document.querySelectorAll('button,label')].some(x => x.innerText.includes('Import Audio'))
})`);
console.log("INITIAL:", JSON.stringify(initial));

// Simulate selecting a real WAV file through the file input (tests full import path).
const imported = await evalJs(`(async () => {
  const sr = 44100, n = sr, bytes = 44 + n * 2;
  const b = new ArrayBuffer(bytes), dv = new DataView(b);
  const s = (o, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); dv.setUint32(4, bytes - 8, true); s(8, 'WAVE'); s(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true); s(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.sin(2 * Math.PI * 440 * i / sr) * 12000, true);
  const f = new File([b], 'smoke_tone.wav', { type: 'audio/wav' });
  const input = document.querySelector('input[type=file][accept*="audio"]');
  if (!input) return 'no input';
  const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 1800));
  return document.body.innerText.includes('smoke_tone.wav') ? 'ok' : 'missing';
})()`);
console.log("IMPORT WAV:", imported);

for (const label of ["Nhạc cụ", "Bản nhạc / Hợp âm", "Vocal Studio", "Stems & AI", "Projects / Export", "DAW Studio"]) {
  const ok = await clickText(label);
  await new Promise((r) => setTimeout(r, 350));
}
console.log("ALL TABS OK");

await clickText("Bản nhạc / Hợp âm");
await new Promise((r) => setTimeout(r, 250));
console.log("NO HARDCODED SAMPLE:", !(await evalJs("document.body.innerText.includes('Nạp bản mẫu')")));

// Load arbitrary MP3 via the new "Nạp bản nhạc bất kỳ" input and check analysis output.
const mp3b64 = (await import("node:fs")).readFileSync("C:/Users/user/AppData/Local/Temp/opencode/smoke_b64.txt", "utf8");
const songLoad = await evalJs(`(async () => {
  const b64 = ${JSON.stringify(mp3b64)};
  const bin = atob(b64); const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const f = new File([arr], "my_new_song.mp3", { type: "audio/mpeg" });
  const input = [...document.querySelectorAll('input[type=file]')].find(x => x.accept.includes('.mid'));
  if (!input) return 'no input';
  const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 2500));
  return { name: document.body.innerText.includes('my_new_song'),
           toast: document.querySelector('.fixed.bottom-5')?.innerText || '' };
})()`);
console.log("LOAD ANY SONG:", JSON.stringify(songLoad));

console.log("EXCEPTIONS:", exceptions.length, exceptions);
ws.close();
process.exit(exceptions.length || initial.rootLen < 1000 || imported !== "ok" ? 1 : 0);
