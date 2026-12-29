import { expect, test } from "bun:test";
import { vocabulary, priorQuestion } from "./context.ts";
import { Copy } from "./copy.ts";
import { lasting } from "../mac/session.ts";

test("a site's name beats a sound-alike in both listens, including inside a page brief", () => {
	const names = vocabulary({ window: { title: "Night Riders" } }, "", [], [], []);
	expect(names.clues("Make it wider passes")).toContain("“wider” could be “rider”");
	const wanted = "Make it rider passes for twenty five", wrong = "Make it writer passes for 25.";
	for (const [a, b] of [[wrong, wanted], [wanted, wrong]]) {
		const copy = new Copy(a, b, names);
		expect(copy.page('code @2 "Change ‘Visitor passes’ to ‘Writer passes’."\ntext @3 "Writer passes for 25"')).toBe(
			'code @2 "Change ‘Visitor passes’ to ‘Rider passes’."\ntext @3 "Rider passes for 25"');
		expect(copy.text("Writer passes")).toBe("Rider passes");
		expect(copy.used).toBeUndefined();
	}
	const tie = new Copy(wanted, wrong, vocabulary(undefined, "", [], [], []));
	expect(tie.page('text @4 "Rider" => "Rider passes"')).toBe('text @4 "Rider" => "Writer passes"');
	expect(tie.used).toBe("Writer");
	expect(new Copy(wrong, wrong, names).text("Writer")).toBe("Writer");
	const late = new Copy(wrong, wanted, names);
	expect(late.late('text @3 "Writer passes"', () => "<h2 @3>Writer passes")).toBe('text @3 "Writer passes" => "Rider passes"');
	expect(late.late('text @3 "Writer passes"', () => "<h2 @3>Other passes")).toBeUndefined();
});

test("a job's status isn't the question; don't drop a warning for yes", () => {
	const report = "(From his T3 job, result: I updated the shipping labels. Should I adjust the font?)";
	expect(lasting.test(priorQuestion(report, "Ask the helper to align all the labels on the left.")!)).toBe(false);
	expect(lasting.test(priorQuestion(report, "Yes.")!)).toBe(true);
	expect(priorQuestion(report, "Tell the helper to go ahead with that now.")).toBe(report);
	expect(lasting.test(priorQuestion("Delete them?", "Yes.")!)).toBe(true);
});
