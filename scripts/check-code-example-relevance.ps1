[CmdletBinding()]
param(
    [string]$RepoRoot
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
}
else {
    $RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
}

$executableExamplePages = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::OrdinalIgnoreCase
)
@(
    "apps/ai/mcp.mdx",
    "apps/homelab/run-it-yourself.mdx",
    "guides/stackkits/application-delivery.mdx",
    "guides/stackkits/back-up-and-restore.mdx",
    "guides/stackkits/choosing-a-kit.mdx",
    "guides/stackkits/cli-walkthrough.mdx",
    "guides/stackkits/configure-stack-spec.mdx",
    "guides/stackkits/connect-your-ai-agent.mdx",
    "guides/stackkits/daily-use.mdx",
    "guides/stackkits/review-plan-and-apply.mdx",
    "guides/stackkits/support.mdx",
    "guides/stackkits/troubleshooting.mdx",
    "guides/stackkits/use-cases/automation.mdx",
    "guides/stackkits/use-cases/game.mdx",
    "guides/stackkits/use-cases/personal-ai.mdx",
    "stackkits/apps/cloudreve.mdx",
    "stackkits/apps/gitea.mdx",
    "stackkits/apps/jellyfin.mdx",
    "stackkits/kits/basement-kit.mdx",
    "stackkits/kits/cloud-kit.mdx",
    "stackkits/install-in-10-minutes.mdx",
    "stackkits/overview.mdx",
    "stackkits/quickstart.mdx",
    "stackkits/reference/application-catalog.mdx",
    "stackkits/reference/day-2-operations.mdx",
    "stackkits/reference/mcp-connector.mdx",
    "stackkits/reference/spec-format.mdx",
    "speechkit/framework.mdx",
    "speechkit/install-macos.mdx"
) | ForEach-Object { $executableExamplePages.Add($_) | Out-Null }

