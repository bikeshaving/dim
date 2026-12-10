import config from "@b9g/eslint-config";

export default [
	...config,
	// The project the demos are recorded in is written as most projects are.
	{ignores: ["demos/trails/**"]},
	{
		// The script that builds the grammars prints what it did as its job.
		files: ["grammars/**"],
		rules: {"no-console": "off"},
	},
];
