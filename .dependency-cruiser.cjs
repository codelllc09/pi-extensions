/** 模块纪律规则 — pi-session-topics 强制层
 * 运行：npm run check:arch（pre-commit 自动拦截）
 * 规则含义见 AGENTS.md「模块纪律」节 */
module.exports = {
	forbidden: [
		{
			name: 'zero-runtime-deps',
			comment: '扩展运行时零 npm 依赖：只许 node: 内置与 @earendil-works 宿主（pi-ai / pi-coding-agent）',
			severity: 'error',
			from: { path: '(^|/)session-title\\.ts$' },
			to: { pathNot: '^(node:|node_modules/@earendil-works)' },
		},
		{
			name: 'no-circular',
			comment: '禁止循环依赖（仅限本仓库代码，不管 node_modules 内部）',
			severity: 'error',
			from: { pathNot: 'node_modules' },
			to: { circular: true },
		},
	],
};
