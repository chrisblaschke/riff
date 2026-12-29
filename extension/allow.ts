document.querySelector("button")!.onclick = ask;
async function ask() {
	try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop()); }
	catch { document.querySelector("p")!.textContent = "Chrome is blocking it. Click the icon at the left of the address bar, allow the microphone, then try again."; return; }
	await chrome.runtime.sendMessage({ t: "allowed", token: location.hash.slice(1) });
}
void ask();
