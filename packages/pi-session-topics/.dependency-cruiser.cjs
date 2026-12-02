/** 模块纪律规则 — pi-session-topics 强制层
 * 运行：npm run check:arch（手动；pre-commit 只跑隐私门禁）
 * 规则含义见根 AGENTS.md「共享规则」 */
module.exports = {
	forbidden: [
		{
			name: 'zero-runtime-deps',
			comment: '扩展运行时零 npm 依赖：只许 node: 内置与 @earendil-works 宿主（pi-ai / pi-coding-agent；依赖可能被提升到仓库根，故容忍 ../ 前缀）',
			severity: 'error',
			from: { path: '(^|/)session-title\\.ts$' },
			to: { pathNot: '^(node:|(\\.\\./)*node_modules/@earendil-works)' },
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
