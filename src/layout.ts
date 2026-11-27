export function insertWindow(
	node: Layout,
	target: number,
	id: number,
	split: "row" | "column",
	after = false,
): Layout {
	if ("window" in node) {
		return node.window === target
			? {split, children: after ? [node, {window: id}] : [{window: id}, node]}
			: node;
	}
	const index = node.children.findIndex(
		(child) => "window" in child && child.window === target,
	);
	if (index >= 0 && node.split === split) {
		node.children.splice(after ? index + 1 : index, 0, {window: id});
		return node;
	}
	node.children = node.children.map((child) =>
		insertWindow(child, target, id, split, after));
	return node;
}

export function removeWindow(node: Layout, id: number): Layout | undefined {
	if ("window" in node) {
		return node.window === id ? undefined : node;
	}
	const children = node.children
		.map((child) => removeWindow(child, id))
		.filter((child): child is Layout => child !== undefined)
		.flatMap((child) =>
			("split" in child && child.split === node.split
				? child.children
				: [child]));
	if (children.length === 1) {
		return children[0];
	}
	node.children = children;
	return node;
}

export type Split = {
	split: "row" | "column";
	children: Layout[];
	weights?: number[];
	room?: number;
};
export type Layout = {window: number} | Split;

export function shares(weights: number[], room: number, min: number): number[] {
	const floor = Math.min(min, Math.floor(room / weights.length));
	const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
	const exact = weights.map((weight) => (room * weight) / total);
	const sizes = exact.map((value) => Math.max(floor, Math.floor(value)));
	let left = room - sizes.reduce((sum, size) => sum + size, 0);
	const order = exact
		.map((value, index) => ({index, rest: value - Math.floor(value)}))
		.sort((a, b) => b.rest - a.rest || a.index - b.index);
	for (let i = 0; left > 0; i = (i + 1) % order.length) {
		sizes[order[i].index]++;
		left--;
	}
	while (left < 0) {
		const big = sizes.indexOf(Math.max(...sizes));
		if (sizes[big] <= floor) {
			break;
		}
		sizes[big]--;
		left++;
	}
	return sizes;
}

export function equalize(node: Layout): void {
	if ("split" in node) {
		node.weights = undefined;
		node.children.forEach(equalize);
	}
}
