// What the bridge in the page can tell the server about an element. All of it is a claim made by page code, so the server
// checks every file and position against the project before using it.
export type Spot = { file?: string; line?: number; col?: number; stack?: string; name?: string; cls?: string; /** How many elements on the page come from this very use. */ n?: number };
export type Rule = { selector: string; media: string; sheet: string; value: string; n: number };
export type Fact = {
	id: string; tag: string; cls: string; text: string; html: string; url: string;
	/** Its place among elements with the same tag and classes: [index, how many]. */
	nth: [number, number];
	at?: Spot; chain: Spot[]; parent?: Omit<Fact, "parent">;
};
/** Where a property's current value comes from, and so where a new one belongs. */
export type StyleFact = { how: "rule" | "inline" | "class" | "none"; rule?: Rule; tokens: string[]; from: string; home?: Spot };
/** One per operation, in order. `n` is how many elements on this page the change reaches. */
export type OpFact = { el?: Fact; ref?: Fact; style?: StyleFact; token?: Rule; from?: string; n: number; /** Set by the server when the code changed belongs to a component used in other places too. */ shared?: string; /** It's about something another change just added, which isn't in the code yet. */ after?: number };
