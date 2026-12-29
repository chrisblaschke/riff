// Runs in the extension's isolated world on sites Riff is turned on for. Page code can't reach any of it.
import { join, settled, disconnectSite } from "../client/bridge.ts";

const word = crypto.randomUUID(), box = document.createElement("riff-bar"), root = box.attachShadow({ mode: "closed" }), frame = document.createElement("iframe");
let port: MessagePort | undefined, togglePending = false, disabled = false;
chrome.runtime.onMessage.addListener((m, sender, reply) => {
	if (sender.id !== chrome.runtime.id || m?.t !== "toggleEditor" || m.origin !== location.origin || disabled) return;
	if (port) port.postMessage({ type: "toggleEditor" }); else togglePending = !togglePending;
	reply(true);
});
box.popover = "manual";
box.style.cssText = "all:initial;position:fixed;inset:auto auto 10px 50%;transform:translateX(-50%);width:min(960px,calc(100vw - 16px));display:block;pointer-events:none";
frame.style.cssText = "display:block;width:100%;height:92px;border:0;background:transparent;color-scheme:light;pointer-events:auto";
frame.title = "Riff"; frame.src = chrome.runtime.getURL("bar.html");
frame.onload = async () => {
	await chrome.runtime.sendMessage({ t: "word", word });
	const c = new MessageChannel();
	if (disabled) return;
	join(port = c.port1);
	if (togglePending) { port.postMessage({ type: "toggleEditor" }); togglePending = false; }
	c.port1.addEventListener("message", ({ data }) => { if (data.type === "away") { box.style.visibility = data.on ? "hidden" : "visible"; frame.style.pointerEvents = data.on ? "none" : "auto"; } else if (data.type === "size") frame.style.height = `${Math.min(innerHeight - 20, data.height)}px`; else if (data.type === "focus") { if (data.on) frame.focus(); else { frame.blur(); window.focus(); } } });
	frame.contentWindow!.postMessage({ riff: word }, new URL(frame.src).origin, [c.port2]);
};
root.append(frame);
let settledYet = false;
void settled.then(() => { if (disabled) return; settledYet = true; document.documentElement.append(box); box.showPopover(); });
// A dialog it had moved into may be thrown away by the page, and the bar with it.
const keep = setInterval(() => { if (settledYet && !box.isConnected) { document.documentElement.append(box); box.showPopover(); } }, 400);
chrome.storage.onChanged.addListener((changes, area) => {
	if (area !== "local" || !changes.on || (changes.on.newValue as string[] | undefined)?.includes(location.origin) || disabled) return;
	disabled = true; clearInterval(keep); box.remove(); disconnectSite();
});
