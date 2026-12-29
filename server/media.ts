// His own photos and clips: finding them on his Mac by where they are and who sent them, and making a copy fit for a web page.
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { run } from "./apps/project.ts";
import { MAC, quoted } from "./mac/warm.ts";
import { NO_MAC } from "./owner.ts";

export type Wanted = { from?: string; who?: string; kind?: string; when?: string; skip?: number };
type Found = { path: string; from: string; name: string; who: string; at: string; clip: boolean; secs?: number };
export type Ready = { file: string; bytes: Uint8Array; clip: boolean; width: number; height: number };

// Runs on the Mac with the Python that's there. Reads only, and sends back at most twelve small pictures.
const FIND = `
import json, os, re, sqlite3, subprocess, sys, tempfile, base64, glob, time
from concurrent.futures import ThreadPoolExecutor
q = json.loads(sys.argv[1]); H = os.path.expanduser("~"); APPLE = 978307200
src, who, kind, when, skip = (str(q.get(k) or "").strip().lower() for k in ("from", "who", "kind", "when", "skip"))
PIC, VID = (".jpg", ".jpeg", ".png", ".heic", ".webp", ".gif", ".avif", ".svg", ".tif", ".tiff"), (".mov", ".mp4", ".m4v", ".webm")
def db(p): return sqlite3.connect("file:" + p.replace("?", "%3f") + "?mode=ro", uri=True, timeout=3)
def day(t): return time.strftime("%Y-%m-%d %H:%M", time.localtime(t))
out = []
def messages():
	names = {}
	for p in glob.glob(H + "/Library/Application Support/AddressBook/Sources/*/AddressBook-v22.abcddb") + [H + "/Library/Application Support/AddressBook/AddressBook-v22.abcddb"]:
		try:
			for f, l, o, n in db(p).execute("select r.ZFIRSTNAME, r.ZLASTNAME, r.ZORGANIZATION, p.ZFULLNUMBER from ZABCDRECORD r join ZABCDPHONENUMBER p on p.ZOWNER = r.Z_PK"): names[re.sub(r"\\D", "", n or "")[-10:]] = " ".join(x for x in (f, l) if x) or o or ""
			for f, l, o, n in db(p).execute("select r.ZFIRSTNAME, r.ZLASTNAME, r.ZORGANIZATION, e.ZADDRESS from ZABCDRECORD r join ZABCDEMAILADDRESS e on e.ZOWNER = r.Z_PK"): names[(n or "").lower()] = " ".join(x for x in (f, l) if x) or o or ""
		except sqlite3.Error: pass
	named = lambda h: names.get((h or "").lower()) or names.get(re.sub(r"\\D", "", h or "")[-10:]) or h or ""
	c = db(H + "/Library/Messages/chat.db")
	for path, name, mime, at, mine, handle, chat, title in c.execute("""select a.filename, a.transfer_name, a.mime_type, m.date, m.is_from_me, h.id, c.chat_identifier, c.display_name from message m
		join message_attachment_join j on j.message_id = m.ROWID join attachment a on a.ROWID = j.attachment_id left join handle h on h.ROWID = m.handle_id
		left join chat_message_join cj on cj.message_id = m.ROWID left join chat c on c.ROWID = cj.chat_id
		where (a.mime_type like 'image/%' or a.mime_type like 'video/%') and a.is_sticker = 0 and a.filename is not null order by m.date desc limit 6000"""):
		by = named(handle); to = title or named(chat)
		out.append(dict(path=os.path.expanduser(path), name=name or "", who=("you, to " + to) if mine else by + (" in " + title if title else ""), at=at / 1e9 + APPLE, clip=mime.startswith("video"), **{"from": "Messages"}))
def library():
	L = H + "/Pictures/Photos Library.photoslibrary"
	for u, d, f, k, s, at, name in db(L + "/database/Photos.sqlite").execute("select a.ZUUID, a.ZDIRECTORY, a.ZFILENAME, a.ZKIND, a.ZDURATION, a.ZDATECREATED, x.ZORIGINALFILENAME from ZASSET a left join ZADDITIONALASSETATTRIBUTES x on x.ZASSET = a.Z_PK where a.ZTRASHEDSTATE = 0 and a.ZHIDDEN = 0 order by a.ZDATECREATED desc limit 25000"):
		out.append(dict(path=f"{L}/originals/{d}/{f}", name=name or f, who="", at=(at or 0) + APPLE, clip=k == 1, secs=round(s or 0), thumb=f"{L}/resources/derivatives/masters/{d}/{u}_4_5005_c.jpeg", **{"from": "Photos"}))
def folder(label, top):
	for base, dirs, files in os.walk(top):
		dirs[:] = [d for d in dirs if not d.startswith(".") and "." not in d and d != "node_modules"] if base.count("/") < top.count("/") + 2 else []
		for f in files:
			if f.lower().endswith(PIC + VID) and not f.startswith("."):
				p = os.path.join(base, f)
				try: out.append(dict(path=p, name=os.path.relpath(p, top), who="", at=os.stat(p).st_birthtime if label != "Screenshots" else os.stat(p).st_mtime, clip=f.lower().endswith(VID), **{"from": label}))
				except OSError: pass
places = dict(messages=messages, photos=library, downloads=lambda: folder("Downloads", H + "/Downloads"), desktop=lambda: folder("Desktop", H + "/Desktop"), movies=lambda: folder("Movies", H + "/Movies"), screenshots=lambda: folder("Screenshots", H + "/Pictures/Screenshots"))
why = []
for k, run in places.items():
	if src and k != src: continue
	try: run()
	except Exception as e: why.append(k + ": " + str(e)[:100])
def fits(x):
	if kind == "photo" and x["clip"] or kind == "clip" and not x["clip"]: return False
	if when and not day(x["at"]).startswith(when): return False
	hay = (x["who"] + " " + x["name"]).lower()
	return all(w in hay for w in who.split())
out = sorted((x for x in out if fits(x)), key=lambda x: -x["at"])
seen, pick, at = set(), [], int(skip or 0)
for x in out:
	try: key = (os.path.getsize(x["path"]), x["clip"])
	except OSError: continue
	if key in seen: continue
	seen.add(key)
	if len(seen) <= at: continue
	pick.append(x)
	if len(pick) == 12: break
tmp = tempfile.mkdtemp()
def small(a):
	i, x = a; to = f"{tmp}/{i}.jpg"
	try:
		src = x.pop("thumb", "")
		if not os.path.exists(src): src = x["path"]
		if src == x["path"] and x["clip"]:
			own = f"{tmp}/{i}"; os.mkdir(own)
			subprocess.run(["qlmanage", "-t", "-s", "360", "-o", own, src], capture_output=True, timeout=8); src = f"{own}/{os.path.basename(src)}.png"
		subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "60", "-Z", "360", src, "--out", to], capture_output=True, timeout=8)
		x["small"] = base64.b64encode(open(to, "rb").read()).decode()
	except Exception: x["small"] = ""
	x["at"] = day(x["at"]); return x
with ThreadPoolExecutor(6) as pool: pick = list(pool.map(small, enumerate(pick)))
subprocess.run(["rm", "-rf", tmp]); print(json.dumps(dict(pick=pick, all=len(out), why=why)))
`;

