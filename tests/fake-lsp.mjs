let input = Buffer.alloc(0);
let text = "";
let loaded = false;
let uri = "";

function send(message) {
	const body = JSON.stringify({jsonrpc: "2.0", ...message});
	process.stdout.write(
		`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
	);
}

;
process.stdin.on("data", (chunk) => {
	input = Buffer.concat([input, chunk]);
	for (;;) {
		const end = input.indexOf("\r\n\r\n");
		if (end < 0) {
			return;
		}
		const length = Number(
			/Content-Length: (\d+)/.exec(input.toString("latin1", 0, end))[1],
		);
		if (input.length < end + 4 + length) {
			return;
		}
		const message = JSON.parse(
			input.toString("utf8", end + 4, end + 4 + length),
		);
		input = input.subarray(end + 4 + length);
		const {id, method, params} = message;
		if (method === "initialize") {
			send({
				id: 900,
				method: "workspace/configuration",
				params: {items: [{}, {}]},
			});
			send({id, result: {capabilities: {definitionProvider: true}}});
		} else if (method === "textDocument/didOpen") {
			text = params.textDocument.text;
			if (text === "slow") {
				send({
					method: "$/progress",
					params: {token: "t", value: {kind: "begin"}},
				});
				setTimeout(() => {
					loaded = true;
					send({
						method: "$/progress",
						params: {token: "t", value: {kind: "end"}},
					});
				}, 900);
			}
		} else if (method === "textDocument/didChange") {
			text = params.contentChanges[0].text;
			send({
				method: "textDocument/publishDiagnostics",
				params: {
					uri: params.textDocument.uri,
					diagnostics: [
						{
							severity: 1,
							message: text,
							range: {
								start: {line: 0, character: 1},
								end: {line: 0, character: 2},
							},
						},
					],
				},
			});
		} else if (
			[
				"textDocument/declaration",
				"textDocument/typeDefinition",
				"textDocument/implementation",
			].includes(method)
		) {
			const line = {
				"textDocument/declaration": 11,
				"textDocument/typeDefinition": 12,
				"textDocument/implementation": 13,
			}[method];
			send({
				id,
				result: [
					{
						uri: params.textDocument.uri,
						range: {start: {line, character: 0}, end: {line, character: 0}},
					},
				],
			});
		} else if (method === "textDocument/rename") {
			const other = new URL("other.x", params.textDocument.uri).href;
			const range = {
				start: {line: 0, character: 0},
				end: {line: 0, character: 3},
			};
			send({
				id,
				result: {
					documentChanges: [
						{
							textDocument: {uri: params.textDocument.uri, version: 1},
							edits: [{range, newText: params.newName}],
						},
						{
							textDocument: {uri: other, version: null},
							edits: [{range, newText: params.newName}],
						},
					],
				},
			});
		} else if (method === "textDocument/formatting") {
			send({
				id,
				result: [
					{
						range: {
							start: {line: 0, character: 0},
							end: {line: 0, character: 0},
						},
						newText: "// formatted\n",
					},
				],
			});
		} else if (method === "textDocument/rangeFormatting") {
			const at = params.range.start;
			send({
				id,
				result: [
					{
						range: {start: at, end: at},
						newText: `// lines ${params.range.start.line}-${params.range.end.line}\n`,
					},
				],
			});
		} else if (method === "textDocument/codeAction") {
			uri = params.textDocument.uri;
			const range = {
				start: {line: 0, character: 0},
				end: {line: 0, character: 0},
			};
			send({
				id,
				result: [
					{
						title: `Fix ${params.context.diagnostics.length}`,
						kind: "quickfix",
						isPreferred: true,
						edit: {changes: {[uri]: [{range, newText: "fixed "}]}},
					},
					{title: "Command", command: {command: "go", arguments: []}},
					{title: "Bare", command: "bare"},
					{title: "Resolve", data: 1},
					{title: "Disabled", disabled: {reason: "no"}},
				],
			});
		} else if (method === "workspace/executeCommand") {
			const range = {
				start: {line: 0, character: 0},
				end: {line: 0, character: 0},
			};
			send({
				id: 901,
				method: "workspace/applyEdit",
				params: {
					edit: {changes: {[uri]: [{range, newText: `${params.command} `}]}},
				},
			});
			setTimeout(() => send({id, result: null}), 20);
		} else if (method === "codeAction/resolve") {
			const range = {
				start: {line: 0, character: 0},
				end: {line: 0, character: 0},
			};
			send({
				id,
				result: {
					...params,
					edit: {changes: {[uri]: [{range, newText: "resolved "}]}},
				},
			});
		} else if (method === "textDocument/hover") {
			send({
				id,
				result: {contents: {kind: "markdown", value: "**bold** docs"}},
			});
		} else if (method === "textDocument/documentSymbol") {
			send({
				id,
				result: [
					{
						name: "outer",
						kind: 5,
						selectionRange: {start: {line: 1, character: 2}},
						children: [
							{
								name: "inner",
								kind: 6,
								selectionRange: {start: {line: 2, character: 4}},
							},
						],
					},
				],
			});
		} else if (method === "textDocument/references") {
			send({
				id,
				result: [
					{
						uri: params.textDocument.uri,
						range: {start: {line: 3, character: 1}},
					},
				],
			});
		} else if (method === "textDocument/definition") {
			const word = text.split("\n")[params.position.line];
			const uri = params.textDocument.uri;
			if (word === "slow") {
				send({
					id,
					result: {
						uri,
						range: {
							start: {line: loaded ? 7 : 0, character: 0},
							end: {line: 0, character: 0},
						},
					},
				});
			} else if (word === "error") {
				send({id, error: {code: 1, message: "it broke"}});
			} else if (word === "none") {
				send({id, result: null});
			} else if (word === "link") {
				send({
					id,
					result: [
						{
							// eslint-disable-next-line acrocase/acrocase
							targetUri: uri,
							targetRange: {start: {line: 9, character: 9}},
							targetSelectionRange: {
								start: {line: 2, character: 3},
								end: {line: 2, character: 4},
							},
						},
					],
				});
			} else if (word === "die") {
				process.exit(1);
			} else {
				send({
					id,
					result: {
						uri,
						range: {
							start: {
								line: text.split("\n").length,
								character: params.position.character,
							},
							end: {line: 0, character: 0},
						},
					},
				});
			}
		}
	}
});