$allowedInlineCommands = @{
    "apps/cloud/household.mdx" = @(
        "stackkit user"
    )
    "stackkits/images.mdx" = @(
        "stackkit image",
        "stackkit image plan",
        "stackkit image prepare",
        "stackkit image verify"
    )
    "guides/stackkits/cli-walkthrough.mdx" = @(
        "stackkit init --help",
        "stackkit setup --help"
    )
    "guides/stackkits/configure-stack-spec.mdx" = @(
        "stackkit secrets materialize"
    )
    "guides/stackkits/use-cases/personal-ai.mdx" = @(
        "stackkit secrets materialize"
    )
    "guides/stackkits/use-cases/vault.mdx" = @(
        "stackkit validate",
        "stackkit secrets materialize",
        "stackkit generate",
        "stackkit plan --json",
        "stackkit apply",
        "stackkit verify --http --json"
    )
    "guides/stackkits/use-cases/photos/architecture/runtime.mdx" = @(
        "stackkit status --json"
    )
    "guides/stackkits/use-cases/photos/architecture/network.mdx" = @(
        "stackkit status --http --json"
    )
    "guides/stackkits/use-cases/photos/architecture/storage.mdx" = @(
        "stackkit backup status --json"
    )
    "guides/stackkits/use-cases/photos/architecture/maintenance.mdx" = @(
        "stackkit version",
        "stackkit status --http --json"
    )
    "guides/stackkits/use-cases/photos/architecture/configuration.mdx" = @(
        "stackkit validate",
        "stackkit secrets materialize",
        "stackkit generate",
        "stackkit plan --json",
        "stackkit apply",
        "stackkit verify --http --json"
    )
    "stackkits/apps/cloudreve.mdx" = @(
        "stackkit init",
        "stackkit verify"
    )
    "stackkits/apps/gitea.mdx" = @(
        "stackkit secrets reveal --workload dev --slot owner-password"
    )
    "stackkits/apps/jellyfin.mdx" = @(
        "stackkit app compatibility --json"
    )
    "stackkits/reference/day-2-operations.mdx" = @(
        "stackkit init",
        "stackkit validate",
        "stackkit secrets materialize",
        "stackkit generate",
        "stackkit plan --json",
        "stackkit remove",
        "stackkit verify --http --json",
        "stackkit version",
        "stackkit service start <service> --owner-approve",
        "stackkit upgrade",
        "stackkit upgrade --dry-run --to <release-tag>",
        "stackkit upgrade --to <release-tag>",
        "stackkit upgrade --to <release-tag> --owner-approve",
        "stackkit use-cases add <name>",
        "stackkit upgrade --recover <operation-id>",
        "stackkit --help"
    )
    "stackkits/reference/spec-format.mdx" = @(
        "stackkit plan --json"
    )
    "stackkits/reference/os-compatibility.mdx" = @(
        "stackkit compat"
    )
    "guides/stackkits/choosing-a-kit.mdx" = @(
        "stackkit logs latest --json",
        "stackkit remove"
    )
    "guides/stackkits/review-plan-and-apply.mdx" = @(
        "stackkit backup run",
        "stackkit drift detect"
    )
    "guides/stackkits/troubleshooting.mdx" = @(
        "stackkit generate",
        "stackkit apply",
        "stackkit verify --json",
        "stackkit logs latest --json"
    )
    "stackkits/apps/dozzle.mdx" = @(
        "stackkit verify --json"
    )
    "stackkits/apps/immich.mdx" = @(
        "stackkit backup status --json"
    )
    "stackkits/apps/kombify-point.mdx" = @(
        "stackkit verify --json"
    )
    "stackkits/apps/pocketid.mdx" = @(
        "stackkit verify --json"
    )
    "stackkits/apps/traefik.mdx" = @(
        "stackkit verify --json"
    )
    "stackkits/apps/whoami.mdx" = @(
        "stackkit verify --json"
    )
    "stackkits/kits/basement-kit.mdx" = @(
        "stackkit logs latest --json",
        "stackkit plan"
    )
    "stackkits/kits/cloud-kit.mdx" = @(
        "stackkit logs latest --json"
    )
    "stackkits/kits/modern-homelab.mdx" = @(
        "stackkit logs latest --json"
    )
    "index.mdx" = @(
        "stackkit reach",
        "stackkit connect"
    )
    "stackkits/overview.mdx" = @(
        "stackkit connect"
    )
    "stackkits/quickstart.mdx" = @(
        "stackkit version",
        "stackkit logs latest --json",
        "stackkit reach",
        "stackkit connect"
    )
    "stackkits/install-in-10-minutes.mdx" = @(
        "stackkit version",
        "stackkit logs latest --json",
        "stackkit reach"
    )
    "stackkits/apps/login-gateway.mdx" = @(
        "stackkit verify --json"
    )
}

# The three technology guides use the same commands for the same operator tasks.
foreach ($useCase in @("documents-and-files", "vault")) {
    foreach ($topic in @("configuration", "runtime", "network", "storage", "maintenance")) {
        $allowedInlineCommands["guides/stackkits/use-cases/$useCase/architecture/$topic.mdx"] =
            $allowedInlineCommands["guides/stackkits/use-cases/photos/architecture/$topic.mdx"]
    }
}

$executableLanguages = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::OrdinalIgnoreCase
)
@("bash", "sh", "shell", "console", "powershell", "pwsh") |
    ForEach-Object { $executableLanguages.Add($_) | Out-Null }

$structuredExamplePages = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::OrdinalIgnoreCase
)
@(
    "apps/ai/mcp.mdx",
    "guides/stackkits/application-delivery.mdx",
    "guides/stackkits/configure-stack-spec.mdx",
    "guides/stackkits/connect-your-ai-agent.mdx",
    "guides/stackkits/use-cases/game.mdx",
    "stackkits/apps/cloudreve.mdx",
    "stackkits/apps/gitea.mdx",
    "stackkits/apps/jellyfin.mdx",
    "stackkits/reference/mcp-connector.mdx",
    "speechkit/framework.mdx"
) | ForEach-Object { $structuredExamplePages.Add($_) | Out-Null }

