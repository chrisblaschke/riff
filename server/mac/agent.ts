import { audio, text } from "../astra.ts";
import { interpret } from "../t3/intent.ts";
import { launchMode } from "../t3/session.ts";
import { directory, env, match, ref } from "../t3/threads.ts";
import type { Input } from "./plan.ts";

// As in the studio, re-check ONLY the actual final input. No model-generated
// transcript, control descriptions, options, audio or images go to T3.
export async function handOff({ typed, audio: pcm }: Input, signal: AbortSignal) {
	const i = await interpret(pcm ? audio(pcm) : text(typed!), "none", signal);
	signal.throwIfAborted();
	if (!["send", "launch"].includes(i.action) || !i.message || !i.target) return "Please name the T3 thread or project and its task.";
	const { choices, confirm } = match(await directory.list(i.action === "launch", i.target), i.target);
	signal.throwIfAborted();
	if (confirm || choices.length !== 1) return "I couldn't identify a single T3 destination. Use its full name.";
	const target = choices[0], message = i.message, clientRequestId = crypto.randomUUID();
	if (i.action === "launch" && !("threadId" in target)) {
		await directory.t3.call("t3_thread_launch", { ...env(target), projectId: target.projectId, message, clientRequestId,
			title: i.title || message.slice(0, 80), generateTitle: false, ...launchMode(i).settings });
	} else if (i.action === "send" && "threadId" in target) {
		await directory.t3.call("t3_thread_send", { ...ref(target), mode: "auto", message, clientRequestId });
	} else return "Check the destination in T3.";
	return "I passed that to T3.";
}
