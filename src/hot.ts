// Under bun --hot every module is loaded again when a source file
// changes, and the editor that is already running keeps its state but
// takes on the new code, as an image does in Smalltalk.

type Class = abstract new (...args: never[]) => object;

// Points each object reachable from the roots at the newly loaded class of
// the same name, and gives back the ones it moved. Only plain data and
// those classes are looked inside.
export function adopt(roots: object[], classes: Class[]): object[] {
	const named = new Map(
		classes.map((each) => [each.name, each.prototype as object]),
	);
	const seen = new Set<object>();
	const moved: object[] = [];
	const queue: unknown[] = [...roots];
	while (queue.length) {
		const value = queue.pop();
		if (typeof value !== "object" || value === null || seen.has(value)) {
			continue;
		}
		seen.add(value);
		const proto =
			Object.getPrototypeOf(value) as {constructor?: {name?: string}} | null;
		const made = proto?.constructor;
		const replacement = named.get(made?.name ?? "");
		if (replacement && proto !== Object.prototype) {
			Object.setPrototypeOf(value, replacement);
			moved.push(value);
		} else if (value instanceof Map) {
			queue.push(...value.values());
			continue;
		} else if (value instanceof Set) {
			queue.push(...value);
			continue;
		} else if (
			!Array.isArray(value) && proto !== null && proto !== Object.prototype
		) {
			continue;
		}
		for (const each of Object.values(value)) {
			if (typeof each === "object") {
				queue.push(each);
			}
		}
	}
	return moved;
}

// Gives a running object the fields its class has gained since it was
// made, and the same for each plain record it holds, which is how the
// editor keeps its state together.
export function fillFields(live: object, fresh: object): void {
	const plain = (value: unknown): value is Record<string, unknown> =>
		typeof value === "object" &&
		value !== null &&
		Object.getPrototypeOf(value) === Object.prototype;
	const mine = live as Record<string, unknown>;
	for (const [key, value] of Object.entries(fresh)) {
		if (!(key in live)) {
			mine[key] = value;
		} else if (plain(value) && plain(mine[key])) {
			fillFields(mine[key], value);
		}
	}
}
