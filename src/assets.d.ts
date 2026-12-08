// A file imported with {type: "file"} is the path of the file.
declare module "*.br" {
	const path: string;
	export default path;
}

declare module "*.md" {
	const path: string;
	export default path;
}

declare module "*.wasm" {
	const path: string;
	export default path;
}
