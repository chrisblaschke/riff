// Control.swift: look(window) is a single picture; look() is an array
// of displays. Never let a display or a different window through this bridge.
export function windowPictures(reply: Record<string, any>, id: number) {
	return reply.window?.id === id && reply.picture && reply.jpeg ? [reply] : [];
}
