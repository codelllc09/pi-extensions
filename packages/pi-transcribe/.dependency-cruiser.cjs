/** 模块纪律规则 — pi-transcribe 强制层
 * 运行：npm run check:arch（手动；pre-commit 只跑隐私门禁）
 * 规则含义见根 AGENTS.md「共享规则」 */
module.exports = {
	forbidden: [
		{
			name: 'zero-runtime-deps',
			comment:
				'扩展运行时零 npm 依赖：仓库内任何模块（含入口 transcribe.ts）只许 node: 内置、typebox、@earendil-works/pi 宿主；' +
				'要引其他包必须先在 package.json 加 dependencies 并说明理由',
			severity: 'error',
			from: { pathNot: 'node_modules' },
			to: { pathNot: '^(node:|path|os|fs|child_process|typebox|node_modules/(typebox|@earendil-works))' },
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
