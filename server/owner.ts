// Who Riff works for and where. Everything personal comes from the environment; see README.md.
import { homedir, hostname } from "node:os";

/** What the prompts call the person talking. */
export const OWNER = process.env.RIFF_OWNER || "the user";
/** The Mac's ssh name, for its tabs, history and photos. Without one those are left out. */
export const MAC = process.env.RIFF_MAC_HOST ?? "";
export const NO_MAC = "No Mac is set up for that. Its ssh name goes in RIFF_MAC_HOST.";
export const HOST = hostname();
/** Where Riff's own shell runs, and the T3 project its standing worker belongs to. */
export const ROOT = process.env.RIFF_WORKER_ROOT?.replace(/(?<=.)\/+$/, "") || homedir();
/** Where the browser reaches this server. */
export const URL_HERE = (process.env.RIFF_PUBLIC_URL || `http://localhost:${process.env.PORT ?? 18470}`).replace(/\/$/, "");
/** His T3 person id. On a T3 shared with other people, only threads he started count as his. */
export const PERSON = process.env.RIFF_T3_PERSON;
export const isOwner = (personId?: string) => !!PERSON && personId === PERSON;
export const isHis = (t: { startedBy?: { personId?: string } | null }) => !PERSON || !t.startedBy || t.startedBy.personId === PERSON;
/** Marks the owner's own words in a message to T3, and finds them again in its history. */
export const SAID = `${OWNER.toUpperCase()} SAID:`;
