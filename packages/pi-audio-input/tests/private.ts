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
	const result = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", [
		"$ErrorActionPreference = 'Stop'",
		"$acl = Get-Acl -LiteralPath $env:TEST_PRIVATE_PATH",
		"$rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])",
		"$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
		"$acl.AreAccessRulesProtected -and $rules.Count -eq 1 -and $rules[0].IdentityReference -eq $user " +
			"-and $rules[0].AccessControlType -eq 'Allow' -and $rules[0].FileSystemRights -eq 'FullControl' " +
			"-and (!(Test-Path -LiteralPath $env:TEST_PRIVATE_PATH -PathType Container) -or $rules[0].InheritanceFlags -eq 'ContainerInherit, ObjectInherit')",
	].join("\n")], { encoding: "utf8", env: { ...process.env, TEST_PRIVATE_PATH: path } });
	expect(result.trim()).toBe("True");
}
