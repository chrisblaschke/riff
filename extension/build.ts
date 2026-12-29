// Builds the extension. `bun run extension` writes it to extension/dist; Riff's server hands the same files out as a tar.
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { URL_HERE } from "../server/owner.ts";

const here = import.meta.dir, client = here + "/../client";
/** Chrome derives the extension's ID from this public key, so the server can name the one extension it trusts. The private half was thrown away. */
export const KEY = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA7I9FpG41zdvZuyqkyaE7GRhPGYY5F0q4iP2MZizek1/bUJilpK1azHz0O8Bqj4T5WJ0an0QaqlWzyb8ayO+dcr1GDsUgHZtfDuBHFRm7kNyxkKDbg1l+tf42n2TQQKjz9JasB75AN8W8gfelAjX41MBmKreAoFtA+hzRa+Hq1raQOOx78uV2OfZq48foNvV0LdgRXSsa2dFwZ8eT9ajiPMI/8XottGIA3XYSoOumL+sV0DvYXxE/ehEfYEBAsrrgJ5jE9jxtBkGLYSbsHnMpySSUrYnEQNCbh69KhdvJ28400O2/bM42kegjoP/TO3CLnx2MCPaX/8Yv69DHMmihlQIDAQAB";
export const ID = [...createHash("sha256").update(Buffer.from(KEY, "base64")).digest("hex").slice(0, 32)].map(c => "abcdefghijklmnop"[parseInt(c, 16)]).join("");

const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="studio.css"></head><body>${body}</body></html>`;
export async function build() {
	const names = ["page", "hook", "sw", "ear", "allow", "list"].map(n => `${here}/${n}.ts`), make = async (tag: string) => {
		const files: Record<string, string> = {};
		for (const entry of [...names, client + "/studio.ts"]) {
			const b = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife", minify: { whitespace: true, syntax: true }, define: { BUILD: JSON.stringify(tag), SERVER: JSON.stringify(URL_HERE) } });
			if (!b.success) throw new AggregateError(b.logs, "extension build failed");
			files[entry.split("/").at(-1)!.replace(".ts", ".js")] = await b.outputs[0].text();
		}
		return files;
	};
	const text = (f: string) => Bun.file(f).text(), files = await make("@build@");
	files["bar.html"] = (await text(client + "/index.html")).replace(/href="\/studio.css"/, 'href="studio.css"').replace(/<script type="module" src="\/studio.js">/, '<script defer src="studio.js">');
	files["studio.css"] = await text(client + "/studio.css"); files["mic.js"] = await text(client + "/mic.js");
	files["ear.html"] = shell("Riff microphone", '<script src="ear.js"></script>');
	files["allow.html"] = shell("Let Riff hear you", '<main style="max-width:420px;margin:20vh auto;padding:24px;display:grid;gap:16px"><h1 style="font-size:28px">Let Riff hear you</h1><p>Choose “Allow while visiting the site”. Chrome asks once, for every site you use Riff on.</p><button class="quiet" style="background:var(--live);color:#1b1a18;justify-self:start;font-weight:600">Allow the microphone</button></main><script src="allow.js"></script>');
	files["manifest.json"] = JSON.stringify({ ...JSON.parse(await text(here + "/manifest.json")), key: KEY }, null, 2);
	const tag = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12);
	for (const f in files) files[f] = files[f].replaceAll("@build@", tag);
	files["build.json"] = JSON.stringify({ build: tag });
	return { files, build: tag };
}
if (import.meta.main) {
	const out = process.argv[2] ?? here + "/dist", { files, build: tag } = await build();
	await rm(out, { recursive: true, force: true });
	for (const f in files) await Bun.write(`${out}/${f}`, files[f]);
	console.log(`${out} ${tag}, extension ${ID}`);
}
