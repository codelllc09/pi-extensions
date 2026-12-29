// Keep the live session untouched. Only the new Pi can confirm that its tab is ready.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect, createServer } from "node:net";
import { getAgentDir, SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { piCommand, tabCommand, terminal } from "./terminal.ts";

export function tabOption(ctx: ExtensionContext) {
	const target = terminal(process.env);
	const session = ctx.sessionManager;
	const source = session.getSessionFile();
	if (!target || !source || !existsSync(source)) return;
	const cwd = ctx.cwd;
	const dir = session.getSessionDir();
	const command = piCommand(process.argv, cwd, getAgentDir(), dir);
	if (!command) return;
	const argv = tabCommand(target, cwd, [...command, "--session"], process.env);
	if (!argv) return;
	return {
		name: target.name,
		async open(end: string, signal: AbortSignal) {
			signal.throwIfAborted();
			const { file, id } = saveFork(source, session.getSessionId(), dir, cwd, end);
			try {
				await launch([...argv, file], id, signal);
			} catch (error) {
				const message = error instanceof Error ? error.message : "Launch failed.";
				const hint = target.name === "Kitty" ? " Check Kitty launch permissions."
					: target.name === "Ghostty" ? " Check Ghostty single-instance mode and D-Bus." : "";
				throw new Error(target.name + " · " + message + hint + " Saved fork " + id + " is available in /resume.");
			}
		},
	};
}

// createBranchedSession replaces its receiver. Use a second manager like Pi's fork.
export function saveFork(source: string, expectedId: string, dir: string, cwd: string, end: string) {
	if (!existsSync(source)) throw new Error("Source session missing.");
	const copy = SessionManager.open(source, dir, cwd);
	if (copy.getSessionId() !== expectedId) throw new Error("Source session changed.");
	const file = copy.createBranchedSession(end);
	if (!file) throw new Error("Could not save the fork.");
	return { file, id: copy.getSessionId() };
}

// One short-lived pipe per fresh session ID. Linux abstract sockets leave no files behind.
function channel(id: string) {
	return (process.platform === "win32" ? "\\\\.\\pipe\\" : "\0") + "pi-reply-actions-" + id;
}

export function confirmTab(id: string, onConfirmed?: () => void) {
	if ((process.platform !== "win32" && process.platform !== "linux") || !/^[a-f0-9-]{36}$/i.test(id)) return;
	// Ordinary forks and later resumes have no waiting launcher.
	const socket = connect(channel(id));
	socket.once("error", () => {}).once("connect", () => {
		socket.end();
		onConfirmed?.();
	});
	socket.unref();
}

export function launch([program, ...args]: string[], id: string, signal: AbortSignal, timeout = 15000) {
	return new Promise<void>((resolve, reject) => {
		signal.throwIfAborted();
		const server = createServer(socket => {
			socket.on("error", () => {});
			socket.end();
			finish();
		});
		const abort = () => finish(new Error("Session closed."));
		const timer = setTimeout(() => finish(new Error("Pi did not confirm startup.")), timeout);
		let done = false;
		function finish(error?: Error) {
			if (done) return;
			done = true;
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			server.close();
			if (error) reject(error);
			else resolve();
		}
		signal.addEventListener("abort", abort, { once: true });
		server.once("error", () => finish(new Error("Cannot listen for Pi startup.")));
		server.listen(channel(id), () => {
			if (done) return;
			try {
				const child = spawn(program, args, { stdio: "ignore", windowsHide: true });
				child.once("error", () => finish(new Error("Could not start " + program + ".")));
				child.once("exit", code => {
					if (code !== 0) finish(new Error("Tab request failed."));
				});
				child.unref();
			} catch {
				finish(new Error("Could not request a tab."));
			}
		});
	});
}
