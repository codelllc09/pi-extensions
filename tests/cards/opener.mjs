// Preload only in the test child. Capture the real target, never open a desktop app.
import childProcess from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";

const spawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
	if (!/^(?:xdg-open|open|rundll32(?:\.exe)?)$/i.test(basename(command))) {
		return spawn(command, args, options);
	}
	appendFileSync(join(process.env.HOME, "opened"), JSON.stringify(args.at(-1)) + "\n");
	return spawn(process.execPath, ["--version"], { stdio: "ignore", windowsHide: true });
};
syncBuiltinESMExports();
