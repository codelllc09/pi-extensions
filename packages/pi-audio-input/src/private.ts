/** Restrict new audio directories and settings files before writing sensitive data. */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function privateDirectory(prefix: string) {
	const directory = mkdtempSync(prefix);
	try {
		if (process.platform === "win32") restrict(directory, true);
		return directory;
	} catch (error) {
		rmdirSync(directory);
		throw error;
	}
}

export function replacePrivateFile(path: string, text: string) {
	const temporary = path + "." + randomUUID();
	const fd = openSync(temporary, "wx", 0o600);
	try {
		try {
			if (process.platform === "win32") restrict(temporary, false);
			writeFileSync(fd, text);
		} finally {
			closeSync(fd);
		}
		renameSync(temporary, path);
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
}

export function windowsTool(name: string) {
	return join(process.env.SystemRoot!, "System32", name + ".exe");
}

function restrict(path: string, directory: boolean) {
	// Build a protected ACL from scratch. Removing inheritance alone can leave explicit grants.
	const type = directory ? "Directory" : "File";
	const inherit = directory ? "ContainerInherit, ObjectInherit" : "None";
	const script = [
		"$ErrorActionPreference = 'Stop'",
		"$user = [Security.Principal.WindowsIdentity]::GetCurrent().User",
		`$acl = [Security.AccessControl.${type}Security]::new()`,
		"$acl.SetAccessRuleProtection($true, $false)",
		`$rule = [Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', '${inherit}', 'None', 'Allow')`,
		"$acl.AddAccessRule($rule)",
		`[IO.${type}]::SetAccessControl($env:PI_PRIVATE_PATH, $acl)`,
		// Refuse to write on a volume that silently ignores Windows ACLs.
		`$saved = [IO.${type}]::GetAccessControl($env:PI_PRIVATE_PATH)`,
		"$rules = $saved.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])",
		"if (!$saved.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $user " +
			"-or $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl' " +
			"-or $rules[0].InheritanceFlags -ne $rule.InheritanceFlags) { exit 1 }",
	].join("\n");
	const powershell = windowsTool("WindowsPowerShell/v1.0/powershell");
	const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
		env: { ...process.env, PI_PRIVATE_PATH: path }, windowsHide: true, timeout: 5000, stdio: "ignore",
	});
	if (result.status !== 0) throw new Error("Cannot restrict audio data access to the current Windows user.");
}