async function sh(cmd: string[], input?: Uint8Array | string, signal?: AbortSignal) {
	const p = Bun.spawn(cmd, { stdin: input === undefined ? "ignore" : new Blob([input as BlobPart]), stdout: "pipe", stderr: "pipe" }), kill = () => p.kill("SIGKILL");
	signal?.addEventListener("abort", kill, { once: true });
	try {
		const [out, err, code] = await Promise.all([new Response(p.stdout).bytes(), new Response(p.stderr).text(), p.exited]);
		signal?.throwIfAborted();
		if (code) throw new Error(err.trim().split("\n").at(-1)?.slice(0, 200) || `${cmd[0]} failed`);
		return out;
	} finally { signal?.removeEventListener("abort", kill); }
}
const ssh = (command: string, input?: string, signal?: AbortSignal) => MAC ? sh(["ssh", "-o", "ConnectTimeout=5", "-o", "BatchMode=yes", MAC, command], input, signal) : Promise.reject(new Error(NO_MAC));

const shown = new Map<string, Found>();
let count = 0;
/** The newest that fit, as one numbered picture to choose from. Their ids keep working until the server restarts. */
export async function findMedia(q: Wanted, signal: AbortSignal): Promise<{ list: string; sheet?: string }> {
	const r = JSON.parse(new TextDecoder().decode(await ssh(`/usr/bin/python3 - ${quoted(JSON.stringify(q))}`, FIND, signal))) as { pick: (Found & { small: string })[]; all: number; why: string[] };
	const note = r.why.length ? ` Couldn't look in ${r.why.join("; ")}.` : "";
	if (!r.pick.length) return { list: `Nothing fits.${note}` };
	const dir = await mkdtemp(join(tmpdir(), "riff-media-"));
	try {
		const made = await Promise.all(r.pick.map(async ({ small, ...m }) => {
			const id = `m${++count}`, file = join(dir, `${id}.jpg`);
			shown.set(id, m);
			if (small) await Bun.write(file, Buffer.from(small, "base64")); else await sh(["convert", "-size", "300x300", "xc:#888", file]);
			return { id, file, line: `photo:${id} ${m.clip ? `clip${m.secs ? ` ${m.secs}s` : ""}` : "photo"}, ${m.from}${m.who ? `, ${m.who}` : ""}, ${m.at}, ${m.name.slice(0, 80)}` };
		}));
		const sheet = await sh(["montage", ...made.flatMap(m => ["-label", m.id, m.file]), "-auto-orient", "-tile", "4x", "-geometry", "300x300+6+6", "-pointsize", "22", "-background", "white", "jpg:-"], undefined, signal);
		return { list: `${made.map(m => m.line).join("\n")}\n${r.all} fit in all, newest first.${note}`, sheet: `data:image/jpeg;base64,${Buffer.from(sheet).toString("base64")}` };
	} finally { void rm(dir, { recursive: true, force: true }); }
}