$errors = [System.Collections.Generic.List[string]]::new()
$mdxFiles = @(
    Get-ChildItem -LiteralPath $RepoRoot -Recurse -File -Filter "*.mdx" |
        Where-Object { $_.FullName -notmatch '[\\/](?:node_modules|\.git|\.mintlify)[\\/]' } |
        Sort-Object FullName
)
$executableBlockCount = 0
$structuredBlockCount = 0
$inlineCommandCount = 0

foreach ($file in $mdxFiles) {
    $fullRelative = $file.FullName.Substring($RepoRoot.Length).TrimStart("\", "/").Replace("\", "/")
    # A localized page follows the approvals of its English source page.
    $relative = $fullRelative -replace '^(?:de|es|fr|zh-Hans|hi|ar)/', ''
    $isLocalized = $relative -ne $fullRelative
    # Release history records shipped CLI contracts; it is not a topic workflow.
    if ($relative -like "changelog/*.mdx") {
        continue
    }
    $lines = Get-Content -LiteralPath $file.FullName
    $content = $lines -join "`n"
    # Generated CLI reference pages show each command's own usage and examples;
    # the command tree decides their relevance, not a topic workflow.
    if ($relative -like "stackkits/reference/cli/*.mdx" -and
        ($isLocalized -or $content -match '(?m)^generated_by: "stackkit docs emit-cli-reference"$')) {
        continue
    }
    if ($relative -like "homelab/reference/cli/*.mdx" -and
        ($isLocalized -or $content -match '(?m)^generated_by: "render-api-surface-reference"$')) {
        continue
    }
    $inFence = $false
    $fenceLanguage = ""

    for ($index = 0; $index -lt $lines.Count; $index++) {
        $line = $lines[$index]
        if (-not $inFence -and $line -match '^\s*```(?<language>[^\s`]*)') {
            $inFence = $true
            $fenceLanguage = [string]$Matches.language
            if ($executableLanguages.Contains($fenceLanguage)) {
                $executableBlockCount++
                if (-not $executableExamplePages.Contains($relative)) {
                    $errors.Add("${relative}:$($index + 1) has an executable example without an approved topic-specific workflow") | Out-Null
                }
            }
            elseif (-not [string]::IsNullOrWhiteSpace($fenceLanguage)) {
                $structuredBlockCount++
                if (-not $structuredExamplePages.Contains($relative)) {
                    $errors.Add("${relative}:$($index + 1) has a structured example without an approved topic-specific configuration") | Out-Null
                }
            }
            continue
        }
        if ($inFence -and $line -match '^\s*```\s*$') {
            $inFence = $false
            $fenceLanguage = ""
        }
    }

    foreach ($match in [regex]::Matches($content, '`(?<command>stackkit\s+[^`\r\n]+)`')) {
        $inlineCommandCount++
        $command = [string]$match.Groups["command"].Value
        $allowed = if ($allowedInlineCommands.ContainsKey($relative)) {
            @($allowedInlineCommands[$relative])
        }
        else {
            @()
        }
        if ($command -cnotin $allowed) {
            $errors.Add("${relative} has non-approved inline command '$command'") | Out-Null
        }
    }
}

if ($errors.Count -gt 0) {
    Write-Host "Code-example relevance violations:"
    foreach ($errorMessage in $errors) {
        Write-Host " - $errorMessage"
    }
    throw "Code-example relevance validation failed"
}

Write-Host "example_relevance_public_pages_checked: $($mdxFiles.Count)"
Write-Host "example_relevance_executable_blocks_checked: $executableBlockCount"
Write-Host "example_relevance_structured_blocks_checked: $structuredBlockCount"
Write-Host "example_relevance_inline_commands_checked: $inlineCommandCount"
Write-Host "example_relevance: ok"
