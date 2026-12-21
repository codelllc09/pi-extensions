/** Check the effective platform's access controls on newly created audio data. */
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { expect } from "vitest";

export function expectPrivate(path: string) {
	const stat = statSync(path);
	if (process.platform !== "win32") {
		expect(stat.mode & 0o777).toBe(stat.isDirectory() ? 0o700 : 0o600);
		return;
	}
	// Use .NET directly so a parent PowerShell 7 module path cannot affect Windows PowerShell.
	const type = stat.isDirectory() ? "Directory" : "File";
	const result = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", [
		"$ErrorActionPreference = 'Stop'",
		`$acl = [IO.${type}]::GetAccessControl($env:TEST_PRIVATE_PATH)`,
		"$rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])",
		"$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
		"$acl.AreAccessRulesProtected",
		"$rules.Count",
		"$rules[0].IdentityReference -eq $user",
		"$rules[0].AccessControlType.ToString()",
		"$rules[0].FileSystemRights.ToString()",
		"$rules[0].InheritanceFlags.ToString()",
	].join("\n")], { encoding: "utf8", env: { ...process.env, TEST_PRIVATE_PATH: path } });
	expect(result.trim().split(/\r?\n/)).toEqual([
		"True", "1", "True", "Allow", "FullControl", stat.isDirectory() ? "ContainerInherit, ObjectInherit" : "None",
	]);
}
