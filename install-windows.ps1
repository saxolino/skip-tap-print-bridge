# Stampanti Skip Tap — programma per il PC — installer per Windows
# Installa il bridge come SERVIZIO PERSISTENTE via Scheduled Task:
# parte al login dell'utente e si riavvia da solo se si blocca.
#
# Esegui (PowerShell, NON serve come amministratore):
#   irm https://raw.githubusercontent.com/saxolino/skip-tap-print-bridge/main/install-windows.ps1 | iex

$ErrorActionPreference = "Stop"

$InstallDir = Join-Path $env:USERPROFILE "skip-tap-print-bridge"
$RepoUrl    = "https://github.com/saxolino/skip-tap-print-bridge.git"
$TaskName   = "SkipTapPrintBridge"

Write-Host ""
Write-Host "  ============================================="
Write-Host "    Stampanti Skip Tap - Installer Windows"
Write-Host "  ============================================="
Write-Host ""

# --- Node.js -----------------------------------------------------------------
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host "  [X] Node.js non trovato." -ForegroundColor Red
  Write-Host "      Scaricalo da https://nodejs.org (versione LTS) e riavvia."
  exit 1
}
$NodePath = $node.Source
Write-Host "  [OK] Node.js trovato: $NodePath"

# --- Clone / update ----------------------------------------------------------
$git = Get-Command git -ErrorAction SilentlyContinue
if (Test-Path (Join-Path $InstallDir ".git")) {
  Write-Host "  [->] Aggiornamento repository..."
  Push-Location $InstallDir
  git pull origin main 2>$null
  Pop-Location
} elseif (Test-Path $InstallDir) {
  Write-Host "  [OK] Directory esistente, uso cosi' com'e'."
} elseif ($git) {
  Write-Host "  [->] Download in corso..."
  git clone $RepoUrl $InstallDir
} else {
  Write-Host "  [X] git non trovato e cartella assente." -ForegroundColor Red
  Write-Host "      Installa git (https://git-scm.com) oppure scarica lo ZIP del repo in:"
  Write-Host "      $InstallDir"
  exit 1
}

Set-Location $InstallDir

# --- Dipendenze --------------------------------------------------------------
Write-Host "  [->] Installazione dipendenze..."
npm install --production --silent

# --- config.json -------------------------------------------------------------
$ConfigPath = Join-Path $InstallDir "config.json"
if (-not (Test-Path $ConfigPath)) {
  '{ "port": 9100, "printers": [] }' | Set-Content -Path $ConfigPath -Encoding UTF8
  Write-Host "  [OK] config.json creato (vuoto)."
}

# --- Scheduled Task persistente ---------------------------------------------
Write-Host "  [->] Registrazione servizio (Scheduled Task)..."

# Rimuovi un'eventuale task precedente
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue

$ServerJs = Join-Path $InstallDir "src\server.js"
$Action   = New-ScheduledTaskAction -Execute $NodePath -Argument "`"$ServerJs`"" -WorkingDirectory $InstallDir
$Trigger  = New-ScheduledTaskTrigger -AtLogOn
# Auto-restart: riprova ogni minuto fino a 9999 volte se il processo termina
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 9999 -StartWhenAvailable
$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger `
  -Settings $Settings -Principal $Principal -Force | Out-Null

# Avvialo subito
Start-ScheduledTask -TaskName $TaskName

Write-Host ""
Write-Host "  ============================================="
Write-Host "    [OK] Installazione completata!"
Write-Host "  ============================================="
Write-Host ""
Write-Host "  Stampanti Skip Tap parte al login e si riavvia da solo."
Write-Host "  Verifica:  Invoke-RestMethod http://localhost:9100/health"
Write-Host "  Stop:      Stop-ScheduledTask -TaskName $TaskName"
Write-Host "  Rimuovi:   Unregister-ScheduledTask -TaskName $TaskName -Confirm:`$false"
Write-Host "  Configura: dashboard Skip Tap -> Stampanti"
Write-Host ""
