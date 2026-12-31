<#
.SYNOPSIS
  Puts the Steam publisher key in the site's settings, for promotions on the Releases tab.

.DESCRIPTION
  Asks for the key without showing it. It's kept in the Static Web App's settings, as
  STEAM_PUBLISHER_KEY. A deploy without -SkipInfra replaces those settings: run this again after one.

.EXAMPLE
  ./scripts/set-steam-key.ps1
#>
param([string]$ResourceGroup = 'agent-manager')

$ErrorActionPreference = 'Stop'
$site = az staticwebapp list --resource-group $ResourceGroup --query "[0].name" -o tsv
if ($LASTEXITCODE -ne 0 -or -not $site) { throw "No Static Web App found in $ResourceGroup (sign in with az login first)" }

$secure = Read-Host 'Steam publisher key' -AsSecureString
$key = (New-Object System.Net.NetworkCredential('', $secure)).Password.Trim()
if ($key -notmatch '^[0-9A-Fa-f]{32}$') { throw 'A publisher key is 32 letters and digits (0-9, A-F). Nothing was changed.' }

# --output none: az prints every setting, secrets included, otherwise.
az staticwebapp appsettings set --name $site --resource-group $ResourceGroup --setting-names "STEAM_PUBLISHER_KEY=$key" --output none
if ($LASTEXITCODE -ne 0) { throw 'The key was not saved' }
Write-Host 'Saved. Now open Steam settings on the Releases tab.' -ForegroundColor Green
