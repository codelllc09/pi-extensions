/** Module discipline rules — pi-write-guard enforcement layer
 * Run: npm run check:arch (manual; pre-commit is privacy-only) */
module.exports = {
	forbidden: [
		{
			name: 'zero-runtime-deps',
			comment: 'Zero npm dependencies at runtime: only node: builtins and the @earendil-works host',
			severity: 'error',
			from: { path: '(^|/)write-guard\\.ts$' },
			to: { pathNot: '^(node:|child_process|fs|util|path|os|url$|(\\.\\./)*node_modules/@earendil-works/pi-coding-agent/)' },
		},
		{
			name: 'no-circular',
			comment: 'No circular dependencies (repository code only)',
			severity: 'error',
			from: { pathNot: 'node_modules' },
			to: { circular: true },
		},
	],
};
