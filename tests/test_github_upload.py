"""Exercise the publisher with real Git and a local GitHub CLI stand-in.

No GitHub account, browser login, or network push is used by these tests.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
POWERSHELL = shutil.which("powershell.exe")


@unittest.skipUnless(POWERSHELL and shutil.which("git"), "Windows PowerShell and Git required")
class GitHubUploadTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="smartprint upload ")
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.project = self.base / "project with spaces"
        (self.project / "scripts").mkdir(parents=True)
        shutil.copy2(ROOT / "scripts/upload_to_github.ps1", self.project / "scripts")
        shutil.copy2(ROOT / ".gitignore", self.project)
        shutil.copy2(ROOT / ".gitattributes", self.project)
        (self.project / "README.md").write_text("# Test project\n", encoding="utf-8")
        (self.project / ".env").write_text("EXAMPLE_SECRET=must-stay-local\n")
        self.remote = self.base / "remote.git"
        self.env = dict(os.environ)
        self.env.update({
            "GIT_CONFIG_GLOBAL": str(self.base / "global.gitconfig"),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
            "TEST_GH_LOG": str(self.base / "gh.log"),
            "TEST_GH_STATE": str(self.base / "created"),
            "TEST_GH_SIGNED_IN": "1",
            "TEST_GH_PUBLIC": "0",
        })
        for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
            self.env.pop(key, None)
        self.git("init", "--bare", str(self.remote), cwd=self.base)
        self.git("config", "--global", "user.name", "Upload Test", cwd=self.base)
        self.git("config", "--global", "user.email", "test@example.invalid", cwd=self.base)
        self.git("config", "--global", f"url.{(self.base / 'blocked').as_posix()}/.insteadOf",
                 "https://github.com/", cwd=self.base)
        self.git("config", "--global", f"url.{self.remote.as_posix()}.insteadOf",
                 "https://github.com/test-owner/smart-ai-print-studio.git", cwd=self.base)
        self.wrapper = self.base / "runner.ps1"
        self.wrapper.write_text(r'''
$ErrorActionPreference = 'Stop'
$global:UploadTestGit = (Get-Command git).Source
function global:git {
    # Keep the destination visible as GitHub while actual Git push/ls-remote
    # use insteadOf to route network operations into the local bare repository.
    if ($args[0] -eq 'remote' -and $args[1] -eq 'get-url') {
        $global:LASTEXITCODE = 0
        return 'https://github.com/test-owner/smart-ai-print-studio.git'
    }
    & $global:UploadTestGit @args
    $global:LASTEXITCODE = $LASTEXITCODE
}
$global:UploadTestAnswers = New-Object System.Collections.Queue
foreach ($answer in (ConvertFrom-Json $env:TEST_INPUTS)) { $global:UploadTestAnswers.Enqueue($answer) }
function global:Read-Host {
    param([string]$Prompt)
    if ($global:UploadTestAnswers.Count -eq 0) { throw "Unexpected prompt: $Prompt" }
    return $global:UploadTestAnswers.Dequeue()
}
function global:gh {
    Add-Content -LiteralPath $env:TEST_GH_LOG -Value ($args -join ' ')
    $global:LASTEXITCODE = 0
    if ($args[0] -eq 'auth') {
        if ($args[1] -eq 'status' -and $env:TEST_GH_SIGNED_IN -eq '0') {
            [Console]::Error.WriteLine('Not logged in to github.com')
            $global:LASTEXITCODE = 1
        }
        if ($args[1] -eq 'login') { $env:TEST_GH_SIGNED_IN = '1' }
        return
    }
    if ($args[0] -eq 'api') {
        if ($args -contains '.login') { return 'test-owner' }
        if ($args -contains '.id') { return '123456' }
        return '{"login":"test-owner","id":123456}'
    }
    if ($args[0] -eq 'repo' -and $args[1] -eq 'view') {
        if (-not (Test-Path -LiteralPath $env:TEST_GH_STATE)) {
            $global:LASTEXITCODE = 1
            return
        }
        if ($args -contains '.url') { return 'https://github.com/test-owner/smart-ai-print-studio' }
        return (@{
            nameWithOwner = 'test-owner/smart-ai-print-studio'
            isPrivate = ($env:TEST_GH_PUBLIC -ne '1')
            url = 'https://github.com/test-owner/smart-ai-print-studio'
        } | ConvertTo-Json -Compress)
    }
    if ($args[0] -eq 'repo' -and $args[1] -eq 'create') {
        & git remote add origin 'https://github.com/test-owner/smart-ai-print-studio.git'
        if ($LASTEXITCODE -ne 0) { return }
        Set-Content -LiteralPath $env:TEST_GH_STATE -Value 'created'
        if ($args -contains '--push') { & git push --set-upstream origin HEAD }
        return
    }
    throw "Unexpected gh arguments: $($args -join ' ')"
}
& (Join-Path $env:TEST_PROJECT 'scripts\upload_to_github.ps1')
exit $LASTEXITCODE
''', encoding="utf-8")
        self.env["TEST_PROJECT"] = str(self.project)

    def git(self, *args, cwd=None, check=True):
        result = subprocess.run(["git", *args], cwd=cwd or self.project,
                                env=self.env, capture_output=True, text=True)
        if check and result.returncode:
            self.fail(result.stdout + result.stderr)
        return result

    def upload(self, answers=("smart-ai-print-studio", "")):
        self.env["TEST_INPUTS"] = json.dumps(answers)
        return subprocess.run([POWERSHELL, "-NoLogo", "-NoProfile", "-ExecutionPolicy",
                               "Bypass", "-File", str(self.wrapper)], cwd=self.base,
                              env=self.env, capture_output=True, text=True, timeout=60)

    def assertUploaded(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Upload finished:", result.stdout)
        local = self.git("rev-parse", "HEAD").stdout.strip()
        remote = self.git("--git-dir", str(self.remote), "rev-parse", "refs/heads/main").stdout.strip()
        self.assertEqual(local, remote)

    def test_first_upload_uses_real_git_and_excludes_private_files(self):
        self.assertUploaded(self.upload())
        tracked = self.git("ls-files").stdout.splitlines()
        self.assertIn("README.md", tracked)
        self.assertNotIn(".env", tracked)
        self.assertIn("auth setup-git", (self.base / "gh.log").read_text())

    def test_clean_retry_pushes_committed_changes(self):
        self.assertUploaded(self.upload())
        self.assertUploaded(self.upload(answers=()))

    def test_expired_auth_runs_browser_login(self):
        self.env["TEST_GH_SIGNED_IN"] = "0"
        self.assertUploaded(self.upload())
        self.assertIn("auth login", (self.base / "gh.log").read_text())

    def test_existing_repository_with_wrong_visibility_stops(self):
        (self.base / "created").touch()
        self.env["TEST_GH_PUBLIC"] = "1"
        result = self.upload()
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Upload finished:", result.stdout)
        self.assertIn("visibility", result.stdout.lower())

    def test_failed_push_can_be_retried_without_new_edits(self):
        self.git("config", "--global", f"url.{(self.base / 'missing.git').as_posix()}.insteadOf",
                 "https://github.com/test-owner/smart-ai-print-studio.git", cwd=self.base)
        self.git("config", "--global", "--unset-all", f"url.{self.remote.as_posix()}.insteadOf", cwd=self.base)
        result = self.upload()
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Upload finished:", result.stdout)
        self.git("config", "--global", "--unset-all",
                 f"url.{(self.base / 'missing.git').as_posix()}.insteadOf", cwd=self.base)
        self.git("config", "--global", f"url.{self.remote.as_posix()}.insteadOf",
                 "https://github.com/test-owner/smart-ai-print-studio.git", cwd=self.base)
        self.assertUploaded(self.upload(answers=()))

    def test_invalid_repository_name_does_not_publish(self):
        result = self.upload(answers=("../other-owner/repo",))
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("repo create", (self.base / "gh.log").read_text())

    def test_lfs_filters_model_instead_of_committing_large_binary(self):
        self.git("init", "--initial-branch=main")
        self.git("lfs", "install", "--local")
        model = self.project / "assets/models/obico/model-weights.onnx"
        model.parent.mkdir(parents=True)
        model.write_bytes(b"test binary weights" * 32)
        self.git("add", ".gitattributes", "assets/models/obico/model-weights.onnx")
        indexed = self.git("show", ":assets/models/obico/model-weights.onnx").stdout
        self.assertTrue(indexed.startswith("version https://git-lfs.github.com/spec/v1\n"))
        self.assertIn("oid sha256:", indexed)

    def test_verification_uses_push_destination_when_fetch_url_differs(self):
        self.assertUploaded(self.upload())
        self.git("remote", "set-url", "origin", "https://github.com/test-owner/different-fetch.git")
        self.git("remote", "set-url", "--add", "--push", "origin",
                 "https://github.com/test-owner/smart-ai-print-studio.git")
        self.assertUploaded(self.upload(answers=()))

    def test_extra_large_binary_stops_before_creating_repository(self):
        with (self.project / "extra-model.bin").open("wb") as file:
            file.truncate(101 * 1024 * 1024)
        result = self.upload()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Git LFS", result.stdout)
        self.assertNotIn("repo create", (self.base / "gh.log").read_text())

    def test_previously_tracked_env_file_stops_publication(self):
        self.git("init", "--initial-branch=main")
        self.git("add", "--force", ".env")
        result = self.upload()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Ignored files are already tracked", result.stdout)
        self.assertNotIn("repo create", (self.base / "gh.log").read_text())


if __name__ == "__main__":
    unittest.main()
