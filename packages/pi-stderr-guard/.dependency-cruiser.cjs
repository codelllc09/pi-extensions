/** Module discipline rules — pi-stderr-guard enforcement layer
 * Run: npm run check:arch (manual; pre-commit is privacy-only) */
module.exports = {
	forbidden: [
		{
			name: 'zero-runtime-deps',
			comment: 'Zero npm dependencies at runtime: only node: builtins and the @earendil-works host',
			severity: 'error',
			from: { path: '(^|/)stderr-guard\\.ts$' },
			to: { pathNot: '^(node:|child_process|fs|util|node_modules/@earendil-works)' },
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
