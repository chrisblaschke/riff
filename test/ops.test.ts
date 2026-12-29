import { expect, test } from "bun:test";
import { applyOps, blank, toHtml, type Change } from "../server/doc.ts";
import { parseOps } from "../server/ops.ts";

const page = applyOps(blank, parseOps(`css <<<
:root { --gap: 8px; }
h1 { font-size: 72px; }
@media (max-width: 600px) { h1 { font-size: 40px; } }
>>>
page <<<
<main><h1>Ship</h1><button><svg viewBox="0 0 4 4"><path d="M0 0"/></svg>Go</button></main>
>>>
`, true).ops, "1");

test("streams a page without ever showing a broken tag", () => {
	const raw = `page <<<\n<main><h1 class="big">Hello</h1><p cla`;
	const p = parseOps(raw, false);
	expect(applyOps(blank, p.ops, "1").body).toContain("Hello</h1>");
	expect(applyOps(blank, p.ops, "1").body).not.toContain("cla<");
});
test("ids stay put as a stream grows", () => {
	const a = applyOps(blank, parseOps("page <<<\n<a>1</a><b>2</b>", false).ops, "3"), b = applyOps(blank, parseOps("page <<<\n<a>1</a><b>2</b><i>3</i>\n>>>\n", true).ops, "3");
	expect(b.body.startsWith(a.body)).toBe(true);
});
test("css merges into the matching rule and reports old and new values", () => {
	const changes: Change[] = [], d = applyOps(page, parseOps("css h1 { font-size: 36px; color: red }\ntoken --gap 12px\n", true).ops, "2", changes);
	expect(d.css.match(/h1 \{/g)?.length).toBe(2); // base and @media
	expect(changes[0]).toEqual({ target: "h1", prop: "font-size", from: "72px", to: "36px" });
	expect(d.css).toContain("--gap: 12px");
	expect(d.css).toContain("40px");
});
test("text keeps the icon; move, remove and bad ids are safe", () => {
	const id = /<button data-r="([^"]+)"/.exec(page.body)![1], h1 = /<h1 data-r="([^"]+)"/.exec(page.body)![1];
	const d = applyOps(page, parseOps(`text @${id} "Start now"\nmove @${id} before @${h1}\nremove @nope\nattr @${h1} onclick="x"\n`, true).ops, "2");
	expect(d.body).toContain("viewBox");
	expect(d.body).toContain("Start now");
	expect(d.body.indexOf("<button")).toBeLessThan(d.body.indexOf("<h1"));
	expect(d.body).not.toContain("onclick");
	expect(toHtml(d)).not.toContain("data-r");
});
test("words change beside other tags, elements copy, and rules match however the browser spells them", () => {
	const doc = { title: "", fonts: [], css: "h1,h2:before{color:red}\n@media(max-width:760px){h1{color:blue}}", body: '<h1 data-r="1">Good morning<br data-r="2">at <em data-r="3">5.</em></h1>', tweaks: [] };
	const out = applyOps(doc, parseOps('text @1 "Good morning" => "Hello"\ncopy @1 after @1\ncss h1, h2::before { color: green }\ncss @media (max-width: 760px) { h1 { color: pink } }\n', true).ops, "9");
	expect(out.body).toContain('Hello<br data-r="2">at <em data-r="3">5.</em></h1><h1 data-r="9-');
	expect(out.css).not.toContain("red"); expect(out.css).not.toContain("blue"); expect(out.css.match(/@media/g)!.length).toBe(1);
});
test("a body may share its first or last line with the marks", () => {
	const html = '<p class="n">Hi <a href="/x">there</a></p>', ops = (raw: string, done = true) => parseOps(raw, done);
	for (const raw of [`replace @5 <<<${html}>>>`, `replace @5 <<<\n${html}\n>>>`, `replace @5 <<<${html}\n>>>`, `replace @5 <<<\n${html}>>>`])
		expect(ops(raw + "\nremove @6\n")).toMatchObject({ ops: [{ t: "replace", id: "5", html }, { t: "remove", id: "6" }], bad: [] });
	expect(ops("css <<<h1 { color: red }>>>\n").ops).toEqual([{ t: "css", css: "h1 { color: red }" }]);
	expect(ops(`insert @5 after <<<\n<ul>\n\n<li>a</li>\n</ul>\n>>>\n`).ops[0]).toMatchObject({ html: "<ul>\n\n<li>a</li>\n</ul>" });
	expect(ops(`insert @5 after <<<<p>a</p>\n<p>b`, false).ops[0]).toMatchObject({ t: "insert", html: expect.stringContaining("<p>a</p>") });
	expect(ops('text @5 "a <<< b"\n').ops).toEqual([{ t: "text", id: "5", text: "a <<< b" }]);
});
