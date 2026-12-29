# ollama-memory-guard.ps1 - unload a local LLM that does not fit the GPU when the PC runs short of memory.
# English comments only (Japanese comments break under Shift-JIS PowerShell).
#
# Incident 2026-12-29 (office PC, 80GB RAM, RTX 4070 Ti 12GB): the taskbar stopped responding and git/gh failed
# to start (0xc0000142) until a reboot. runaway-guard.log had "WARN llama-server.exe 32.6GB" and
# "memory commit 94%" for hours, but only warned. Ollama's qwen4:35b-a3b is 34GB and only 8GB fit the GPU, so
# ~26GB sat in system memory and stayed 30 minutes after each job (OLLAMA_KEEP_ALIVE=30m). Two minutes after the
# reboot it was loaded again by requests from the second PC over Tailscale (dispatch --brain local with
# DISPATCH_OLLAMA_URL pointing at this PC). heavy_slot.py runs on the CALLER's PC, so it cannot protect the PC
# that owns the GPU. This check runs on the PC that serves Ollama, so it covers every client.
#
# Policy (narrow on purpose):
#   UNLOAD : a loaded model with at least MinSpillGB outside the GPU (size - size_vram), and only while the PC is
#            short of memory: commit charge >= UnloadCommitPct OR free physical memory < ReserveGB.
#            A model that fits the GPU is never unloaded; nothing is unloaded on a PC with enough memory.
#   HOW    : POST /api/generate {"model": name, "keep_alive": 0}, the documented way to unload
#            (https://docs.ollama.com/faq). A job using the model at that moment is not cut off by this script
#            itself; the next job loads it again (and is unloaded again while memory stays short).
# runaway-guard.ps1 calls this every 15 minutes. -SelfTest checks the decision only (no Ollama, no PC state).

param(
  [int]$UnloadCommitPct = 85,
  [double]$ReserveGB = 16,
  [double]$MinSpillGB = 4,
  [string]$OllamaUrl = 'http://127.0.0.1:11434',
  [switch]$DryRun,
  [switch]$SelfTest,
  [string]$LogPath = ''
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'  # Invoke-RestMethod hangs without a console otherwise (check-silent-hang-guard)

# Pure decision: which loaded models to unload. Models are objects with name, size, size_vram (bytes).
function Get-UnloadTargets($models, [double]$freeGB, [double]$commitPct, [int]$commitLimit, [double]$reserve, [double]$minSpill) {
  $short = ($commitPct -ge $commitLimit) -or ($freeGB -lt $reserve)
  if (-not $short) { return @() }
  @($models | Where-Object { $_ -and ((([double]$_.size - [double]$_.size_vram) / 1GB) -ge $minSpill) } | ForEach-Object { $_.name })
}

if ($SelfTest) {
  $big = [pscustomobject]@{ name = 'qwen4:35b-a3b'; size = 34GB; size_vram = 8GB }
  $small = [pscustomobject]@{ name = 'qwen3:8b'; size = 7GB; size_vram = 7GB }
  $cases = @(
    @('short by commit: unload the spilled big model only', @($big, $small), 30, 94, @('qwen4:35b-a3b')),
    @('short by free memory: unload', @($big), 12, 70, @('qwen4:35b-a3b')),
    @('enough memory: unload nothing', @($big), 40, 60, @()),
    @('fits the GPU: never unloaded', @($small), 5, 99, @()),
    @('nothing loaded', @(), 5, 99, @())
  )
  $fail = 0
  foreach ($c in $cases) {
    $got = @(Get-UnloadTargets $c[1] $c[2] $c[3] 85 16 4)
    if (($got -join ',') -ne (@($c[4]) -join ',')) { $fail++; "FAIL $($c[0]) expected=$(@($c[4]) -join ',') got=$($got -join ',')" }
  }
  "selftest: $($cases.Count - $fail)/$($cases.Count) ok"
  exit ([int]($fail -gt 0))
}

if (-not $LogPath) { $LogPath = Join-Path $env:USERPROFILE 'claude-ops\runaway-guard.log' }
$now = Get-Date
function Write-Log([string]$m) { Add-Content -LiteralPath $LogPath -Value ("[{0}] {1}" -f $now.ToString('s'), $m) -Encoding utf8; $m }

try { $ps = Invoke-RestMethod -Uri ($OllamaUrl.TrimEnd('/') + '/api/ps') -TimeoutSec 3 -ErrorAction Stop } catch { return }  # Ollama not running: nothing to do
$models = @($ps.models)
if (-not $models.Count) { return }

$os = Get-CimInstance Win32_OperatingSystem
$freeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
$commitPct = [math]::Round(100 * ($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / $os.TotalVirtualMemorySize, 0)
foreach ($name in (Get-UnloadTargets $models $freeGB $commitPct $UnloadCommitPct $ReserveGB $MinSpillGB)) {
  $m = $models | Where-Object name -eq $name | Select-Object -First 1
  $line = "model={0} size={1}GB gpu={2}GB free={3}GB commit={4}%" -f $name, [math]::Round($m.size / 1GB, 1), [math]::Round($m.size_vram / 1GB, 1), $freeGB, $commitPct
  if ($DryRun) { Write-Log "WOULD-UNLOAD-LLM $line"; continue }
  try {
    $body = @{ model = $name; keep_alive = 0 } | ConvertTo-Json -Compress
    Invoke-RestMethod -Uri ($OllamaUrl.TrimEnd('/') + '/api/generate') -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 30 -ErrorAction Stop | Out-Null
    # read back: report OK only when the model is gone or no longer spills (a running job keeps it until it ends)
    Start-Sleep -Seconds 2
    $after = @((Invoke-RestMethod -Uri ($OllamaUrl.TrimEnd('/') + '/api/ps') -TimeoutSec 3 -ErrorAction Stop).models | Where-Object name -eq $name)
    $res = if ($after.Count) { 'PENDING (still loaded, in use?)' } else { 'OK' }
    Write-Log "UNLOAD-LLM $res $line"
  } catch { Write-Log "UNLOAD-LLM FAILED $line :: $($_.Exception.Message)" }
}
