import config from "@b9g/eslint-config";

export default [
	...config,
	{
		// The script that builds the grammars prints what it did as its job.
		files: ["grammars/**"],
		rules: {"no-console": "off"},
	},
];
