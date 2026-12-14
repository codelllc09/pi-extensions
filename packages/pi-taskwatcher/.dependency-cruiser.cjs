/** 模块纪律规则 — pi-taskwatcher 强制层
 * 运行：npm run check:arch（手动；pre-commit 只跑隐私门禁）
 * 规则含义见根 AGENTS.md「共享规则」 */
const ENTRIES = '(^|/)(taskwatcher|autobg|wake)\\.ts$';
module.exports = {
	forbidden: [
		{
			name: 'entry-independence',
			comment:
				'taskwatcher / autobg / wake 三个入口互不依赖；共享逻辑抽独立文件（自环不存在，alternation 单条即可覆盖全部两两方向）',
			severity: 'error',
			from: { path: ENTRIES },
			to: { path: ENTRIES },
		},
		{
			name: 'zero-runtime-deps',
			comment: '入口运行时零 npm 依赖：只许 node: 内置、typebox、@earendil-works 宿主（依赖可能被提升到仓库根，故容忍 ../ 前缀）',
			severity: 'error',
			from: { path: ENTRIES },
			to: { pathNot: '^(node:|child_process|fs|fs/promises|os|path|stream|typebox|(\\.\\./)*node_modules/(typebox|@earendil-works))' },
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