/** A copy a page can load quickly: turned upright, no bigger than needed, and without the place and camera details phones put in. */
export async function forWeb(bytes: Uint8Array, name: string, signal?: AbortSignal): Promise<Ready> {
	const ext = extname(name).toLowerCase(), clip = /^\.(mov|mp4|m4v|webm)$/.test(ext), dir = await mkdtemp(join(tmpdir(), "riff-media-"));
	try {
		const from = join(dir, "in" + (ext || ".jpg")), kind = clip ? ".mp4" : ext === ".svg" || ext === ".gif" ? ext : ".webp", to = join(dir, "out" + kind);
		await Bun.write(from, bytes);
		const encode = (...video: string[]) => sh(["ffmpeg", "-v", "error", "-y", "-i", from, "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale='if(gt(iw,ih),trunc(min(1280,iw)/2)*2,-2)':'if(gt(iw,ih),-2,trunc(min(1280,ih)/2)*2)',format=yuv420p", "-c:v", ...video, "-c:a", "aac", "-b:a", "128k", "-map_metadata", "-1", "-movflags", "+faststart", to], undefined, signal);
		if (clip) await encode("h264_nvenc", "-preset", "p5", "-cq", "28").catch(e => { signal?.throwIfAborted(); return encode("libx264", "-preset", "veryfast", "-crf", "25"); });
		else if (kind === ".svg" || kind === ".gif") await Bun.write(to, bytes);
		else await sh(["convert", from + "[0]", "-auto-orient", "-resize", "2000x2000>", "-strip", "-quality", "82", to], undefined, signal);
		const size = kind === ".svg" ? "0,0" : new TextDecoder().decode(await sh(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", to]).catch(() => new Uint8Array())), [width = 0, height = 0] = size.trim().split(",").map(Number);
		const out = await Bun.file(to).bytes(), plain = name.replace(/^.*\//, "").replace(/\.[^.]*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || (clip ? "clip" : "photo");
		return { file: `${plain}-${createHash("sha256").update(out).digest("hex").slice(0, 8)}${kind}`, bytes: out, clip, width, height };
	} finally { void rm(dir, { recursive: true, force: true }); }
}
/** Bring over the ones an edit uses, and write their real addresses into it. */
export async function placeMedia(ops: string, put: (m: Ready) => Promise<string>, signal: AbortSignal): Promise<string> {
	for (const id of new Set([...ops.matchAll(/photo:(m\d+)\b/g)].map(m => m[1]))) {
		const m = shown.get(id);
		if (!m) throw new Error(`There's no ${id}. Use the photos tool first.`);
		// Phone photos are HEIC, which only the Mac can read well.
		const heic = /\.(heic|heif|avif|tiff?)$/i.test(m.path), tmp = `/tmp/riff-${crypto.randomUUID()}.jpg`;
		const bytes = await ssh(heic ? `sips -s format jpeg -Z 2400 ${quoted(m.path)} --out ${tmp} >/dev/null && cat ${tmp}; c=$?; rm -f ${tmp}; exit $c` : `cat ${quoted(m.path)}`, undefined, signal);
		const url = await put(await forWeb(bytes, heic ? m.name.replace(/\.[^.]*$/, ".jpg") : /\.\w+$/.test(m.name) ? m.name : m.path, signal));
		ops = ops.replaceAll(new RegExp(`photo:${id}\\b`, "g"), url);
	}
	return ops;
}

/** Where a project keeps the pictures its pages load by address, and that address. A new folder only when it has none. */
export async function putMedia(root: string, m: Ready): Promise<string> {
	const has = async (p: string) => (await stat(join(root, p)).catch(() => undefined))?.isDirectory(), top = await has("public") ? "public" : await has("static") ? "static" : "";
	const dirs = (await readdir(join(root, top), { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
	let dir = "photos";
	// One that git leaves out holds files made by a build, or too big to publish.
	for (const d of ["photos", "images", "img", "media", "assets"]) if (dirs.includes(d) && (await run(root, ["git", "check-ignore", "-q", join(top, d, m.file)])).code !== 0) { dir = d; break; }
	await mkdir(join(root, top, dir), { recursive: true });
	await Bun.write(join(root, top, dir, m.file), m.bytes);
	return `/${dir}/${m.file}`;
}
