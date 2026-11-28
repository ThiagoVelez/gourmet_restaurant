# Registra el servidor del restaurante para que arranque con Windows.
# Ejecutar como Administrador:  powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$npm  = (Get-Command npm.cmd).Source

$action    = New-ScheduledTaskAction -Execute $npm -Argument 'start' -WorkingDirectory $repo
$trigger   = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable

Register-ScheduledTask -TaskName 'Restaurante' -Action $action -Trigger $trigger `
  -Principal $principal -Settings $settings -Force | Out-Null

# Abre los puertos 80 y 8080 en el firewall de Windows para los celulares de la red local.
Get-NetFirewallRule -DisplayName 'Restaurante' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName "Restaurante" -Direction Inbound -Protocol TCP -LocalPort 80,8080 -Action Allow | Out-Null

Start-ScheduledTask -TaskName 'Restaurante'
Write-Host 'Listo: la tarea "Restaurante" arrancará con Windows y ya fue iniciada.'
